import test from 'node:test';
import assert from 'node:assert/strict';
import {rosterFromMenu,transform,includeLine,prepareMaster,MASTER} from './migrate-liver-notices.js';
test('only configured active groups, not retired or Palette Project',()=>{
 const menu='*ライバーデータベース\n**[[ProForma Nova]]\n&ref(銘兎目あう/face.png);[[銘兎目あう]]\n**パレデミア学園\n&ref(黄金つむぎ/face.png);[[黄金つむぎ]]\n&ref(彼方ルカ/face.png);\n**VTuber登龍門\n&ref(秋桜しゅお/face.png);\n**Palette Project\n&ref(七海ロナ/face.png);\n**jig.jp所属\n&ref(変幻リメ/face.png);\n';
 const r=rosterFromMenu(menu);assert.deepEqual(r.warnings,[]);assert.equal(r.roster.length,4);assert.ok(!r.roster.some(x=>x.name==='彼方ルカ'||x.name==='七海ロナ'));
});
test('exact person and open mode, no box top dependency',()=>{
 const s=includeLine('PN','銘兎目あう','PERSON:METOMEAU FRONT:ON');
 assert.match(s,/銘兎目あう\|METOMEAU/);assert.ok(s.includes('SWITCH:OPEN'));assert.ok(!s.includes('BOXTOP'));assert.ok(!s.includes('FRONT:'));assert.ok(s.includes(MASTER));
});
test('replace only notice; keep heading anchor and adjacent content',()=>{
 const src='*お知らせ [#abcd]\n**グッズ情報\nCENTER:&size(16){\'\'現在グッズ情報はありません\'\'};\n\n*目次\n#contents\n*紹介\n本文\n';
 const a=transform(src,'PD','黄金つむぎ','');assert.equal(a.status,'replace');assert.ok(a.after.includes('*[[お知らせ>FrontPage/重要なお知らせ/マスター]] [#abcd]'));assert.ok(a.after.endsWith('*目次\n#contents\n*紹介\n本文\n'));assert.ok(!a.after.includes('現在グッズ情報はありません'));assert.ok(a.legacy.includes('現在グッズ情報はありません'));
});
test('insert before contents and preserve everything else',()=>{
 const src='プロフィール表\n*目次\n#contents\n*紹介\n本文\n';
 const a=transform(src,'PD','黄金つむぎ','');assert.equal(a.status,'insert');assert.ok(a.after.startsWith('プロフィール表\n*[[お知らせ>FrontPage/重要なお知らせ/マスター]]\n'));assert.ok(a.after.endsWith('*目次\n#contents\n*紹介\n本文\n'));
});
test('holds for permanent notices, ambiguous boundaries, and missing insertion anchors',()=>{
 for(const src of ['*お知らせ\n卒業のお知らせ\n*紹介\n本文\n','*お知らせ\n#fold(A,open){{\n*紹介\n','*その他\n本文\n','*お知らせ\nA\n*おしらせ\nB\n'])assert.equal(transform(src,'PD','黄金つむぎ','').status,'hold');
});
test('repeat transformation is a no-op',()=>{
 const a=transform('*お知らせ\n*目次\n#contents\n','PD','黄金つむぎ','');
 assert.equal(transform(a.after,'PD','黄金つむぎ','').status,'unchanged');
});

test('real responsive main layout: insert within main column, not sidebar',()=>{
 const src='#responsive_layout_container{{{{\n#responsive_layout_item(8){{{\n#flex_box{{\nプロフィール\n}}\n*紹介\n本文\n}}}\n#responsive_layout_item(4){{\n*お知らせ\nサイドバー\n}}\n}}}}\n';
 const a=transform(src,'PD','黄金つむぎ','');
 assert.equal(a.status,'insert');assert.ok(a.after.includes('*[[お知らせ>FrontPage/重要なお知らせ/マスター]]'));assert.ok(a.after.endsWith('#responsive_layout_item(4){{\n*お知らせ\nサイドバー\n}}\n}}}}\n'));
});
test('unmatched live legacy notices are not deleted',()=>{
 assert.equal(transform('*お知らせ\n販売中の独自リンク\n*紹介\n本文\n','PD','黄金つむぎ','').status,'hold');
});
test('known master tweet permits replacing the original complete fold',()=>{
 const src='*お知らせ\n#fold(販売,open){{\n販売\n#twitter_tweet(12345)\n}}\n*紹介\n本文\n';
 const master='*告知 &null{TYPE:GOODSLIMIT BOX:PD PERSON:黄金つむぎ SWITCH:OPEN};\n#fold(販売,open){{\n販売\n#twitter_tweet(12345)\n}}\n';
 assert.equal(transform(src,'PD','黄金つむぎ',master).status,'replace');
});

test('do not turn full-body image subsection into child of notice',()=>{
 const src='プロフィール\n**全身画像 [#e507758c]\n画像\n*[[動画一覧>./動画一覧]] [#videos]\n動画\n';
 const a=transform(src,'PD','雛菊のん','');
 assert.equal(a.status,'insert');assert.ok(a.after.indexOf('画像\n*[[お知らせ>')>0);assert.ok(a.after.endsWith('*[[動画一覧>./動画一覧]] [#videos]\n動画\n'));
});
test('restore existing commented heading anchor without losing the commented tweet',()=>{
 const src='プロフィール\n//*お知らせ [#xdf7babb]\n//#twitter_tweet(12345)\n\n*紹介\n本文\n';
 const a=transform(src,'TB','秋桜しゅお','');
 assert.equal(a.status,'insert');assert.ok(a.after.includes('*[[お知らせ>FrontPage/重要なお知らせ/マスター]] [#xdf7babb]'));assert.ok(a.after.includes('//#twitter_tweet(12345)'));assert.ok(!a.after.includes('//*お知らせ'));
});

test('individual-only master entries and graduation deduplication',()=>{
 const g='*卒業 &null{TYPE:NEWS BOX:PN PERSON:HINOHARUI FRONT:ON BOXTOP:OFF SWITCH:OPEN}; [#aaa]\n#fold(卒業,open){{\n卒業\n#twitter_tweet(2125529947464765938)\n}}\n';
 const master=prepareMaster(g+g.replace('SWITCH:OPEN','SWITCH:CLOSE').replace(',open)',',close)'));
 assert.ok(!master.includes('PERSON:HINOHARUI'));
 assert.ok(master.includes('FRONT:ON BOXTOP:OFF SWITCH:OPEN'));
 assert.equal((master.match(/PERSON:花晴りら FRONT:OFF BOXTOP:OFF SWITCH:OPEN/g)||[]).length,3);
 assert.equal((master.match(/PERSON:天堂ライラ FRONT:OFF BOXTOP:OFF SWITCH:OPEN/g)||[]).length,2);
 assert.equal(prepareMaster(master),master);
 const src='*お知らせ [#abc]\n#fold(卒業,open){{\n卒業\n#twitter_tweet(2125529947464765938)\n}}\n*紹介\n本文\n';
 const res=transform(src,'PN','火乃晴るい',master);
 assert.equal(res.status,'replace');
 assert.ok(res.after.includes('#twitter_tweet(2125529947464765938)'));
 assert.ok(res.after.includes('#includex('));
 assert.equal(transform(res.after,'PN','火乃晴るい',master).status,'unchanged');
});
test('special individual migration only after all reviewed original lines match',()=>{
 const master=prepareMaster('');
 const lines=master.split('\n').filter(x=>x.startsWith('CENTER:'));
 const src='*近況お知らせ欄\n**グッズ情報 [#abc]\n'+lines.join('\n')+'\n*紹介\n本文\n';
 const res=transform(src,'PD','天堂ライラ',master);
 assert.equal(res.status,'replace');
 assert.ok(!res.after.includes('CENTER:'));
 assert.equal(transform(src.replace('入学グッズ','新規告知'),'PD','天堂ライラ',master).status,'hold');
});
