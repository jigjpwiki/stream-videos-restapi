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
const retired=new Set(['夢ト見りんね','山田スバル','畑スイカ','彼方ルカ']);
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
  const headings=[],stack=[];let malformed=false;
  for(let i=0;i<lines.length;i++){
    const line=trimLine(lines[i]);
    if(/^\s*\/\//.test(line))continue;
    const close=line.match(/^\s*(\x7d{2,})\s*$/);
    if(close){
      if(stack.at(-1)===close[1].length)stack.pop();
      else malformed=true;
      continue;
    }
    if(!stack.length){
      const h=line.match(/^(\*{1,3})(.*)$/);
      if(h)headings.push({index:i,level:h[1].length,title:plainHeading(h[2])});
    }
    const open=line.match(/^\s*#[^\s(\x7b]+(?:\([^\n]*\))?(\x7b{2,})\s*$/);
    if(open)stack.push(open[1].length);
  }
  return {headings,malformed:malformed||stack.length>0};
}

const isNotice=t=>/^(お知らせ|おしらせ|告知|最新のお知らせ)$/.test(t);
export function transform(source,box,name,master) {
  const nl=source.includes('\r\n')?'\r\n':'\n';
  const lines=source.match(/[^\n]*\n|[^\n]+$/g)||[];
  const {headings,malformed}=scanHeadings(lines);
  if(malformed)return {status:'hold',reason:'マルチライン構文の境界が不明'};
  const matches=headings.filter(x=>isNotice(x.title));
  if(matches.length>1)return {status:'hold',reason:'お知らせ見出しが複数'};
  const include=includeLine(box,name,master);
  const comment='//お知らせの更新は[[FrontPage/重要なお知らせ/マスター]]を使用してください';
  const block=comment+nl+include+nl;
  const linked='[[お知らせ>'+MASTER+']]';
  if(!matches.length){
    const anchor=headings.find(x=>x.title==='目次')||headings.find(x=>x.title==='紹介');
    if(!anchor)return {status:'hold',reason:'挿入位置（目次・紹介）が不明'};
    if(source.includes(MASTER))return {status:'hold',reason:'既存のマスター参照位置が不明'};
    return {status:'insert',after:lines.slice(0,anchor.index).join('')+ '*'+linked+nl+block+nl+lines.slice(anchor.index).join(''),legacy:''};
  }
  const h=matches[0];
  const next=headings.find(x=>x.index>h.index&&x.level<=h.level);
  let end=next?.index??lines.length;
  // Retain trailing separators and whitespace that belong to the surrounding page.
  while(end>h.index+1&&/^\s*(?:----)?\s*$/.test(trimLine(lines[end-1])))end--;
  const legacy=lines.slice(h.index+1,end).join('');
  const oldHeading=trimLine(lines[h.index]);
  const anchor=oldHeading.match(/\s*\[#[-\w]+\]\s*$/)?.[0].trimEnd()||'';
  const newHeading='*'.repeat(h.level)+linked+anchor+nl;
  if(legacy===block&&lines[h.index]===newHeading)return {status:'unchanged',after:source,legacy:''};
  const visible=legacy.split(/\r?\n/).filter(x=>!x.startsWith('//')).join('\n');
  if(/卒業|引退|退学|活動終了|契約終了/.test(visible))return {status:'hold',reason:'永続掲載の可能性がある告知',legacy};
  // Existing legacy content is included verbatim in the reviewed plan; no blind deletion.
  const after=lines.slice(0,h.index).join('')+newHeading+block+(end===lines.length?'':nl)+lines.slice(end).join('');
  return {status:after===source?'unchanged':'replace',after,legacy};
}

export async function run(env=process.env) {
  const dir='work/liver-notice-migration';await fs.mkdir(dir,{recursive:true});
  const writeJson=(name,value)=>fs.writeFile(dir+'/'+name,JSON.stringify(value,null,2)+'\n');
  const mode=env.MIGRATION_MODE||'plan';
  if(!['plan','apply'].includes(mode))throw Error('Invalid mode');
  const wiki=videoWikiClient({...env,DRY_RUN:mode==='apply'?'false':'true',VIDEO_WIKI_WRITE_ENABLED:mode==='apply'?'true':'false'},fetch,{rateLimit:createWikiRateLimit({intervalMs:1500})});
  const menu=await wiki.get('MenuBar'),master=await wiki.get(MASTER);
  await fs.writeFile(dir+'/MenuBar.wiki',menu);await fs.writeFile(dir+'/master.wiki',master);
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
  const plan={version:1,menuHash:hash(menu),masterHash:hash(master),roster,warnings,entries};
  const planSha=hash(JSON.stringify(plan));
  await writeJson('plan.json',{planSha,...plan});
  console.log(JSON.stringify({mode,planSha,targets:roster.length,scanned:entries.length,replace:entries.filter(x=>x.status==='replace').length,insert:entries.filter(x=>x.status==='insert').length,holds:entries.filter(x=>x.status==='hold').length,warnings, groups:Object.fromEntries(Object.keys(BOXES).map(b=>[b,roster.filter(x=>x.box===b).length])), holdsDetail:entries.filter(x=>x.status==='hold').map(({name,reason})=>({name,reason}))}));
  if(mode==='plan')return;
  if(warnings.length||entries.length!==roster.length||entries.some(x=>x.status==='hold'))throw Error('Incomplete or held plan; no writes');
  if(!env.MIGRATION_PLAN_SHA||env.MIGRATION_PLAN_SHA!==planSha)throw Error('Plan hash mismatch; no writes');
  const results=[];await writeJson('apply-results.json',results);
  // Re-check roster/master before first mutation.
  if(hash(await wiki.get('MenuBar'))!==plan.menuHash||hash(await wiki.get(MASTER))!==plan.masterHash)throw Error('Master or roster changed; no writes');
  for(const entry of entries){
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
