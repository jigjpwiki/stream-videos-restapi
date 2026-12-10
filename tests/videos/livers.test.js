import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadLivers, validateLivers } from '../../src/config/livers.js';

const entry = n => ({
  name: `Liver ${n}`,
  youtubeChannelId: 'UC' + String(n).padStart(22, '0'),
  wikiPageName: `Liver ${n}/動画一覧`,
  enabled: true,
});

test('root registry is valid without a fixed number of livers', async () => {
  const config = await loadLivers();
  assert.deepEqual(validateLivers(config), config);
});

test('adding, removing and disabling livers does not invalidate the registry', () => {
  for (const count of [0, 1, 52, 53, 74, 75, 120]) {
    const config = Array.from({ length: count }, (_, i) => ({ ...entry(i), enabled: i % 2 === 0 }));
    assert.equal(validateLivers(config).length, count);
  }
});

test('rejects malformed entries and reports the invalid field or duplicate', () => {
  assert.throws(() => validateLivers({}), /expected an array/);
  assert.throws(() => validateLivers([null]), /entry 1: expected an object/);
  for (const key of ['name', 'youtubeChannelId', 'wikiPageName']) {
    const missing = entry(1);
    delete missing[key];
    assert.throws(() => validateLivers([missing]), new RegExp(key));
    assert.throws(() => validateLivers([{ ...entry(1), [key]: ' ' }]), new RegExp(key));
  }
  assert.throws(() => validateLivers([{ ...entry(1), youtubeChannelId: '@handle' }]), /invalid YouTube channel ID/);
  assert.throws(() => validateLivers([{ ...entry(1), enabled: 'true' }]), /enabled must be true or false/);
  assert.throws(() => validateLivers([{ ...entry(1), wikiPageOptional: 'true' }]), /wikiPageOptional must be true or false/);
  assert.throws(() => validateLivers([entry(1), { ...entry(2), youtubeChannelId: entry(1).youtubeChannelId }]), /entry 2: duplicate youtubeChannelId/);
  assert.throws(() => validateLivers([entry(1), { ...entry(2), wikiPageName: entry(1).wikiPageName, enabled: false }]), /entry 2: duplicate wikiPageName/);
});
