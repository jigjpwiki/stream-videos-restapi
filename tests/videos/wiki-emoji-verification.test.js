import { test } from 'node:test';
import assert from 'node:assert/strict';
import { guardedEdit, wikiWriteMatches, WikiEditError } from '../../src/services/wikiwiki.js';
import { HttpRequestError } from '../../src/schedule/http.js';

const before = '**ライブ配信（アーカイブ） [#archives]\n';
const row = '-12/14 &color(red){■};[[配信⚔️🛶🎮✨:https://www.youtube.com/watch?v=abcdefghijk]]\n';
const after = before + row;
const stored = before + row.replace('⚔️🛶🎮✨', '&#9876;&#65039;&#128758;&#127918;&#10024;');

test('decimal emoji references from WIKIWIKI are equivalent without relaxing other changes', () => {
  assert.equal(wikiWriteMatches(after, stored), true);
  assert.equal(wikiWriteMatches(after, after), true);
  assert.equal(wikiWriteMatches('👩‍💻👍🏽🇯🇵', '&#128105;&#8205;&#128187;&#128077;&#127997;&#127471;&#127477;'), true);
  assert.equal(wikiWriteMatches('[[title]]', '&#91;&#91;title]]'), false);
  assert.equal(wikiWriteMatches('あ', '&#12354;'), false);
  assert.equal(wikiWriteMatches('⚔️', '&#9876;'), false);
  assert.equal(wikiWriteMatches(after, stored.replace('abcdefghijk', 'lmnopqrstuv')), false);
  assert.equal(wikiWriteMatches(after, stored + 'human edit\n'), false);
  assert.equal(wikiWriteMatches('⚔️', '&#9999999;'), false);
});

test('normal and ambiguous PUT responses both verify normalized after-image without replay', async () => {
  for (const ambiguous of [false, true]) {
    let source = before, puts = 0;
    const wiki = {get: async () => source, put: async () => {
      puts++; source = stored;
      if (ambiguous) throw new HttpRequestError('Wiki PUT', 'network_error');
    }};
    const result = await guardedEdit({wiki,page:'P',transform:()=>after,save:async()=>{},dryRun:false,writeEnabled:true});
    assert.equal(result.written,true);
    assert.equal(Boolean(result.recovered),ambiguous);
    assert.equal(puts,1);
    const next = await guardedEdit({wiki,page:'P',transform:s=>s.includes('abcdefghijk')?s:after,save:async()=>{},dryRun:false,writeEnabled:true});
    assert.equal(next.written,false);
    assert.equal(puts,1);
  }
});

test('pre-PUT conflict stays byte-exact even for emoji, and real post-PUT differences fail', async () => {
  let reads=0,puts=0;
  await assert.rejects(guardedEdit({wiki:{get:async()=>reads++?'&#9876;&#65039;':'⚔️',put:async()=>puts++},
    page:'P',transform:s=>s+' new',save:async()=>{},dryRun:false,writeEnabled:true}),
    e=>e instanceof WikiEditError && e.code==='wiki_conflict' && e.operation==='conflict_get');
  assert.equal(puts,0);
  await assert.rejects(guardedEdit({wiki:{get:async()=>puts?stored+'human edit':before,put:async()=>puts++},
    page:'P',transform:()=>after,save:async()=>{},dryRun:false,writeEnabled:true}),
    e=>e instanceof WikiEditError && e.code==='wiki_verification_failed' && e.writeUnverified===true);
  assert.equal(puts,1);
});
