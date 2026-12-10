import test from 'node:test';
import assert from 'node:assert/strict';
import worker, { Scheduler } from './worker.mjs';
const env = { ENABLED: 'true', GITHUB_TOKEN: 'test', HEALTH_TOKEN: 'health', REPOSITORY: 'owner/repo', WORKFLOW: 'job.yml', INTERVAL_MINUTES: '10', SUCCESS_JOB: 'sync' };
function setup(runs = [], jobs = []) {
  const data = new Map(); const calls = [];
  const state = { storage: { get: async k => data.get(k), put: async (k, v) => data.set(k, v) }, blockConcurrencyWhile: fn => fn() };
  globalThis.fetch = async (url, opts) => {
    calls.push({ url, ...opts });
    if (opts.method === 'POST') return new Response(null, { status: 204 });
    if (url.includes('/jobs?')) {
      const id = Number(url.match(/runs\/(\d+)\/jobs/)[1]);
      const selected = Array.isArray(jobs) ? jobs : jobs.get(id) ?? [];
      return Response.json({ jobs: selected, total_count: selected.length });
    }
    return Response.json({ workflow_runs: runs });
  };
  return { scheduler: new Scheduler(state, env), calls, data };
}
const tick = s => s.fetch(new Request('https://scheduler/tick', { method: 'POST' }));
test('dispatch uses periodic semantics; durable cooldown rejects duplicate and adjacent-slot retry', async () => {
  const { scheduler, calls, data } = setup();
  assert.equal((await tick(scheduler)).status, 200);
  assert.deepEqual(JSON.parse(calls.find(c => c.method === 'POST').body), { ref: 'main', inputs: { periodic: true } });
  const dispatch = data.get('dispatch');
  data.set('dispatch', { ...dispatch, slot: dispatch.slot - 1 });
  await tick(scheduler);
  assert.equal(calls.filter(c => c.method === 'POST').length, 1);
});
test('busy or recent manual/native writers suppress dispatch', async () => {
  for (const run of [{ status: 'queued' }, { status: 'in_progress' }, { status: 'completed', event: 'workflow_dispatch', created_at: new Date().toISOString() }]) {
    const { scheduler, calls } = setup([run]); await tick(scheduler);
    assert.equal(calls.filter(c => c.method === 'POST').length, 0);
  }
});
test('failed and ambiguous POST is not retried within the interval', async () => {
  const { scheduler, calls } = setup();
  const original = globalThis.fetch;
  globalThis.fetch = async (url, opts) => { if (opts.method === 'POST') throw new Error('timeout'); return original(url, opts); };
  assert.equal((await tick(scheduler)).status, 503);
  globalThis.fetch = original;
  await tick(scheduler);
  assert.equal(calls.filter(c => c.method === 'POST').length, 0);
});
test('health validates collector success rather than a skipped successful workflow', async () => {
  const runs = [{ id: 1, event: 'schedule', status: 'completed', conclusion: 'success' }];
  let fixture = setup(runs, [{ name: 'sync', conclusion: 'skipped' }]);
  fixture.data.set('tick', new Date().toISOString());
  assert.equal((await fixture.scheduler.fetch(new Request('https://scheduler/health'))).status, 503);
  fixture = setup(runs, [{ name: 'sync', conclusion: 'success', completed_at: new Date().toISOString() }]);
  fixture.data.set('tick', new Date().toISOString());
  const response = await fixture.scheduler.fetch(new Request('https://scheduler/health'));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).last_success.run_id, 1);
  fixture.data.set('tick', new Date(Date.now() - 3600000).toISOString());
  assert.equal((await fixture.scheduler.fetch(new Request('https://scheduler/health'))).status, 503);
});
test('GitHub errors and low quota fail closed', async () => {
  for (const response of [new Response('', { status: 403 }), Response.json({ workflow_runs: [] }, { headers: { 'x-ratelimit-remaining': '99' } })]) {
    const { scheduler, data } = setup(); globalThis.fetch = async () => response;
    assert.equal((await tick(scheduler)).status, 503);
    assert.equal(data.has('dispatch'), false);
  }
});
test('disabled worker and unauthenticated public routes cannot dispatch', async () => {
  const { scheduler, calls } = setup(); scheduler.env = { ...env, ENABLED: 'false' };
  assert.equal((await tick(scheduler)).status, 503); assert.equal(calls.length, 0);
  assert.equal((await worker.fetch(new Request('https://worker/health'), env)).status, 401);
  assert.equal((await worker.fetch(new Request('https://worker/tick', { method: 'POST' }), env)).status, 404);
});

test('next-slot jitter does not halve the intended frequency', async () => {
  const now = Date.now(); const interval = 600000;
  const { scheduler, calls, data } = setup([{ status: 'completed', event: 'workflow_dispatch', created_at: new Date(now - interval + 10000).toISOString() }]);
  data.set('dispatch', { slot: Math.floor(now / interval) - 1, at: now - interval + 10000 });
  await tick(scheduler);
  assert.equal(calls.filter(c => c.method === 'POST').length, 1);
});

const oldQueue = (overrides = {}) => {
  const time = new Date(Date.now() - 3 * 3600000).toISOString();
  return { id: 99, status: 'queued', run_attempt: 1, event: 'workflow_dispatch',
    created_at: time, updated_at: time, ...overrides };
};
const newerWriter = (overrides = {}) => ({
  id: 100, status: 'completed', conclusion: 'success', event: 'workflow_dispatch',
  display_title: '[interactive] Update', created_at: new Date(Date.now() - 30 * 60000).toISOString(),
  ...overrides,
});
const countPosts = calls => calls.filter(c => c.method === 'POST').length;
function nextObservation(data) {
  const record = data.get('stalled_queue');
  data.set('stalled_queue', { ...record, first_observed_at: Date.now() - 600000 });
  const dispatch = data.get('dispatch');
  if (dispatch) data.set('dispatch', { ...dispatch, slot: Math.floor(Date.now() / 600000) - 2, at: Date.now() - 600000 });
}
test('old queued run with no jobs and a newer successful collector does not block recovery', async () => {
  const { scheduler, calls, data } = setup([oldQueue(), newerWriter()], new Map([[100, [{ name: 'sync', conclusion: 'success' }]]]));
  assert.equal((await tick(scheduler)).status, 200);
  assert.equal(countPosts(calls), 1);
  assert.equal(data.get('stalled_queue').witness_run_id, 100);
  assert.equal(data.get('stalled_queue').probe_attempted, false);
  nextObservation(data);
  await tick(scheduler);
  assert.equal(countPosts(calls), 2);
});
test('unknown jobless old queue permits just one probe after two separated observations', async () => {
  const runs = [oldQueue()];
  const jobs = new Map();
  const { scheduler, calls, data } = setup(runs, jobs);
  await tick(scheduler);
  await tick(scheduler);
  assert.equal(countPosts(calls), 0);
  nextObservation(data);
  await tick(scheduler);
  assert.equal(countPosts(calls), 1);
  assert.equal(data.get('stalled_queue').probe_attempted, true);
  nextObservation(data);
  await tick(scheduler);
  assert.equal(countPosts(calls), 1);
  runs.unshift(newerWriter());
  jobs.set(100, [{ name: 'sync', conclusion: 'success' }]);
  await tick(scheduler);
  assert.equal(countPosts(calls), 2);
  assert.equal(data.get('stalled_queue').witness_run_id, 100);
});
test('running, recent, malformed, multiple active or queued records with jobs are never bypassed', async () => {
  for (const [runs, jobs] of [
    [[oldQueue({ status: 'in_progress' }), newerWriter()], []],
    [[oldQueue({ status: 'waiting' }), newerWriter()], []],
    [[oldQueue({ updated_at: new Date().toISOString() }), newerWriter()], []],
    [[oldQueue({ run_attempt: undefined }), newerWriter()], []],
    [[oldQueue(), oldQueue({ id: 98 }), newerWriter()], []],
    [[oldQueue(), newerWriter()], new Map([[99, [{ name: 'sync', status: 'queued' }]], [100, [{ name: 'sync', conclusion: 'success' }]]])],
  ]) {
    const { scheduler, calls } = setup(runs, jobs);
    await tick(scheduler);
    assert.equal(countPosts(calls), 0);
  }
});
test('skipped newer collector is not evidence and queue changes restart observation', async () => {
  const runs = [oldQueue(), newerWriter()];
  const { scheduler, calls, data } = setup(runs, new Map([[100, [{ name: 'sync', conclusion: 'skipped' }]]]));
  await tick(scheduler);
  assert.equal(countPosts(calls), 0);
  assert.equal(data.get('stalled_queue').witness_run_id, null);
  nextObservation(data);
  runs[0] = oldQueue({ run_attempt: 2 });
  await tick(scheduler);
  assert.equal(countPosts(calls), 0);
  assert.equal(data.get('stalled_queue').run_attempt, 2);
});
test('job-list API failure or missing count fails closed', async () => {
  for (const response of [new Response('', { status: 503 }), Response.json({ jobs: [] })]) {
    const { scheduler, calls } = setup([oldQueue(), newerWriter()]);
    const original = globalThis.fetch;
    globalThis.fetch = async (url, opts) => url.includes('/runs/99/jobs?') ? response : original(url, opts);
    await tick(scheduler);
    assert.equal(countPosts(calls), 0);
  }
});
test('recovery probe is not retried after an ambiguous dispatch response', async () => {
  const { scheduler, calls, data } = setup([oldQueue()]);
  await tick(scheduler);
  nextObservation(data);
  const original = globalThis.fetch;
  globalThis.fetch = async (url, opts) => { if (opts.method === 'POST') throw new Error('timeout'); return original(url, opts); };
  assert.equal((await tick(scheduler)).status, 503);
  assert.equal(data.get('stalled_queue').probe_attempted, true);
  globalThis.fetch = original;
  nextObservation(data);
  await tick(scheduler);
  assert.equal(countPosts(calls), 0);
});
test('newly started job on a previously witnessed queue blocks the next dispatch', async () => {
  const jobs = new Map([[100, [{ name: 'sync', conclusion: 'success' }]]]);
  const { scheduler, calls, data } = setup([oldQueue(), newerWriter()], jobs);
  await tick(scheduler);
  assert.equal(countPosts(calls), 1);
  nextObservation(data);
  jobs.set(99, [{ name: 'sync', status: 'in_progress' }]);
  await tick(scheduler);
  assert.equal(countPosts(calls), 1);
  assert.equal(data.get('stalled_queue').witness_run_id, null);
});

test('a skipped native schedule cannot hide a later successful dispatch witness', async () => {
  const native = newerWriter({ id: 101, event: 'schedule', created_at: new Date(Date.now() - 20 * 60000).toISOString() });
  const { scheduler, calls, data } = setup([native, newerWriter(), oldQueue()], new Map([
    [101, [{ name: 'sync', conclusion: 'skipped' }]],
    [100, [{ name: 'sync', conclusion: 'success' }]],
  ]));
  await tick(scheduler);
  assert.equal(countPosts(calls), 1);
  assert.equal(data.get('stalled_queue').witness_run_id, 100);
});
test('partial sync failure proves liveness but never counts as successful health', async () => {
  const { scheduler, calls, data } = setup([newerWriter({ conclusion: 'failure', display_title: '[periodic] Sync' }), oldQueue()],
    new Map([[100, [{ name: 'sync', status: 'completed', conclusion: 'failure', steps: [
      { name: 'Generate previews and optionally sync', status: 'completed', conclusion: 'failure' },
    ] }]]]));
  await tick(scheduler);
  assert.equal(countPosts(calls), 1);
  assert.equal(data.get('stalled_queue').witness_run_id, 100);
  const response = await scheduler.fetch(new Request('https://scheduler/health'));
  assert.equal(response.status, 503);
  assert.equal((await response.json()).last_success, null);
});
test('failure before actual sync is not a liveness witness', async () => {
  const { scheduler, calls, data } = setup([newerWriter({ conclusion: 'failure' }), oldQueue()],
    new Map([[100, [{ name: 'sync', status: 'completed', conclusion: 'failure', steps: [
      { name: 'Load durable video state', status: 'completed', conclusion: 'failure' },
      { name: 'Generate previews and optionally sync', status: 'completed', conclusion: 'skipped' },
    ] }]]]));
  await tick(scheduler);
  assert.equal(countPosts(calls), 0);
  assert.equal(data.get('stalled_queue').witness_run_id, null);
});
