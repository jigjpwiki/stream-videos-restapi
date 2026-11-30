// Temporary, exact-approved-plan recovery. Never replay a successful or ambiguous PUT.
import fs from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {videoWikiClient,guardedEdit} from '../services/wikiwiki.js';
import {createWikiRateLimit} from '../services/wikiHttp.js';
import {MASTER} from './migrate-liver-notices.js';
const approvedSha='142aecc266f3bb486d2b0a29dfcaeb1213ae7216679507d30295fbc960fd8666';
const hash=s=>createHash('sha256').update(s).digest('hex');
const heading=/^(\*{1,3}\[\[お知らせ>FrontPage\/重要なお知らせ\/マスター\]\])(?=\r?$)/gm;
const withAnchor=/^(\*{1,3}\[\[お知らせ>FrontPage\/重要なお知らせ\/マスター\]\]) \[#[a-z0-9]{8}\](?=\r?$)/gm;

// Parse both sources independently. Only balanced responsive-layout pairs may
// have their delimiters shortened; preserve every other byte and every boundary.
function layoutSignature(source){
  const lines=source.split('\n'),stack=[],counts=[];
  for(let i=0;i<lines.length;i++){
    const line=lines[i];
    if(/^\s*\/\//.test(line))continue;
    const close=line.match(/^([ \t]*)(\}{2,})([ \t\r]*)$/);
    if(close){
      const frame=stack.pop();
      if(!frame||frame.count!==close[2].length)return null;
      if(frame.layout)lines[i]=close[1]+'}}'+close[3];
      continue;
    }
    const open=line.match(/^([ \t]*#([^\s({]+)(?:\([^\n]*\))?)(\{{2,})([ \t\r]*)$/);
    if(open){
      const count=open[3].length,layout=/^responsive_layout_(?:container|item)$/.test(open[2]);
      stack.push({count,layout});
      if(layout){counts.push(count);lines[i]=open[1]+'{{'+open[4];}
    }
  }
  if(stack.length)return null;
  return {source:lines.join('\n'),counts};
}

export function matchesAfter(actual,expected){
  if(actual===expected)return true;
  // Permit an automatically assigned anchor only when the exact target heading
  // did not already have one. All pre-existing anchor IDs are retained.
  if([...expected.matchAll(heading)].length===1&&[...actual.matchAll(withAnchor)].length===1)actual=actual.replace(withAnchor,'$1');
  if(actual===expected)return true;
  const a=layoutSignature(actual),e=layoutSignature(expected);
  return !!a&&!!e&&a.source===e.source&&a.counts.length===e.counts.length&&a.counts.every((n,i)=>n<=e.counts[i]);
}
// Only the explicitly inspected, documentation-only example edit is accepted.
export function matchesMaster(actual,expected){
  if(actual===expected)return true;
  const from=" &null{TYPE:GOODSLIMIT BOX:PN PERSON:NAKAMOTOOMACHI FRONT:ON BOXTOP:ON SWITCH:OPEN};",to=" &null{TYPE:GOODSLIMIT BOX:PN PERSON:なかもとおまち FRONT:ON BOXTOP:ON SWITCH:OPEN};";
  const lines=expected.split('\n');
  const indexes=lines.map((line,i)=>line===from&&lines[i-1]==='--識別子の例'&&lines[i+1]==='--識別子の詳細'?i:-1).filter(i=>i>=0);
  if(indexes.length!==1)return false;
  lines[indexes[0]]=to;
  return actual===lines.join('\n');
}

export async function run(env=process.env){
  const dir='work/liver-notice-migration',approved='work/approved-liver-notice-plan';
  await fs.mkdir(dir,{recursive:true});
  const save=async(name,data)=>fs.writeFile(dir+'/'+name,JSON.stringify(data,null,2)+'\n');
  const {planSha,...plan}=JSON.parse(await fs.readFile(approved+'/plan.json','utf8'));
  if(planSha!==approvedSha||hash(JSON.stringify(plan))!==approvedSha||plan.version!==1||plan.entries.length!==73||plan.roster.length!==73||plan.warnings.length||plan.entries.some(x=>!['insert','replace'].includes(x.status)))throw Error('Approved manifest validation failed');
  const pages=[];
  for(const [i,entry] of plan.entries.entries()){
    if(entry.name!==plan.roster[i].name||entry.box!==plan.roster[i].box)throw Error('Roster mismatch');
    const prefix=String(i+1).padStart(3,'0');
    const before=await fs.readFile(approved+'/'+prefix+'-before.wiki','utf8');
    const after=await fs.readFile(approved+'/'+prefix+'-after.wiki','utf8');
    if(hash(before)!==entry.beforeHash||hash(after)!==entry.afterHash)throw Error('Approved source hash mismatch: '+entry.name);
    pages.push({...entry,prefix,before,after});
  }
  const masterAfter=await fs.readFile(approved+'/master-after.wiki','utf8');
  if(hash(masterAfter)!==plan.masterAfterHash)throw Error('Approved master hash mismatch');
  const wiki=videoWikiClient({...env,DRY_RUN:'false',VIDEO_WIKI_WRITE_ENABLED:'true'},fetch,{rateLimit:createWikiRateLimit({intervalMs:1500})});
  const guardMaster=async()=>{
    if(hash(await wiki.get('MenuBar'))!==plan.menuHash)throw Error('Roster changed; review needed');
    if(!matchesMaster(await wiki.get(MASTER),masterAfter))throw Error('Master changed; review needed');
  };
  await guardMaster();
  const results=[{name:MASTER,status:'already-verified'}];
  const pending=[],conflicts=[];
  // Global preflight: do not start any writes while an unapproved page difference exists.
  for(const p of pages){
    const current=await wiki.get(p.name);
    await fs.writeFile(dir+'/'+p.prefix+'-current.wiki',current);
    if(matchesAfter(current,p.after))results.push({name:p.name,status:'already-verified'});
    else if(current===p.before)pending.push(p);
    else conflicts.push(p.name);
  }
  await save('preflight.json',{approvedSha,alreadyVerified:results.length,pending:pending.map(p=>p.name),conflicts});
  await save('apply-results.json',results);
  console.log(JSON.stringify({phase:'preflight',approvedSha,alreadyVerified:results.length,pending:pending.length,conflicts}));
  if(conflicts.length)throw Error('Unapproved changes; no new writes');
  await guardMaster();
  for(const p of pending){
    try{
      // Reuse the shared conflict check, no-automatic-replay behavior and recovery verification.
      // Normalize only the explicitly allowed anchor for comparison; save actual returned source.
      const pageWiki={
        get:async(name,options)=>{
          const actual=await wiki.get(name,options);
          if(options?.operation==='verify_get'){
            await fs.writeFile(dir+'/'+p.prefix+'-verified.wiki',actual);
            if(matchesAfter(actual,p.after))return p.after;
          }
          return actual;
        },
        put:(name,source)=>wiki.put(name,source),
      };
      const res=await guardedEdit({wiki:pageWiki,page:p.name,dryRun:false,writeEnabled:true,save:async(before,after)=>{
        await fs.writeFile(dir+'/'+p.prefix+'-before.wiki',before);
        await fs.writeFile(dir+'/'+p.prefix+'-after.wiki',after);
      },transform:before=>{
        if(matchesAfter(before,p.after))return before;
        if(before!==p.before)throw Error('Concurrent page change');
        return p.after;
      }});
      results.push({name:p.name,status:res.written?'verified':'already-verified'});
      console.log(JSON.stringify({phase:'apply',name:p.name,status:results.at(-1).status}));
      await save('apply-results.json',results);
    }catch(error){
      results.push({name:p.name,status:'failed-or-unverified',reason:error?.code||error?.message||'unknown'});
      await save('apply-results.json',results);
      throw Error('Migration stopped at '+p.name);
    }
  }
  await guardMaster();
  const final=[{name:MASTER,verified:true}];
  for(const p of pages){
    const current=await wiki.get(p.name);
    await fs.writeFile(dir+'/'+p.prefix+'-final.wiki',current);
    final.push({name:p.name,verified:matchesAfter(current,p.after)});
    await save('final-verification.json',final);
  }
  const verified=final.filter(x=>x.verified).length;
  console.log(JSON.stringify({phase:'final',verified,total:74,failed:final.filter(x=>!x.verified).map(x=>x.name)}));
  if(verified!==74)throw Error('Final verification incomplete');
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)run().catch(e=>{console.error(e?.message||'Recovery failed');process.exitCode=1;});
