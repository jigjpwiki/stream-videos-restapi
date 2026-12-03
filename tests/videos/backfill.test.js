import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runVideos, selectDue, resolveBackfillTarget } from '../../src/jobs/videoBatch.js';
import { updateLiverVideos } from '../../src/jobs/updateVideos.js';
import { getChannelHistoryPage } from '../../src/services/youtube.js';

const now = new Date('2026-12-04T00:00:00Z');
const older = '2026-09-01T00:00:00Z';
const target = { name: 'なる', youtubeChannelId: 'UC0', wikiPageName: 'なる/動画一覧', enabled: true };
const other = { name: '別', youtubeChannelId: 'UC1', wikiPageName: '別/動画一覧', enabled: true };
const env = { YOUTUBE_API_KEY: 'test', DRY_RUN: 'false', VIDEO_WIKI_WRITE_ENABLED: 'true' };
const source = '**ライブ配信（アーカイブ） [#archives]\n**投稿動画 [#edited_videos]\n***Shorts動画 [#shorts]\n';
const video = n => ({videoId: String(n).padStart(11,'a'),title:'Song '+n+' #shorts',url:'https://www.youtube.com/watch?v='+String(n).padStart(11,'a'),publishedAt:n<3?'2026-12-01T00:00:00Z':older,videoType:'shorts',durationSeconds:60});
async function temp(fn) {const output=await mkdtemp(join(tmpdir(),'backfill-'));try {await fn(output);}finally {await rm(output,{recursive:true,force:true});}}

test('full history ignores publication dates and resumes from the supplied uploads token',async()=>{
  const calls=[];
  const request=async (label,url)=>{
    const params=new URL(url).searchParams;
    calls.push([label,params.get('pageToken')]);
    if(label==='YouTube channels')return {items:[{id:'UC0',contentDetails:{relatedPlaylists:{uploads:'UU0'}}}]};
    if(label==='YouTube playlist')return params.get('pageToken')==='next'
      ? {items:[{contentDetails:{videoId:video(8).videoId,videoPublishedAt:older}}]}
      : {items:Array.from({length:8},(_,i)=>({contentDetails:{videoId:video(i).videoId,videoPublishedAt:video(i).publishedAt}})),nextPageToken:'next'};
    return {items:params.get('id').split(',').map(id=>({id,snippet:{title:'Song #shorts',publishedAt:older},contentDetails:{duration:'PT1M'}}))};
  };
  const first=await getChannelHistoryPage('UC0','test',{request});
  const second=await getChannelHistoryPage('UC0','test',{request,pageToken:first.nextPageToken});
  assert.equal(first.videos.length,8);assert.equal(second.videos.length,1);
  assert.equal(second.nextPageToken,null);assert.equal(calls.length,6);
  assert.deepEqual(calls.filter(x=>x[0]==='YouTube playlist').map(x=>x[1]),[null,'next']);
});

test('manual full history repairs 3 of 9 existing videos without duplicates and bypasses fresh-state selection',()=>temp(async output=>{
  let page=source, cache={}, state={channels:{UC0:{lastSuccessAt:now.toISOString()},UC1:{lastSuccessAt:now.toISOString()}}};
  const wiki={get:async()=>page,put:async(p,s)=>{assert.equal(p,target.wikiPageName);page=s;}};
  const videos=Array.from({length:9},(_,i)=>video(i));
  await updateLiverVideos(target,'test',{wiki,cache,now,output,dryRun:false,writeEnabled:true,fetchVideos:async()=>videos.slice(0,3)});
  const report=await runVideos({env:{...env,BACKFILL_LIVER:'なる'},livers:[target,other],state,cache,wiki,now,output,
    update:(l,k,o)=>updateLiverVideos(l,k,{...o,fetchHistoryPage:async()=>({videos,nextPageToken:null})}),persistState:async()=>{},persistCache:async()=>{}});
  assert.deepEqual(report.selected,['UC0']);assert.equal(report.results.UC0.newVideosCount,6);
  assert.equal(report.results.UC0.fetched,9);assert.equal(report.complete,true);
  assert.equal(report.channels.UC0.lastSuccessAt,now.toISOString());
  for(const v of videos)assert.equal(page.split(v.videoId).length-1,1);
}));

test('first automatic run checkpoints history cursor only on success and resumes even if recently attempted',()=>temp(async output=>{
  const state={channels:{}};const base={env,livers:[target],cache:{},wiki:{},now,output,persistState:async()=>{},persistCache:async()=>{}};
  const first=await runVideos({...base,state,update:async(l,k,o)=>{assert.equal(o.history.pageToken,null);return {success:true,history:{complete:false,nextPageToken:'next'}};}});
  assert.equal(first.complete,false);assert.equal(first.outcome,'backfill_pending');
  assert.equal(first.channels.UC0.lastSuccessAt,undefined);assert.equal(first.channels.UC0.history.pageToken,'next');
  assert.deepEqual(selectDue([target],{channels:first.channels},now),[target]);
  const failed=await runVideos({...base,state:{channels:first.channels},update:async()=>{throw Error('bad');}});
  assert.equal(failed.channels.UC0.history.pageToken,'next');assert.equal(failed.channels.UC0.lastSuccessAt,undefined);
  const later=new Date(+now+600000);
  const done=await runVideos({...base,now:later,state:{channels:failed.channels},update:async(l,k,o)=>{assert.equal(o.history.pageToken,'next');return {success:true,history:{complete:true,nextPageToken:null}};}});
  assert.equal(done.complete,true);assert.equal(done.channels.UC0.history,undefined);
  assert.equal(done.channels.UC0.lastSuccessAt,now.toISOString());
}));

test('manual days uses requested window rather than stale watermark and does not change history or incremental checkpoint',()=>temp(async output=>{
  const original={channels:{UC0:{lastSuccessAt:older,history:{startedAt:older,pageToken:'p'}}}};
  const report=await runVideos({env:{...env,BACKFILL_LIVER:'UC0',BACKFILL_MODE:'days',DAYS_BACK:'90'},livers:[target,other],state:original,cache:{},wiki:{},now,output,persistState:async()=>{},persistCache:async()=>{},update:async(l,k,o)=>{
    assert.equal(o.history,undefined);assert.equal(o.lastSuccessAt,undefined);assert.equal(o.daysBack,90);return {success:true};
  }});
  assert.deepEqual(report.channels.UC0.history,original.channels.UC0.history);
  assert.equal(report.channels.UC0.lastSuccessAt,older);
}));

test('dry run never persists a backfill cursor and explicit restart resets it',()=>temp(async output=>{
  const original={channels:{UC0:{lastSuccessAt:older,history:{startedAt:older,pageToken:'old'}}}};let saves=0;
  const report=await runVideos({env:{...env,DRY_RUN:'true',BACKFILL_LIVER:'なる',BACKFILL_MODE:'restart'},livers:[target],state:original,cache:{},wiki:{},now,output,persistState:async()=>saves++,persistCache:async()=>saves++,update:async(l,k,o)=>{
    assert.equal(o.history.pageToken,null);return {success:true,history:{complete:false,nextPageToken:'new'}};
  }});
  assert.equal(report.dryRun,true);assert.equal(saves,0);assert.equal(original.channels.UC0.history.pageToken,'old');
}));

test('unknown, disabled and ambiguous targets never fall back to updating other channels',()=>{
  assert.equal(resolveBackfillTarget([target,other],'なる'),target);
  assert.equal(resolveBackfillTarget([target,other],'UC0'),target);
  assert.equal(resolveBackfillTarget([target,other],' '),null);
  assert.throws(()=>resolveBackfillTarget([target,other],'missing'),/missing or ambiguous/);
  assert.throws(()=>resolveBackfillTarget([target,{...other,name:'なる'}],'なる'),/ambiguous/);
  assert.throws(()=>resolveBackfillTarget([{...target,enabled:false}],'なる'),/disabled/);
});
