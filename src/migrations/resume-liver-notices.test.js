import test from 'node:test';
import assert from 'node:assert/strict';
import {matchesAfter,matchesMaster} from './resume-liver-notices.js';
const expected='前文\n*[[お知らせ>FrontPage/重要なお知らせ/マスター]]\n#includex(example)\n*紹介 [#abcd1234]\n本文\n';
const actual=expected.replace(']]\n',']] [#hd2da00b]\n');
test('accept only WIKIWIKI generated notice anchor',()=>{
 assert.equal(matchesAfter(expected,expected),true);
 assert.equal(matchesAfter(actual,expected),true);
 assert.equal(matchesAfter(actual.replace('本文','別の本文'),expected),false);
 assert.equal(matchesAfter(actual.replace('abcd1234','abcd4321'),expected),false);
 assert.equal(matchesAfter(actual.replace('#includex(example)','#includex(other)'),expected),false);
 assert.equal(matchesAfter(actual,expected.replace(']]\n',']] [#aaaaaaaa]\n')),false);
 assert.equal(matchesAfter(actual.replace('hd2da00b','invalid'),expected),false);
});

const wide='#responsive_layout_container{{{{{{{{{{{{\n#responsive_layout_item(8){{{{{{{{{{{\n#flex_box{{\n'+expected+'}}\n}}}}}}}}}}}\n#responsive_layout_item(4){{\nside\n}}\n}}}}}}}}}}}}\n';
const narrow=wide.replace('#responsive_layout_container{{{{{{{{{{{{','#responsive_layout_container{{{{{{').replace('#responsive_layout_item(8){{{{{{{{{{{','#responsive_layout_item(8){{{{{').replace('\n}}}}}}}}}}}\n','\n}}}}}\n').replace('\n}}}}}}}}}}}}\n','\n}}}}}}\n');
test('accept only matched responsive layout brace shortening, with or without new heading anchor',()=>{
 assert.notEqual(narrow,wide);
 assert.equal(matchesAfter(narrow,wide),true);
 assert.equal(matchesAfter(narrow.replace(']]\n',']] [#hd2da00b]\n'),wide),true);
 assert.equal(matchesAfter(wide,narrow),false);
 assert.equal(matchesAfter(narrow.replace('\n}}}}}\n','\n}}}}\n'),wide),false);
 assert.equal(matchesAfter(narrow.replace('side','other'),wide),false);
 assert.equal(matchesAfter(narrow.replace('#flex_box{{','#flex_box{{{').replace('本文\n}}\n','本文\n}}}\n'),wide),false);
 assert.equal(matchesAfter(narrow.replace('item(8)','item(7)'),wide),false);
 assert.equal(matchesAfter(narrow.replace('abcd1234','abcd5678'),wide),false);
});

test('allow exactly the reviewed documentation example change and no other master edits',()=>{
 const before='--識別子の例\n'+" &null{TYPE:GOODSLIMIT BOX:PN PERSON:NAKAMOTOOMACHI FRONT:ON BOXTOP:ON SWITCH:OPEN};"+'\n--識別子の詳細\n*実データ\nPERSON:NAKAMOTOOMACHI\n';
 const after=before.replace(" &null{TYPE:GOODSLIMIT BOX:PN PERSON:NAKAMOTOOMACHI FRONT:ON BOXTOP:ON SWITCH:OPEN};"," &null{TYPE:GOODSLIMIT BOX:PN PERSON:なかもとおまち FRONT:ON BOXTOP:ON SWITCH:OPEN};");
 assert.equal(matchesMaster(before,before),true);
 assert.equal(matchesMaster(after,before),true);
 assert.equal(matchesMaster(after.replace('*実データ','*変更'),before),false);
 assert.equal(matchesMaster(after.replace('PERSON:NAKAMOTOOMACHI\n','PERSON:なかもとおまち\n'),before),false);
});
