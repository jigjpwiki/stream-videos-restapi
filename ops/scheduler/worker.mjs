const json = (body, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const active = run => run.status !== 'completed';
const STALLED_QUEUE_MS = 60 * 60000;
const stalledQueue = (run, now) => {
  const created = Date.parse(run.created_at);
  const updated = Date.parse(run.updated_at);
  return run.status === 'queued' && Number.isSafeInteger(run.id) && run.id > 0 &&
    Number.isSafeInteger(run.run_attempt) && run.run_attempt > 0 &&
    Number.isFinite(created) && Number.isFinite(updated) && updated >= created &&
    now - updated >= STALLED_QUEUE_MS;
};
const sameQueue = (record, run) => record?.run_id === run.id &&
  record.run_attempt === run.run_attempt && record.updated_at === run.updated_at &&
  record.created_at === run.created_at;
const periodic = run => run.event === 'schedule' || (run.event === 'workflow_dispatch' && run.display_title?.startsWith('[periodic]'));

export async function github(env, path, options = {}) {
  let response;
  try { response = await fetch(`https://api.github.com/repos/${env.REPOSITORY}/actions/${path}`, {
    ...options,
    headers: { Authorization: `Bearer ${env.GITHUB_TOKEN}`, Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'periodic-actions-scheduler', ...options.headers },
    signal: AbortSignal.timeout(3000),
  }); } catch { throw new Error('GitHub transport failed'); }
  // Never log the token or upstream response bodies. Fail closed; no immediate retries.
  if (!response.ok) throw new Error(`GitHub HTTP ${response.status}`);
  if (Number(response.headers.get('x-ratelimit-remaining') ?? 5000) < 100) throw new Error('GitHub quota reserve reached');
  return response.status === 204 ? null : response.json();
}

export class Scheduler {
  constructor(state, env) { this.state = state; this.env = env; }
  async fetch(request) {
    // A single named Durable Object serializes health checks and cron ticks,
    // including requests that yield during GitHub network calls.
    return this.state.blockConcurrencyWhile(async () => {
      try { return await this.handle(request); }
      catch (error) {
        const failure = { checked_at: new Date().toISOString(), error: error.message };
        await this.state.storage.put('error', failure);
        console.error(JSON.stringify(failure));
        return json(failure, 503);
      }
    });
  }
  async handle(request) {
    const env = this.env;
    if (env.ENABLED !== 'true') return json({ enabled: false }, 503);
    if (!env.GITHUB_TOKEN || !env.HEALTH_TOKEN) throw new Error('Required secrets missing');
    const interval = Number(env.INTERVAL_MINUTES) * 60000;
    if (![600000, 900000].includes(interval)) throw new Error('Invalid interval');
    const now = Date.now();
    // Allow up to one minute of scheduler/network jitter at the next slot.
    const cooldown = interval - 60000;
    const endpoint = `workflows/${encodeURIComponent(env.WORKFLOW)}/runs?branch=main&per_page=100`;
    const { workflow_runs: runs } = await github(env, endpoint);
    // Verify an actual collector job succeeded. A workflow whose source gate
    // skipped its collector can otherwise have conclusion=success.
    let success = null;
    for (const run of runs.filter(r => periodic(r) && r.conclusion === 'success').slice(0, 5)) {
      const { jobs } = await github(env, `runs/${run.id}/jobs?per_page=100`);
      const job = jobs.find(j => j.name === env.SUCCESS_JOB && j.conclusion === 'success');
      if (job) { success = { run_id: run.id, url: run.html_url, completed_at: job.completed_at }; break; }
    }
    if (success) await this.state.storage.put('success', success);
    else success = await this.state.storage.get('success') ?? null;
    const lastTick = await this.state.storage.get('tick');
    const report = {
      enabled: true, checked_at: new Date(now).toISOString(), last_success: success,
      last_tick: lastTick ?? null, last_error: await this.state.storage.get('error') ?? null,
      stale: !success || now - Date.parse(success.completed_at) > interval * 3,
      stalled_queue: await this.state.storage.get('stalled_queue') ?? null,
    };
    if (new URL(request.url).pathname === '/health') {
      const tickStale = !lastTick || now - Date.parse(lastTick) > interval * 3;
      return json({ ...report, tick_stale: tickStale }, report.stale || tickStale ? 503 : 200);
    }
    await this.state.storage.put('tick', report.checked_at);
    const slot = Math.floor(now / interval);
    const previous = await this.state.storage.get('dispatch');
    // Treat any writer (manual/push/native/external) as work for this interval.
    // GitHub's workflow concurrency is the final protection against races with
    // a manual/native run starting after this read.
    const unfinished = runs.filter(active);
    let busy = unfinished.length > 0;
    const recent = runs.some(r => r.event !== 'pull_request' && now - Date.parse(r.created_at) < cooldown);
    const cooling = previous && (previous.slot >= slot || now - previous.at < cooldown);
    let probe = false;
    if (!busy && report.stalled_queue) {
      await this.state.storage.put('stalled_queue', null);
      report.stalled_queue = null;
    }
    // Never bypass running, waiting, requested, pending, or multiple active runs.
    // Only an unchanged, old queued record with an explicitly empty job list
    // is eligible. GitHub's existing workflow concurrency remains the writer lock.
    if (!recent && !cooling && unfinished.length === 1 && stalledQueue(unfinished[0], now)) {
      const run = unfinished[0];
      let record = report.stalled_queue;
      if (!sameQueue(record, run)) {
        record = { run_id: run.id, run_attempt: run.run_attempt, created_at: run.created_at,
          updated_at: run.updated_at, first_observed_at: now, probe_attempted: false,
          witness_run_id: null };
      }
      // Native schedule can succeed with only its test job while Cloudflare
      // owns dispatch. Prefer recent dispatches; inspect up to three candidates.
      // A sync phase that actually ran but ended in partial failure is also
      // evidence of liveness, NOT of successful Wiki synchronization.
      const witnesses = record.witness_run_id ? [] : runs.filter(r =>
        r.status === 'completed' && ['success', 'failure'].includes(r.conclusion) &&
        ['workflow_dispatch', 'schedule'].includes(r.event) &&
        Date.parse(r.created_at) > Date.parse(run.updated_at))
        .sort((a, b) => Number(b.event === 'workflow_dispatch') - Number(a.event === 'workflow_dispatch') ||
          Date.parse(b.created_at) - Date.parse(a.created_at)).slice(0, 3);
      // Parallel reads keep the Durable Object's 30s operation budget bounded.
      const [queuedJobs, ...witnessJobs] = await Promise.all([
        github(env, `runs/${run.id}/jobs?per_page=100`),
        ...witnesses.map(w => github(env, `runs/${w.id}/jobs?per_page=100`)),
      ]);
      const witness = witnesses.find((w, i) => witnessJobs[i]?.jobs?.some(j =>
        j.name === env.SUCCESS_JOB && (j.conclusion === 'success' ||
          (j.status === 'completed' && j.conclusion === 'failure' &&
            j.steps?.some(step => step.name === 'Generate previews and optionally sync' &&
              step.status === 'completed' && ['success', 'failure'].includes(step.conclusion))))));
      if (queuedJobs.total_count === 0 && Array.isArray(queuedJobs.jobs) && queuedJobs.jobs.length === 0) {
        if (!Number.isFinite(record.first_observed_at)) record.first_observed_at = now;
        if (witness) {
          record.witness_run_id = witness.id;
        }
        if (record.witness_run_id) busy = false;
        else if (!record.probe_attempted && now - record.first_observed_at >= cooldown) {
          // Exactly one recovery probe per unchanged record; if it does not
          // produce an executed collector, fail closed until real evidence exists.
          busy = false;
          probe = true;
          record.probe_attempted = true;
        }
        await this.state.storage.put('stalled_queue', record);
        report.stalled_queue = record;
      } else {
        // Any job, or an ambiguous response, is not an orphan. Preserve the
        // attempted-probe guard, but require a fresh observation and witness.
        record.first_observed_at = null;
        record.witness_run_id = null;
        await this.state.storage.put('stalled_queue', record);
        report.stalled_queue = record;
      }
    }
    if (busy || recent || cooling) {
      console.log(JSON.stringify({ ...report, action: 'suppressed', busy, recent }));
      return json({ action: 'suppressed' });
    }
    // Persist BEFORE POST. A timeout/ambiguous response consumes this slot;
    // automatically retrying a POST could dispatch duplicate work.
    await this.state.storage.put('dispatch', { slot, at: now, state: 'attempted' });
    await github(env, `workflows/${encodeURIComponent(env.WORKFLOW)}/dispatches`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ref: 'main', inputs: { periodic: true } }),
    });
    await this.state.storage.put('dispatch', { slot, at: now, state: 'accepted' });
    console.log(JSON.stringify({ ...report, action: 'dispatched', recovery_probe: probe }));
    return json({ action: 'dispatched' });
  }
}

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil((async () => {
      const response = await env.SCHEDULER.get(env.SCHEDULER.idFromName('singleton')).fetch('https://scheduler/tick', { method: 'POST' });
      if (!response.ok) throw new Error(`Scheduler tick failed: ${response.status}`);
    })());
  },
  async fetch(request, env) {
    if (request.method !== 'GET' || new URL(request.url).pathname !== '/health') return new Response('Not found', { status: 404 });
    if (!env.HEALTH_TOKEN || request.headers.get('Authorization') !== `Bearer ${env.HEALTH_TOKEN}`) return new Response('Unauthorized', { status: 401 });
    return env.SCHEDULER.get(env.SCHEDULER.idFromName('singleton')).fetch('https://scheduler/health');
  },
};
