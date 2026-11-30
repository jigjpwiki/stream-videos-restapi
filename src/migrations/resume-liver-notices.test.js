import test from 'node:test';
import assert from 'node:assert/strict';
import {matchesAfter} from './resume-liver-notices.js';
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
