import { wikiHttpClient } from './wikiHttp.js';
import { HttpRequestError } from '../schedule/http.js';

export class WikiPageNotFoundError extends HttpRequestError {
  constructor() {
    super('Wiki GET', 'page_not_found', 404);
    this.name = 'WikiPageNotFoundError';
  }
}

// Never expose credentials/remote bodies in errors. No retries for ambiguous PUTs.
export function videoWikiClient(env = process.env, fetchImpl = fetch, options = {}) {
  const base = env.WIKI_API_BASE_URL?.replace(/\/$/, '');
  if (base !== 'https://api.wikiwiki.jp/jigjp' || !env.WIKI_PASSWORD) throw new Error('Expected jigjp Wiki configuration');
  const request = wikiHttpClient(fetchImpl, options);
  let token;
  const headers = async () => {
    if (!token) {
      const auth = await request('Wiki auth', `${base}/auth`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: env.WIKI_PASSWORD }) });
      if (typeof auth?.token !== 'string' || !auth.token) throw new HttpRequestError('Wiki auth', 'invalid_response');
      token = auth.token;
    }
    return { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  };
  return {
    async get(page, {operation='get'} = {}) {
      // Authentication failures (including auth 404) are never page-not-found.
      const pageHeaders = await headers();
      let data;
      try {
        data = await request('Wiki GET', `${base}/page/${encodeURIComponent(page)}`, { headers: pageHeaders, wikiOperation: operation });
      } catch (error) {
        if (error instanceof HttpRequestError && error.code === 'http_error' && error.status === 404) throw new WikiPageNotFoundError();
        throw error;
      }
      if (typeof data?.source !== 'string') throw new HttpRequestError('Wiki GET', 'invalid_response');
      return data.source;
    },
    async put(page, source) {
      if (env.DRY_RUN !== 'false' || env.VIDEO_WIKI_WRITE_ENABLED !== 'true') throw new Error('Video Wiki write disabled');
      await request('Wiki PUT', `${base}/page/${encodeURIComponent(page)}`, { method: 'PUT', headers: await headers(), body: JSON.stringify({ source }) });
    },
  };
}

// WIKIWIKI can store literal emoji as decimal character references.
// Treat only these code points as equivalent, and only when verifying a PUT.
// ASCII references (including Wiki syntax), arbitrary Unicode, and every
// other change must still compare exactly.
const wikiEmoji = /^(?:\p{Emoji}|\u200D|\uFE0E|\uFE0F|\u20E3)$/u;
function canonicalEmoji(source) {
  return source.replace(/&#([0-9]{1,7});|[^\x00-\x7F]/gu, (token, decimal) => {
    const cp = decimal === undefined ? token.codePointAt(0) : Number(decimal);
    if (cp <= 0x7f || cp > 0x10ffff || !wikiEmoji.test(String.fromCodePoint(cp))) return token;
    return '&#' + cp + ';';
  });
}
export function wikiWriteMatches(expected, actual) {
  return expected === actual || (typeof expected === 'string' && typeof actual === 'string' &&
    canonicalEmoji(expected) === canonicalEmoji(actual));
}

export class WikiEditError extends Error {
  constructor(code, operation, message) {
    super(message);
    this.name = 'WikiEditError';
    this.code = code;
    this.operation = operation;
    if (operation === 'verify_get') {
      this.writeAttempted = true;
      this.writeUnverified = true;
    }
  }
}

// Shared by ingestion and manual classification. Save recovery material before PUT.
export async function guardedEdit({ wiki, page, transform, save, dryRun = true, writeEnabled = false }) {
  let writeAttempted=false;
  const read=async operation=>{try{return await wiki.get(page,{operation});}catch(error){if(error instanceof HttpRequestError){error.operation??=operation;if(writeAttempted){error.writeAttempted=true;error.writeUnverified=true;}}throw error;}};
  const before = await read('get');
  const after = await transform(before);
  if (typeof after !== 'string') throw new Error('Invalid transformed source');
  await save(before, after);
  if (after === before) return { changed: false, written: false };
  if (dryRun || !writeEnabled) return { changed: true, written: false };
  if (await read('conflict_get') !== before) throw new WikiEditError('wiki_conflict', 'conflict_get', 'Wiki conflict; retry next run');
  writeAttempted=true;
  try { await wiki.put(page, after); } catch (error) {
    // A lost PUT response is ambiguous. Never replay it; only verified after-image equivalence permits success.
    if(error instanceof HttpRequestError){error.operation??='put';if(error.operation==='put')error.writeAttempted=true;}
    const ambiguous = !(error instanceof HttpRequestError) || ['timeout','network_error'].includes(error.code) || error.status >= 500;
    if (!ambiguous) throw error;
    if (wikiWriteMatches(after, await read('verify_get'))) return { changed:true, written:true, recovered:true };
    throw error;
  }
  if (!wikiWriteMatches(after, await read('verify_get'))) throw new WikiEditError('wiki_verification_failed', 'verify_get', 'Wiki verification failed; inspect recovery preview');
  return { changed: true, written: true };
}
