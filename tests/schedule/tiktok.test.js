import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {normalize,classify} from '../../src/schedule/normalize.js';
import {formatRows,replaceSections} from '../../src/schedule/formatWiki.js';
import {run} from '../../src/schedule/index.js';
const fixture=JSON.parse(await readFile(new URL('./fixture.json',import.meta.url)));
const config=JSON.parse(await readFile(new URL('../../src/schedule/config.json',import.meta.url)));
const now=new Date(fixture.now);
const [key,person]=Object.entries(config).find(([k])=>k.startsWith('tiktok:'));
const login=key.slice(7),date=new Date(+now-600000).toISOString();
const row={name:person.displayName,tiktokid:login,roomId:'7718355219687820084',title:'not published',date,status:'live',type:'stream',url:'https://www.tiktok.com/@'+login+'/live'};
test('TikTok accepts only canonical public LIVE links and exact string room IDs',()=>{
 const stats={};const rows=normalize([row,row,{...row,status:'archive'},{...row,status:'upcoming'},{...row,roomId:Number(row.roomId)},{...row,url:'https://evil.example/@'+login+'/live'},{...row,url:'https://www.tiktok.com/@other/live'}],'tiktok',stats);
 assert.equal(rows.length,1);assert.equal(rows[0].id,row.roomId);assert.equal(stats.duplicate,1);assert.equal(stats.invalidIdentity,1);assert.equal(stats.invalidURL,2);
 const section=classify(rows,now,config);assert.equal(section.upcoming.length,0);assert.equal(section.live[0].facePage,person.facePage);assert.match(formatRows(section.live,''),/fa-tiktok,#000000/);
});
test('verified YouTube pairing preserves both links in one line; distinct or ambiguous streams stay separate',()=>{
 const t=normalize([row],'tiktok')[0],y={platform:'youtube',identity:person.youtubeIdentity,id:'abcdefghijk',name:person.displayName,date,status:'live',url:'https://www.youtube.com/watch?v=abcdefghijk'};
 const a=classify([t,y],now,config);assert.equal(a.live.length,1);const text=formatRows(a.live,'');assert.ok(text.includes(y.url)&&text.includes(row.url));assert.equal(text.split('\n').length,1);
 assert.equal(classify([t,{...y,date:new Date(+now-3600000).toISOString()}],now,config).live.length,2);
 assert.equal(classify([t,{...y,identity:'different'}],now,config).live.length,2);
 assert.equal(classify([t,y,{...y,id:'lmnopqrstuv'}],now,config).live.length,3);
});
test('TikTok-only dry run uses two existing public JSON URLs and no platform API',async()=>{
 const output=await mkdtemp(join(tmpdir(),'wiki-tiktok-'));const calls=[];
 try{
  const report=await run({now,output,env:{WIKI_API_BASE_URL:'https://api.wikiwiki.jp/jigjp',WIKI_PASSWORD:'test',DRY_RUN:'true'},fetchImpl:async(url,options)=>{
   const u=new URL(url);calls.push(u.hostname+u.pathname);assert.notEqual(options.method,'PUT');
   if(u.hostname==='www.jigdule.jp'){
    if(u.pathname.endsWith('/last_updated.json'))return Response.json({tiktok:now.toISOString()});
    if(u.pathname.endsWith('/tiktok.json'))return Response.json([row]);
    return Response.json([]);
   }
   if(u.hostname==='api.wikiwiki.jp')return Response.json(u.pathname.endsWith('/auth')?{token:'test'}:{source:fixture.source});
   assert.fail('unexpected external API');
  }});
  assert.equal(report.tiktok.status,'ok');assert.equal(report.live,1);assert.equal(report.written,false);
  assert.ok((await readFile(join(output,'preview.wiki'),'utf8')).includes(row.url));
  assert.equal(calls.filter(s=>s.includes('jigdule.jp/data/tiktok.json')).length,1);
 }finally{await rm(output,{recursive:true,force:true});}
});
test('stale or invalid TikTok data shows explicit update-waiting notice without pretending offline',async()=>{
 for(const meta of [{tiktok:new Date(+now-36*60000).toISOString()},{tiktok:'bad'},{tiktok:now.toISOString()}]){
  const output=await mkdtemp(join(tmpdir(),'wiki-tiktok-stale-'));
  try{
   const report=await run({now,output,fixture:{...fixture,youtube:[],twitch:[],tiktok:{bad:true},last_updated:meta}});
   assert.notEqual(report.tiktok.status,'ok');assert.equal(report.live,0);
   const text=await readFile(join(output,'preview.wiki'),'utf8');assert.match(text,/TikTok LIVEの情報は更新待ちです/);
  }finally{await rm(output,{recursive:true,force:true});}
 }
});
