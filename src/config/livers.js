import { readFile } from 'node:fs/promises';

// Single source of truth: edit 00-livers.json at the repository root.
export const liversFile = new URL('../../00-livers.json', import.meta.url);

export function validateLivers(config) {
  if (!Array.isArray(config)) throw new Error('00-livers.json: expected an array');
  const channelIds = new Set();
  const wikiPages = new Set();
  for (const [index, liver] of config.entries()) {
    const label = `00-livers.json: entry ${index + 1}`;
    if (!liver || typeof liver !== 'object' || Array.isArray(liver)) {
      throw new Error(`${label}: expected an object`);
    }
    for (const key of ['name', 'youtubeChannelId', 'wikiPageName']) {
      if (typeof liver[key] !== 'string' || !liver[key].trim() || liver[key] !== liver[key].trim()) {
        throw new Error(`${label}: ${key} must be a non-empty string without surrounding whitespace`);
      }
    }
    if (!/^UC[A-Za-z0-9_-]{22}$/.test(liver.youtubeChannelId)) {
      throw new Error(`${label}: invalid YouTube channel ID (UC + 22 characters)`);
    }
    if (typeof liver.enabled !== 'boolean') throw new Error(`${label}: enabled must be true or false`);
    if (liver.wikiPageOptional !== undefined && typeof liver.wikiPageOptional !== 'boolean') throw new Error(`${label}: wikiPageOptional must be true or false`);
    if (channelIds.has(liver.youtubeChannelId)) throw new Error(`${label}: duplicate youtubeChannelId`);
    if (wikiPages.has(liver.wikiPageName)) throw new Error(`${label}: duplicate wikiPageName`);
    channelIds.add(liver.youtubeChannelId);
    wikiPages.add(liver.wikiPageName);
  }
  return config;
}

export async function loadLivers() {
  return validateLivers(JSON.parse(await readFile(liversFile, 'utf8')));
}
