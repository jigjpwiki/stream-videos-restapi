import { timestamp } from './http.js';
export const day = date => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date(date));
export function normalize(data, platform, stats = {}) {
  if (!Array.isArray(data)) throw new Error(`Invalid ${platform} JSON array`);
  const records = new Map();
  const skip = reason => { stats[reason] = (stats[reason] || 0) + 1; };
  for (const row of data) {
    if (!row || typeof row !== 'object' || typeof row.status !== 'string') throw new Error(`Invalid ${platform} record`);
    if (row.status === 'archive' || row.type === 'video') { skip('archiveOrVideo'); continue; }
    if (!['live', 'upcoming'].includes(row.status) || row.type !== 'stream') { skip('notStream'); continue; }
    if (typeof row.name !== 'string' || typeof row.url !== 'string') throw new Error(`Invalid ${platform} fields`);
    if (!timestamp(row.date)) { skip('invalidDate'); continue; }
    let url;
    try { url = new URL(row.url); } catch { skip('invalidURL'); continue; }
    if (url.protocol !== 'https:' || url.username || url.password || url.port) { skip('invalidURL'); continue; }
    let id, identity, canonical;
    if (platform === 'youtube') {
      if (!['youtube.com', 'www.youtube.com', 'youtu.be'].includes(url.hostname)) { skip('invalidURL'); continue; }
      id = url.hostname === 'youtu.be' ? url.pathname.slice(1) : url.pathname === '/watch' ? url.searchParams.get('v') : /^\/live\/([\w-]+)$/.exec(url.pathname)?.[1];
      identity = row.youtubeid;
      if (!/^[\w-]{11}$/.test(id || '') || !/^UC[\w-]{22}$/.test(identity || '')) { skip('invalidIdentity'); continue; }
      canonical = `https://www.youtube.com/watch?v=${id}`;
    } else if (platform === 'tiktok') {
      identity = typeof row.tiktokid === 'string' ? row.tiktokid.toLowerCase() : '';
      if (row.status !== 'live') { skip('notStream'); continue; }
      if (!['tiktok.com','www.tiktok.com'].includes(url.hostname) || !/^[a-z0-9_.]{1,30}$/.test(identity) || url.pathname.replace(/\/$/,'').toLowerCase() !== '/@'+identity+'/live') { skip('invalidURL'); continue; }
      if (typeof row.roomId !== 'string' || !/^[1-9][0-9]{0,24}$/.test(row.roomId)) { skip('invalidIdentity'); continue; }
      id = row.roomId; canonical = 'https://www.tiktok.com/@'+identity+'/live';
    } else if (platform === 'twitch') {
      identity = typeof row.twitchid === 'string' ? row.twitchid.toLowerCase() : '';
      if (!['twitch.tv', 'www.twitch.tv'].includes(url.hostname) || !/^[a-z0-9_]{1,25}$/.test(identity) || url.pathname.replace(/\/$/, '').toLowerCase() !== `/${identity}`) { skip('invalidURL'); continue; }
      id = identity; canonical = `https://www.twitch.tv/${identity}`;
    } else throw new Error('Unknown schedule platform');
    const item = { platform, id, identity, name: row.name, status: row.status, date: row.date, url: canonical };
    if (records.has(id)) {
      if (records.get(id).identity !== identity) throw new Error('Conflicting stream identity');
      skip('duplicate'); continue;
    }
    records.set(id, item);
  }
  return [...records.values()];
}
export function classify(records, now, config = {}) {
  const live = [], upcoming = [];
  const windowStart = +now, windowEnd = windowStart + 12 * 60 * 60 * 1000;
  for (const row of records) {
    const person = config[`${row.platform}:${row.identity}`];
    const item = { ...row, name: person?.displayName || row.name, facePage: person?.facePage, menuOrder: person?.menuOrder ?? Number.MAX_SAFE_INTEGER };
    if (row.status === 'live') live.push(item);
    else if (row.status === 'upcoming') {
      const startsAt = Date.parse(row.date);
      // Rolling window, inclusive at both ends; no JST calendar-day cutoff.
      if (startsAt >= windowStart && startsAt <= windowEnd) upcoming.push(item);
    }
  }
  const sorted = rows => rows.sort((a, b) => Date.parse(a.date) - Date.parse(b.date) || a.menuOrder - b.menuOrder || `${a.platform}:${a.id}`.localeCompare(`${b.platform}:${b.id}`, 'en')).slice(0, 10);
  // The existing account mapping links TikTok to a verified YouTube channel, never a display name.
  // Only unambiguous near-time live pairs are combined, before the existing ten-row cap.
  const yt=live.filter(r=>r.platform==='youtube'), tt=live.filter(r=>r.platform==='tiktok');
  const match=(y,t)=>config['tiktok:'+t.identity]?.youtubeIdentity===y.identity &&
    day(y.date)===day(t.date) && Math.abs(Date.parse(y.date)-Date.parse(t.date))<=10*60000;
  const paired=new Map(),used=new Set();
  for(const y of yt){
    const candidates=tt.filter(t=>match(y,t));
    if(candidates.length!==1 || yt.filter(other=>match(other,candidates[0])).length!==1)continue;
    paired.set(y,candidates[0]);used.add(candidates[0]);
  }
  return { live: sorted(live.filter(r=>!used.has(r)).map(r=>paired.has(r)?{...r,tiktokUrl:paired.get(r).url}:r)), upcoming: sorted(upcoming) };
}
