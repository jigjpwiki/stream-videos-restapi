// One-time migration. Remove this file and the dedicated workflow after verified completion.
import fs from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {videoWikiClient,guardedEdit} from '../services/wikiwiki.js';
import {createWikiRateLimit} from '../services/wikiHttp.js';

export const MASTER='FrontPage/重要なお知らせ/マスター';
const BOXES={PN:'ProForma Nova',PD:'パレデミア学園',TB:'VTuber登龍門',JG:'jig.jp所属'};
const aliases={'銘兎目あう':['METOMEAU'],'なかもとおまち':['NAKAMOTOOMACHI'],'火乃晴るい':['HINOHARUI'],'藤森ちとせ':['FUJIMORICHITOSE'],'天透あわ':['AMATOAWA']};
// Explicit withdrawals in supplied master; do not assume other announced graduations have already occurred.
const retired=new Set(['夢ト見りんね','山田スバル','畑スイカ','彼方ルカ','なる']);
const hash=s=>createHash('sha256').update(s).digest('hex');
const trimLine=s=>s.replace(/\r?\n$/,'');
const escapeRegex=s=>s.replace(/[.*+?^$\x7b\x7d()|[\]\\]/g,'\\$&');
const plainHeading=s=>s.replace(/\s*\[#[-\w]+\]\s*$/,'').replace(/''/g,'').replace(/\[\[([^\]>]+)(?:>[^\]]+)?\]\]/g,'$1').trim();

export function rosterFromMenu(source) {
  const groups=Object.fromEntries(Object.keys(BOXES).map(b=>[b,new Set()]));
  let database=false,box=null,groupLevel=0;const warnings=[];
  for(const line of source.split(/\r?\n/)) {
    if(/^\s*\/\//.test(line))continue;
    const h=line.match(/^(\*{1,3})(.*)$/);
    if(h){
      const title=plainHeading(h[2]);
      if(title==='ライバーデータベース'||(!database&&title==='データベース')){database=true;box=null;continue;}
      if(database&&h[1].length===1){database=false;box=null;continue;}
      if(database){
        const pair=Object.entries(BOXES).find(([,v])=>title===v);
        if(pair){box=pair[0];groupLevel=h[1].length;continue;}
        if(box&&h[1].length<=groupLevel)box=null;
        if(/^(外部リンク|編集者向け)$/.test(title)){database=false;box=null;}
      }
    }
    if(!database||!box)continue;
    if(/^\s*#include(?:x)?\(/i.test(line))warnings.push('未展開の引用: '+box);
    for(const m of line.matchAll(/(?:&ref|#ref)\(([^,\n()]+)\/face\.png(?:[,)]|$)/gi)){
      const name=m[1].trim();
      if(!name||name.includes('/')||/https?:|^\./.test(name)||retired.has(name))continue;
      groups[box].add(name);
    }
  }
  for(const [box,names] of Object.entries(groups))if(!names.size)warnings.push('メニューから所属者を取得できない: '+box);
  const roster=Object.entries(groups).flatMap(([box,names])=>[...names].map(name=>({box,name})));
  if(new Set(roster.map(x=>x.name)).size!==roster.length)warnings.push('所属重複');
  return {roster,warnings};
}

export function includeLine(box,name,master='') {
  if(!Object.hasOwn(BOXES,box)||!name||/[\s,";{}]/u.test(name))throw Error('Unsafe person identifier');
  const names=[name,...(aliases[name]||[])];
  // Detect exact known legacy aliases in the live source only; canonical name is always accepted.
  const tokens=names.filter((n,i)=>i===0||master.includes('PERSON:'+n+' ')||master.includes('PERSON:'+n+'}'));
  const person=tokens.map(escapeRegex).join('|');
  return '#includex('+MASTER+',"section=(filter=^(?=.*BOX:'+box+'(?=[ }]|$))(?=.*PERSON:(?:'+person+')(?=[ }]|$))(?=.*SWITCH:OPEN(?=[ }]|$)))",except=^\\*,titlestr=off,firsthead=off)';
}

function scanHeadings(lines) {
  const headings=[],stack=[],ends=new Map();let malformed=false,mainScope=null;
  for(let i=0;i<lines.length;i++){
    const line=trimLine(lines[i]);
    if(/^\s*\/\//.test(line))continue;
    const close=line.match(/^\s*(\x7d{2,})\s*$/);
    if(close){
      if(stack.at(-1)?.count===close[1].length){const f=stack.pop();ends.set(f.index,i);}
      else malformed=true;
      continue;
    }
    const context=stack.map(x=>x.index).join('/');
    if(!stack.length||context===mainScope){
      const h=line.match(/^(\*{1,3})(.*)$/);
      if(h)headings.push({index:i,level:h[1].length,title:plainHeading(h[2]),context});
      const comment=line.match(/^\/\/(\*{1,3})(.*)$/);
      if(comment)headings.push({index:i,level:comment[1].length,title:plainHeading(comment[2]),context,commented:true});
    }
    const open=line.match(/^\s*#([^\s(\x7b]+)(?:\([^\n]*\))?(\x7b{2,})\s*$/);
    if(open){
      if(mainScope===null&&open[1]==='responsive_layout_item'&&stack.length===1&&stack[0].plugin==='responsive_layout_container'){
        mainScope=stack[0].index+'/'+i;
      }
      stack.push({count:open[2].length,index:i,plugin:open[1]});
    }
  }
  const context=mainScope??'';
  return {headings:headings.filter(h=>h.context===context),end:mainScope===null?lines.length:ends.get(Number(mainScope.split('/').at(-1))),malformed:malformed||stack.length>0};
}
const isNotice=t=>/^(お知らせ|おしらせ|告知|最新のお知らせ|近況お知らせ欄|宣伝欄)$/.test(t);
const samples=new Set(['小澄くろまる','猫吸はぴ','橙葉ぽん']);
function coveredTweet(legacy,box,name,master){
  const tweets=[...legacy.matchAll(/^#twitter_tweet\((?:https?:\/\/[^)\n]*\/status\/)?(\d+)\)/gm)].map(x=>x[1]);
  if(!tweets.length)return false;
  const aliasesFor=[name,...(aliases[name]||[])];
  const sections=master.split(/^\*/m).filter(x=>{
    const h=x.split('\n')[0];return h.includes('BOX:'+box+' ')&&h.includes('SWITCH:OPEN')&&aliasesFor.some(n=>h.includes('PERSON:'+n+' ')||h.includes('PERSON:'+n+'}'));
  });
  // Require the old notice to consist solely of complete fold blocks with one known tweet each.
  const blocks=legacy.trim().split(/\r?\n\s*\r?\n/).filter(Boolean);
  return blocks.length===tweets.length&&blocks.every(b=>/^#fold\([^\n]+\)\{\{\r?\n[^\n]+\r?\n#twitter_tweet\([^\n]+\)\r?\n\}\}$/.test(b.trim()))&&tweets.every(id=>sections.some(x=>x.includes(id)));
}

// Explicitly reviewed legacy notices from the latest production read-only artifact.
// Do not guess sale end dates or widen visibility beyond the original individual page.
const SPECIAL_NOTICES={
  '花晴りら':[
    {type:'NEWS',title:'第3回パレデミア学園投票イベント総合1位獲得！',anchor:'m4f01a01',body:"&color(brown){&#9724;&#65038;};[[&size(24){&color(#990099){''第3回パレデミア学園投票イベント総合1位獲得！''};};>https://store.parerdemia.jp/event/019fe924-621a-748c-ad19-ebd453df1ce9/ranking]]"},
    {type:'GOODSLIMIT',title:'KVアクリルブロック販売中！ 11/30まで',anchor:'m4f01a02',body:"&color(brown){&#9724;&#65038;};''[[&color(#990099){&size(16){KVアクリルブロック販売中！};};>https://share.google/MDP47pPcLFs7dn7Nc]] 11/30まで''"},
    {type:'GOODSNORMAL',title:'パレデミア学園公式ストア',anchor:'m4f01a03',body:"&color(brown){&#9724;&#65038;};''[[パレデミア学園公式ストア>https://store.parerdemia.jp/products?chars=1a9e6698-0210-4957-be25-3d5dc9ceaf46]]''"},
  ],
  '天堂ライラ':[
    {type:'OTHER',title:'2期生KVグッズ販売中',anchor:'m4f01a04',body:"CENTER:[[&size(20){&color(#ff3300){''2期生KVグッズ販売中''};};:https://store.parerdemia.jp/products?facet=019feaf9-91c7-749d-b75e-0225b2bd7d1a]]"},
    {type:'OTHER',title:'入学グッズ販売中',anchor:'m4f01a05',body:"CENTER:[[&size(20){&color(#ff3300){''入学グッズ販売中''};};:https://store.parerdemia.jp/products?facet=019f01bb-41dd-73ac-8f89-062125347249]]"},
  ],
};
const GRADUATIONS={
  '火乃晴るい':{id:'2125529947464765938',alias:'HINOHARUI',others:[]},
  'なかもとおまち':{id:'2122253349156442163',alias:'NAKAMOTOOMACHI',others:['2120843771000848716','2115433582718304302']},
};
function individualSection(name,item,nl){
  return [
    '*パレデミア学園 個人お知らせ &null{TYPE:'+item.type+' BOX:PD PERSON:'+name+' FRONT:OFF BOXTOP:OFF SWITCH:OPEN}; [#'+item.anchor+']',
    '#fold('+item.title+',open){{',item.body,'}}',
  ].join(nl);
}
export function prepareMaster(master){
  const nl=master.includes('\r\n')?'\r\n':'\n';
  let sections=master.split(/(?=^\*[^*\r\n])/m);
  for(const [name,g] of Object.entries(GRADUATIONS)){
    const matches=sections.map((section,i)=>({section,i})).filter(({section})=>{
      const h=section.split(/\r?\n/)[0];return h.includes('TYPE:NEWS')&&h.includes('BOX:PN')&&section.includes(g.id)&&/^#twitter_tweet\(/m.test(section);
    });
    if(matches.length!==0&&matches.length!==2)throw Error('Unexpected graduation sections: '+name);
    if(matches.length===2&&(!matches.some(x=>x.section.split(/\r?\n/)[0].includes('SWITCH:OPEN'))||!matches.some(x=>x.section.split(/\r?\n/)[0].includes('SWITCH:CLOSE'))))throw Error('Unexpected graduation switches: '+name);
    for(const {section,i} of matches){
      const first=section.split(/\r?\n/)[0];
      const updated=first.replace(new RegExp(' PERSON:(?:'+escapeRegex(name)+'|'+g.alias+')(?=[ }]|$)','g'),'');
      sections[i]=updated+section.slice(first.length);
    }
  }
  let next=sections.join('');
  for(const [name,items] of Object.entries(SPECIAL_NOTICES)){
    for(const item of items){
      const expected=individualSection(name,item,nl);
      const found=next.split(/(?=^\*[^*\r\n])/m).filter(x=>x.split(/\r?\n/)[0].includes('[#'+item.anchor+']'));
      if(found.length){if(found.length!==1||found[0].trim()!==expected.trim())throw Error('Existing migration section changed: '+name);continue;}
      // If another editor has independently migrated this same body, do not duplicate it.
      if(next.split(/(?=^\*[^*\r\n])/m).some(x=>x.split(/\r?\n/)[0].includes('PERSON:'+name+' ')&&x.includes(item.body)))throw Error('Notice already exists under another anchor: '+name);
      next+=(next.endsWith(nl)?nl:nl+nl)+expected+nl;
    }
  }
  return next;
}
function specialReplacement(visible,box,name,master,nl){
  const g=GRADUATIONS[name];
  if(g){
    const rawBlocks=visible.trim().split(/(?=^#fold\()/m).filter(Boolean).map(x=>x.trim());
    // Only the reviewed complete folds may be removed. Other material must be retained for review.
    const ids=rawBlocks.map(x=>x.match(/^#fold\([^\n]+\)\{\{\n[^\n]+\n#twitter_tweet\((?:https?:\/\/[^)\n]*\/status\/)?(\d+)\)\n\}\}$/)?.[1]);
    if(ids.length!==1+g.others.length||!ids.includes(g.id)||g.others.some(id=>!ids.includes(id)))return null;
    const permanent=rawBlocks[ids.indexOf(g.id)];
    if(!/卒業/.test(permanent))return null;
    for(const id of g.others){
      const match=master.split(/(?=^\*[^*\r\n])/m).some(x=>{const h=x.split(/\r?\n/)[0];return h.includes('BOX:'+box+' ')&&h.includes('SWITCH:OPEN')&&(h.includes('PERSON:'+g.alias+' ')||h.includes('PERSON:'+name+' '))&&x.includes(id);});
      if(!match)return null;
    }
    return permanent.replace(/\n/g,nl)+nl;
  }
  const items=SPECIAL_NOTICES[name];
  if(!items)return null;
  const content=visible.split('\n').filter(x=>x&&!/^\*{2,3}グッズ情報(?:[（(](?:期間限定|常設)[）)])?(?:\s*\[#[-\w]+\])?$/.test(x));
  if(content.length!==items.length||items.some(item=>!content.includes(item.body)||!master.includes(individualSection(name,item,master.includes('\r\n')?'\r\n':'\n'))))return null;
  return '';
}

export function transform(source,box,name,master) {
  const nl=source.includes('\r\n')?'\r\n':'\n';
  const lines=source.match(/[^\n]*\n|[^\n]+$/g)||[];
  const {headings,malformed,end:scopeEnd}=scanHeadings(lines);
  if(malformed||scopeEnd===undefined)return {status:'hold',reason:'マルチライン構文の境界が不明'};
  const matches=headings.filter(x=>isNotice(x.title));
  if(matches.length>1)return {status:'hold',reason:'お知らせ見出しが複数'};
  const include=includeLine(box,name,master);
  const comment='//お知らせの更新は[[FrontPage/重要なお知らせ/マスター]]を使用してください';
  const block=comment+nl+include+nl;
  const linked='[[お知らせ>'+MASTER+']]';
  if(!matches.length){
    // A level-two 全身画像 heading must not become a child of the new notice.
    const image=headings.find(x=>x.title==='全身画像');
    const anchor=headings.find(x=>x.title==='目次'&&x.level===1)||headings.find(x=>/^(紹介|人物紹介)$/.test(x.title)&&x.level===1)||(image&&headings.find(x=>x.index>image.index&&x.level===1));
    if(!anchor)return {status:'hold',reason:'挿入位置が不明'};
    if(source.includes(MASTER))return {status:'hold',reason:'既存のマスター参照位置が不明'};
    // Restore an explicitly commented notice heading at its original position, preserving its anchor and any historical comment.
    const commented=lines.map((line,index)=>({index,m:trimLine(line).match(/^\/\/(\*お知らせ)(\s*\[#[-\w]+\]\s*)?$/)})).filter(x=>x.m&&x.index<anchor.index);
    if(commented.length===1&&name==='秋桜しゅお'){
      const c=commented[0];const heading='*'+linked+(c.m[2]?.trimEnd()||'')+nl;
      return {status:'insert',after:lines.slice(0,c.index).join('')+heading+block+nl+lines.slice(c.index+1).join(''),legacy:lines[c.index]};
    }
    return {status:'insert',after:lines.slice(0,anchor.index).join('')+'*'+linked+nl+block+nl+lines.slice(anchor.index).join(''),legacy:''};
  }
  const h=matches[0];
  const next=headings.find(x=>x.index>h.index&&x.level<=h.level);
  let end=next?.index??scopeEnd;
  while(end>h.index+1&&/^\s*(?:----)?\s*$/.test(trimLine(lines[end-1])))end--;
  const legacy=lines.slice(h.index+1,end).join('');
  const oldHeading=trimLine(lines[h.index]);
  const anchor=oldHeading.match(/\s*\[#[-\w]+\]\s*$/)?.[0].trimEnd()||'';
  const newHeading='*'.repeat(h.level)+linked+anchor+nl;
  if(legacy===block&&lines[h.index]===newHeading)return {status:'unchanged',after:source,legacy:''};
  const visible=legacy.split(/\r?\n/).filter(x=>!x.startsWith('//')&&!/^\s*$/.test(x)).join('\n');
  // Explicit permanent notices stay on the individual page, ahead of the shared include.
  const isSpecial=Object.hasOwn(GRADUATIONS,name)||Object.hasOwn(SPECIAL_NOTICES,name);
  if(isSpecial){
    const normalizedBlock=block.replace(/\r\n/g,'\n').trim();
    // Idempotence after the complete migration, including permanent notices.
    const beforeVisible=legacy.replace(/\r\n/g,'\n').trim();
    if(beforeVisible.includes(normalizedBlock)){
      const local=beforeVisible.replace(normalizedBlock,'').trim();
      if(!local&&!GRADUATIONS[name]||GRADUATIONS[name]&&local.includes(GRADUATIONS[name].id)&&local.includes('卒業')&&!local.includes('#includex('))return {status:'unchanged',after:source,legacy:''};
    }
    const permanent=specialReplacement(visible,box,name,master,nl);
    if(permanent===null)return {status:'hold',reason:'個別確認済み告知の内容が変更されたため再確認',legacy};
    const after=lines.slice(0,h.index).join('')+newHeading+permanent+block+(end===lines.length?'':nl)+lines.slice(end).join('');
    return {status:after===source?'unchanged':'replace',after,legacy};
  }
  const graduation=/卒業|引退|退学|活動終了|契約終了/.test(visible);
  if(graduation)return {status:'hold',reason:'永続掲載告知とマスター重複の整理が必要',legacy};
  const emptyOrTemplate=visible.split('\n').every(x=>!x||/^\*{2,3}グッズ情報(?:[（(]期間限定[）)])?(?:\s*\[#[-\w]+\])?$/.test(x)||x==="CENTER:&size(16){''現在グッズ情報はありません''};"||x==="常設グッズ及び過去のグッズについては''[[グッズ関連>#goods]]''ページをご覧ください。");
  const already=visible.split('\n').every(x=>!x||x.startsWith('#includex('+MASTER+','));
  const sample=h.title==='宣伝欄'&&samples.has(name)&&visible.includes('shop.nijisanji.jp/')&&visible.includes('**最新情報')&&!visible.includes(name);
  if(!emptyOrTemplate&&!already&&!sample&&!coveredTweet(visible,box,name,master))return {status:'hold',reason:'マスターに未収録の告知を確認・移行する必要あり',legacy};
  const after=lines.slice(0,h.index).join('')+newHeading+block+(end===lines.length?'':nl)+lines.slice(end).join('');
  return {status:after===source?'unchanged':'replace',after,legacy};
}

export async function run(env=process.env) {
  const dir='work/liver-notice-migration';await fs.mkdir(dir,{recursive:true});
  const writeJson=(name,value)=>fs.writeFile(dir+'/'+name,JSON.stringify(value,null,2)+'\n');
  const mode=env.MIGRATION_MODE||'plan';
  if(!['plan','apply'].includes(mode))throw Error('Invalid mode');
  const wiki=videoWikiClient({...env,DRY_RUN:mode==='apply'?'false':'true',VIDEO_WIKI_WRITE_ENABLED:mode==='apply'?'true':'false'},fetch,{rateLimit:createWikiRateLimit({intervalMs:1500})});
  const menu=await wiki.get('MenuBar'),masterBefore=await wiki.get(MASTER);
  const master=prepareMaster(masterBefore);
  await fs.writeFile(dir+'/MenuBar.wiki',menu);await fs.writeFile(dir+'/master.wiki',masterBefore);await fs.writeFile(dir+'/master-after.wiki',master);
  const {roster,warnings}=rosterFromMenu(menu);
  if(!master.includes('SWITCH:OPEN')||!master.includes('PERSON:'))warnings.push('マスター形式を確認できない');
  const entries=[];
  for(const item of roster){
    try{
      const before=await wiki.get(item.name);
      const result=transform(before,item.box,item.name,master);
      const entry={...item,beforeHash:hash(before),status:result.status,reason:result.reason,legacy:result.legacy||'',afterHash:result.after?hash(result.after):null};
      entries.push(entry);
      const index=String(entries.length).padStart(3,'0');
      await fs.writeFile(dir+'/'+index+'-before.wiki',before);
      if(result.after)await fs.writeFile(dir+'/'+index+'-after.wiki',result.after);
    }catch(error){
      entries.push({...item,status:'hold',reason:error?.code||'取得または変換失敗'});
      if(error?.status===429){warnings.push('Wiki API 429: 残件未処理');break;}
    }
  }
  const plan={version:1,menuHash:hash(menu),masterHash:hash(masterBefore),masterAfterHash:hash(master),roster,warnings,entries};
  const planSha=hash(JSON.stringify(plan));
  await writeJson('plan.json',{planSha,...plan});
  console.log(JSON.stringify({mode,planSha,targets:roster.length,scanned:entries.length,replace:entries.filter(x=>x.status==='replace').length,insert:entries.filter(x=>x.status==='insert').length,holds:entries.filter(x=>x.status==='hold').length,warnings, masterChanged:master!==masterBefore, groups:Object.fromEntries(Object.keys(BOXES).map(b=>[b,roster.filter(x=>x.box===b).length])), holdsDetail:entries.filter(x=>x.status==='hold').map(({name,reason})=>({name,reason}))}));
  if(mode==='plan')return;
  if(warnings.length||entries.length!==roster.length||entries.some(x=>x.status==='hold'))throw Error('Incomplete or held plan; no writes');
  if(!env.MIGRATION_PLAN_SHA||env.MIGRATION_PLAN_SHA!==planSha)throw Error('Plan hash mismatch; no writes');
  const results=[];await writeJson('apply-results.json',results);
  // Re-check roster/master before first mutation.
  if(hash(await wiki.get('MenuBar'))!==plan.menuHash||hash(await wiki.get(MASTER))!==plan.masterHash)throw Error('Master or roster changed; no writes');
  if(master!==masterBefore){
    const result=await guardedEdit({wiki,page:MASTER,dryRun:false,writeEnabled:true,save:async()=>{},transform:before=>{
      if(hash(before)!==plan.masterHash)throw Error('Master changed');
      const after=prepareMaster(before);
      if(hash(after)!==plan.masterAfterHash)throw Error('Master plan changed');
      return after;
    }});
    results.push({name:MASTER,status:result.written?'verified':'unchanged'});await writeJson('apply-results.json',results);
  }
  for(const entry of entries){
    if(entry.status==='hold'){results.push({name:entry.name,status:'hold',reason:entry.reason});await writeJson('apply-results.json',results);continue;}
    if(entry.status==='unchanged'){results.push({name:entry.name,status:'unchanged'});await writeJson('apply-results.json',results);continue;}
    try{
      const result=await guardedEdit({wiki,page:entry.name,dryRun:false,writeEnabled:true,save:async()=>{},transform:before=>{
        if(hash(before)!==entry.beforeHash)throw Error('Concurrent edit');
        const next=transform(before,entry.box,entry.name,master);
        if(!next.after||hash(next.after)!==entry.afterHash)throw Error('Plan changed');
        return next.after;
      }});
      results.push({name:entry.name,status:result.written?'verified':'unchanged'});
    }catch(error){
      results.push({name:entry.name,status:'failed-or-unverified',reason:error?.code||'競合・更新失敗・検証失敗'});
      await writeJson('apply-results.json',results);throw Error('Migration stopped; inspect artifact before retry');
    }
    await writeJson('apply-results.json',results);
  }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)run().catch(e=>{console.error(e?.message||'Migration failed');process.exitCode=1;});
