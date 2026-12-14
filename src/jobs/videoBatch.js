import {createWikiRateLimit,isWikiRateLimited} from '../services/wikiHttp.js';
import {requestErrorDetails} from '../schedule/http.js';
import {classifierClient} from '../classification/sync.js';
import { mkdir, writeFile } from 'node:fs/promises';
import { loadLivers } from '../config/livers.js';
import { loadState, saveState, loadCache, saveCache } from '../services/storage.js';
import { videoWikiClient, WikiPageNotFoundError, WikiEditError } from '../services/wikiwiki.js';
import { getChannelVideos, getChannelHistoryPage, quotaRequest } from '../services/youtube.js';
import { updateLiverVideos } from './updateVideos.js';

export function positiveInt(value, fallback, max = 365) {
  if (value === undefined || value === '') return fallback;
  if (!/^\d+$/.test(String(value)) || +value < 1 || +value > max) throw new Error('Invalid positive integer configuration');
  return +value;
}
export function selectDue(livers, state, now, { batchSize = 5, intervalHours = 2 } = {}) {
  return livers.filter(l => l.enabled).filter(l => {
    const s = state.channels?.[l.youtubeChannelId];
    // A confirmed absent optional Wiki page is checked again after one day.
    if (l.wikiPageOptional && s?.status === 'page_missing') {
      return !Number.isFinite(Date.parse(s.lastAttemptAt)) || +now - Date.parse(s.lastAttemptAt) >= 24 * 3600000;
    }
    return !!s?.history || !s?.lastSuccessAt || !Number.isFinite(Date.parse(s.lastSuccessAt)) || +now - Date.parse(s.lastSuccessAt) >= intervalHours * 3600000;
  }).sort((a,b) => {
    const sa = state.channels?.[a.youtubeChannelId] ?? {};
    const sb = state.channels?.[b.youtubeChannelId] ?? {};
    // Least recently attempted first avoids permanent failures starving unvisited channels.
    return (Date.parse(sa.lastAttemptAt) || 0) - (Date.parse(sb.lastAttemptAt) || 0) || a.youtubeChannelId.localeCompare(b.youtubeChannelId);
  }).slice(0, batchSize);
}
// A name must resolve unambiguously; an explicit channel ID also works.
export function resolveBackfillTarget(livers, value) {
  const key = value?.trim();
  if (!key) return null;
  const matches = livers.filter(l => l.name === key || l.youtubeChannelId === key);
  if (matches.length !== 1) throw new Error('Backfill target is missing or ambiguous; use the exact registered name or channel ID');
  if (!matches[0].enabled) throw new Error('Backfill target is disabled; enable it in 00-livers.json first');
  return matches[0];
}

export async function runVideos({ env = process.env, now = new Date(), livers, state, cache, wiki,
  rateLimit=createWikiRateLimit(),update = updateLiverVideos, persistState = saveState, persistCache = saveCache, output = 'work/videos',
} = {}) {
  const batchSize = positiveInt(env.BATCH_SIZE, 5, 52);
  const daysBack = positiveInt(env.DAYS_BACK, 14);
  const ingestionLimit = positiveInt(env.CLASSIFIER_INGEST_BATCH_SIZE, 10, 50);
  const intervalHours = positiveInt(env.VIDEO_INTERVAL_HOURS, 2, 168);
  const { request, usage } = quotaRequest(positiveInt(env.VIDEO_QUOTA_BUDGET, 40, 50));
  const dryRun = env.DRY_RUN !== 'false' || env.VIDEO_WIKI_WRITE_ENABLED !== 'true';
  livers ??= await loadLivers();
  state = structuredClone(state ?? await loadState());
  cache = structuredClone(cache ?? await loadCache());
  state.version = 2; state.channels ??= {};
  const target = resolveBackfillTarget(livers, env.BACKFILL_LIVER);
  const mode = target ? (env.BACKFILL_MODE || 'all') : null;
  if (mode && !['all','days','restart'].includes(mode)) throw new Error('Invalid backfill mode');
  const targets = target ? [target] : selectDue(livers, state, now, { batchSize, intervalHours });
  const report = { processedAt: now.toISOString(), dryRun, total: livers.length, enabled: livers.filter(l=>l.enabled).length,
    selected: targets.map(l=>l.youtubeChannelId), backfill: target ? { name: target.name, mode, daysBack: mode==='days' ? daysBack : undefined } : null,
    results: {}, quota: usage, channels: state.channels };
  if (targets.length && !env.YOUTUBE_API_KEY) throw new Error('Missing YouTube API key');
  wiki ??= videoWikiClient(env,fetch,{rateLimit});
  const classifier=(env.CLASSIFIER_CUSTODY_ENABLED==='true'||env.CLASSIFIER_CUSTODY_READ_ENABLED==='true')?classifierClient(env):undefined;
  for (const liver of targets) {
    const id = liver.youtubeChannelId;
    const cooldown=rateLimit.snapshot();
    if(cooldown.retryAt){report.results[id]={success:false,outcome:'deferred',reason:'rate_limited',...cooldown};continue;}
    const previous=structuredClone(state.channels[id]);
    const status = state.channels[id] ??= {};
    status.firstAttemptAt ??= now.toISOString();
    const manualDays = mode === 'days';
    const fullHistory = !manualDays && (mode === 'all' || mode === 'restart' || !!status.history || !Number.isFinite(Date.parse(status.lastSuccessAt)));
    if (fullHistory && (!status.history || mode === 'restart')) status.history = { startedAt: now.toISOString(), pageToken: null };
    const history = fullHistory ? status.history : undefined;
    const lastSuccessAt = manualDays ? undefined : status.lastSuccessAt ?? status.firstAttemptAt;
    status.lastAttemptAt = now.toISOString();
    let checkingPage = false;
    try {
      // Before a first backfill or a missing-page recheck, verify the page
      // exists without spending YouTube quota or creating a Wiki page.
      if (liver.wikiPageOptional && (!Number.isFinite(Date.parse(previous?.lastSuccessAt)) || previous?.status === 'page_missing')) {
        checkingPage = true;
        await wiki.get(liver.wikiPageName);
        checkingPage = false;
      }
      const result = await update(liver, env.YOUTUBE_API_KEY, { wiki, cache, now, daysBack, lastSuccessAt, history, dryRun, writeEnabled: !dryRun, output, classifier, ingestionLimit, custodyEnabled:env.CLASSIFIER_CUSTODY_ENABLED==='true', checkpointCache:persistCache,
        fetchVideos: (channel, key, options) => getChannelVideos(channel, key, { ...options, request }),
        fetchHistoryPage: (channel, key, options) => getChannelHistoryPage(channel, key, { ...options, request }) });
      if (!result.success) throw new Error('Liver update failed');
      if (history) {
        if (!result.history || typeof result.history.complete !== 'boolean') throw new Error('Missing history progress');
        if (result.history.complete) {
          // Preserve an existing incremental watermark; catch uploads published during history traversal.
          status.lastSuccessAt ??= history.startedAt;
          if (!Number.isFinite(Date.parse(status.lastSuccessAt))) status.lastSuccessAt = history.startedAt;
          status.historyCompletedAt = now.toISOString();
          delete status.history;
        } else {
          if (typeof result.history.nextPageToken !== 'string' || !result.history.nextPageToken) throw new Error('Missing history cursor');
          status.history = { ...history, pageToken: result.history.nextPageToken };
        }
      } else if (!manualDays) status.lastSuccessAt = now.toISOString();
      status.status = status.history ? 'backfill_pending' : 'success'; status.failures = 0;
      report.results[id] = result;
    } catch (error) {
      if(isWikiRateLimited(error)){
        rateLimit.postpone(error);
        if(previous)state.channels[id]=previous;else delete state.channels[id];
        report.results[id]={success:false,outcome:'deferred',...requestErrorDetails(error),...rateLimit.snapshot()};
      }else if(liver.wikiPageOptional && error instanceof WikiPageNotFoundError &&
        (checkingPage || (error.operation === 'get' && !error.writeAttempted && !error.writeUnverified))){
        // A missing personal list does not affect the independent front-page
        // schedule. Preserve prior success/cursor; do not pretend a fetch succeeded.
        state.channels[id] = { ...previous, firstAttemptAt: status.firstAttemptAt,
          lastAttemptAt: now.toISOString(), status: 'page_missing', failures: 0 };
        report.results[id] = { success: true, skipped: true, outcome: 'page_missing', page: liver.wikiPageName, written: false };
      }else{
        status.status = 'failed'; status.failures = (status.failures ?? 0) + 1;
        // Fixed diagnostic, no remote body or credentials. Failed attempts never move success watermark.
        const details = error instanceof WikiEditError ? {
          reason: error.code, operation: error.operation,
          ...(error.writeAttempted ? {writeAttempted:true,writeUnverified:true} : {}),
        } : requestErrorDetails(error);
        report.results[id] = { success: false, outcome:'failed', error: 'Fetch, section, or Wiki conflict/write verification failed', ...details };
        console.warn(JSON.stringify({phase:'videos',level:'error',channelId:id,page:liver.wikiPageName,...details}));
      }
    }
    // Checkpoint independently: one failed channel cannot discard another's progress.
    if (!dryRun) { await persistCache(cache); await persistState(state); }
  }
  report.deferred=Object.values(report.results).filter(r=>r.outcome==='deferred').length;
  report.failed=Object.values(report.results).some(r=>!r.success&&r.outcome!=='deferred');
  report.pageMissing=Object.values(report.results).filter(r=>r.outcome==='page_missing').length;
  report.historyPending=Object.keys(report.results).filter(id=>report.results[id].success && report.results[id].history?.complete===false).length;
  report.complete=!report.failed&&!report.deferred&&!report.historyPending;
  report.outcome=report.failed?'failure':report.deferred?'deferred':report.historyPending?'backfill_pending':'success';
  await mkdir(output, { recursive: true });
  await writeFile(`${output}/report.json`, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({ total: report.total, enabled: report.enabled, selected: targets.length, dryRun, historyPending:report.historyPending, backfill:report.backfill, failed: Object.values(report.results).filter(r=>!r.success&&r.outcome!=='deferred').length, deferred:report.deferred,pageMissing:report.pageMissing,outcome:report.outcome,complete:report.complete }));
  return report;
}
