import test from 'node:test';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {isDeepStrictEqual} from 'node:util';
import {mkdtemp,readFile,readdir,rm,writeFile,unlink,symlink,truncate,lstat,mkdir,chmod,open,link,rename,utimes,type FileHandle} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {persistRawObservationBatch,RAW_OBSERVATION_MAX_BYTES,RAW_OBSERVATION_MAX_STORED_BYTES} from '../src/raw-observation-spool.mts';
import {replayRawObservationBatch} from '../src/raw-observation-replay.mts';
import {isEditorialObservationAllowed} from '../src/trend-policy.mts';

const day='2026-12-04';
const row=(country:string)=>({country,term:'أخبار الأسواق المحلية',source:'google',observedAt:day+'T09:00:00Z',sourceUrl:'https://example.com/news',mediaUrl:'https://example.com/image.jpg'});
const batch=(country:string,rows:unknown[])=>JSON.stringify({country,day,rows});
async function withDirectory(fn:(directory:string)=>Promise<void>){
 const directory=await mkdtemp(join(tmpdir(),'atn-raw-'));
 try{await fn(directory);}finally{await rm(directory,{recursive:true,force:true});}
}

test('external spool writes only admitted raw observations in six countries and preserves source links',()=>withDirectory(async directory=>{
 for(const country of ['sa','eg','sd','so','dj','km']){
  const clean=row(country);
  const result=await persistRawObservationBatch(directory,batch(country,[
   clean,{...clean,description:'OnlyFans'},{...clean,extra:{poster:'https://pornhub.com/image'}},
   {...clean,observedAt:'2026-12-03T09:00:00Z'},{...clean,country:'zz'}
  ]));
  assert.equal(result.status,'stored',country);
  assert.equal(result.accepted,1);assert.equal(result.rejected,4);
  assert.ok(result.file);assert.match(result.digest!,/^[0-9a-f]{64}$/);
  const raw=await readFile(result.file!,'utf8');
  assert.deepEqual(JSON.parse(raw),{country,day,rows:[clean]});
  assert.equal(raw.includes('OnlyFans'),false);assert.equal(raw.includes('pornhub'),false);
 }
 assert.equal((await readdir(directory)).length,6);
}));

test('raw spool creates no file for empty or entirely rejected batches',()=>withDirectory(async directory=>{
 for(const rows of [[],[{...row('sd'),term:'OnlyFans'}]]){
  const r=await persistRawObservationBatch(directory,batch('sd',rows));
  assert.equal(r.status,'empty');assert.equal(r.file,null);assert.equal(r.accepted,0);
  assert.equal(r.storedRows,0);assert.equal(r.duplicates,0);
 }
 assert.deepEqual(await readdir(directory),[]);
}));

test('reordered concurrent retries deduplicate without replacing earlier raw observations',()=>withDirectory(async directory=>{
 const first=row('so'),second={...first,source:'youtube',observedAt:day+'T10:00:00Z'};
 const results=await Promise.all([
  persistRawObservationBatch(directory,batch('so',[first,second])),
  persistRawObservationBatch(directory,batch('so',[second,first,first]))
 ]);
 assert.deepEqual(results.map(r=>r.status).sort(),['stored','unchanged']);
 assert.equal(results[0].digest,results[1].digest);
 assert.deepEqual(results.map(r=>[r.accepted,r.storedRows,r.duplicates]),[[2,2,0],[3,2,1]]);
 assert.equal((await readdir(directory)).length,1);
 assert.equal(JSON.parse(await readFile(results[0].file!,'utf8')).rows.length,2);
 const next=await persistRawObservationBatch(directory,batch('so',[{...first,term:'الطقس اليوم'}]));
 assert.equal(next.status,'stored');
 assert.equal((await readdir(directory)).length,2);
}));

test('invalid input and conflicting files fail closed without replacing the stored file',()=>withDirectory(async directory=>{
 await assert.rejects(persistRawObservationBatch(directory,batch('zz',[])),/invalid_country_or_day/);
 await assert.rejects(persistRawObservationBatch(directory,batch('sa',Array(201).fill(row('sa')))),/invalid_batch|payload_too_large/);
 await assert.rejects(persistRawObservationBatch(directory,' '.repeat(100001)),/payload_too_large/);
 assert.deepEqual(await readdir(directory),[]);
 const r=await persistRawObservationBatch(directory,batch('sa',[row('sa')]));
 await writeFile(r.file!,'corrupt');
 await assert.rejects(persistRawObservationBatch(directory,batch('sa',[row('sa')])),/raw_spool_digest_conflict/);
 assert.equal(await readFile(r.file!,'utf8'),'corrupt');
 assert.equal((await readdir(directory)).length,1);
}));

test('retry refuses a symlink even when its destination contains exactly the expected batch',()=>withDirectory(async directory=>{
 const input=batch('dj',[row('dj')]);
 const r=await persistRawObservationBatch(directory,input);
 const target=join(directory,'existing-target.json');
 const original=await readFile(r.file!);
 await writeFile(target,original);
 await unlink(r.file!);
 await symlink(target,r.file!);
 await assert.rejects(persistRawObservationBatch(directory,input),/raw_spool_digest_conflict/);
 assert.equal((await lstat(r.file!)).isSymbolicLink(),true);
 assert.deepEqual(await readFile(target),original);
 assert.deepEqual((await readdir(directory)).sort(),[r.file!.split('/').pop()!,'existing-target.json'].sort());
}));

test('retry rejects oversized existing files without replacing them or leaving temporary files',()=>withDirectory(async directory=>{
 const input=batch('km',[row('km')]);
 const r=await persistRawObservationBatch(directory,input);
 // Sparse file: exercise the size check without allocating a large fixture.
 await truncate(r.file!,2*1024*1024);
 await assert.rejects(persistRawObservationBatch(directory,input),/raw_spool_digest_conflict/);
 assert.equal((await lstat(r.file!)).size,2*1024*1024);
 assert.equal((await readdir(directory)).length,1);
}));

test('direct raw ingest refuses nonprivate and symbolic spool directories before writing',()=>withDirectory(async root=>{
 const target=join(root,'private');
 const publicDir=join(root,'shared');
 const alias=join(root,'alias');
 await mkdir(target,{mode:0o700});
 await mkdir(publicDir,{mode:0o700});
 await chmod(publicDir,0o755);
 await symlink(target,alias,'dir');
 const input=batch('sd',[row('sd')]);
 for(const directory of ['.',publicDir,alias,alias+'/',join(root,'missing')]){
  await assert.rejects(persistRawObservationBatch(directory,input),/invalid_directory/);
 }
 assert.deepEqual(await readdir(target),[]);
 assert.deepEqual(await readdir(publicDir),[]);
 const stored=await persistRawObservationBatch(target+'/',input);
 assert.equal(stored.status,'stored');
 assert.equal((await readdir(target)).length,1);
}));

test('retry refuses a nonprivate existing batch even if its digest and bytes match',()=>withDirectory(async directory=>{
 const input=batch('sd',[row('sd')]);
 const r=await persistRawObservationBatch(directory,input);
 const before=await readFile(r.file!);
 await chmod(r.file!,0o644);
 await assert.rejects(persistRawObservationBatch(directory,input),/raw_spool_digest_conflict/);
 assert.deepEqual(await readFile(r.file!),before);
 assert.equal((await lstat(r.file!)).mode&0o777,0o644);
 assert.equal((await readdir(directory)).length,1);
 await chmod(r.file!,0o600);
 assert.equal((await persistRawObservationBatch(directory,input)).status,'unchanged');
}));


test('raw spool excludes unchecked flattened lazy-image destinations before writing',()=>withDirectory(async directory=>{
 for(const country of ['sa','eg','sd','so','dj','km']){
  const safe={...row(country),extra:{'data-original':'https://example.com/photo.jpg'}};
  const invalid=['data-original','data-bg','data-background','data-background-image','data-lazy-background'].map(key=>({...row(country),extra:{[key]:'/relative.jpg'}}));
  const result=await persistRawObservationBatch(directory,batch(country,[safe,...invalid]));
  assert.equal(result.accepted,1);assert.equal(result.rejected,invalid.length);
  assert.deepEqual(JSON.parse(await readFile(result.file!,'utf8')),{country,day,rows:[safe]});
 }
 assert.equal((await readdir(directory)).length,6);
}));

// Inject a directory fsync failure: a collector must not acknowledge a batch
// merely because the file link exists. Retrying must preserve the same bytes.
test('raw spool acknowledges only after directory sync and safely retries a failed sync',t=>withDirectory(async directory=>{
 const probe=await open(directory,'r');
 const prototype=Object.getPrototypeOf(probe);
 const originalSync=prototype.sync;
 await probe.close();
 const calls:string[]=[];
 let failDirectory=true;
 t.mock.method(prototype,'sync',async function(this:FileHandle){
  const kind=(await this.stat()).isDirectory()?'directory':'file';
  calls.push(kind);
  if(kind==='directory'&&failDirectory){failDirectory=false;throw new Error('injected_directory_sync_failure');}
  return originalSync.call(this);
 });
 const input=batch('km',[row('km')]);
 await assert.rejects(persistRawObservationBatch(directory,input),/injected_directory_sync_failure/);
 const names=await readdir(directory);
 assert.equal(names.length,1);assert.match(names[0],/^km-2026-12-04-[a-f0-9]{64}\.json$/);
 const before=await readFile(join(directory,names[0]));
 const retry=await persistRawObservationBatch(directory,input);
 assert.equal(retry.status,'unchanged');
 assert.deepEqual(await readFile(retry.file!),before);
 assert.deepEqual(await readdir(directory),names);
 assert.deepEqual(calls,['file','directory','file','directory']);
}));

test('Media RSS player destinations are screened before raw storage across six countries',()=>withDirectory(async directory=>{
 const safe='https://news.example.com/player';
 for(const country of ['sa','eg','sd','so','dj','km']){
  const clean=row(country);
  const keys=['media:player','media_player','media.player','mediaPlayer','@_media:player','media%3aplayer'];
  const good=keys.map(key=>({...clean,extra:{[key]:{url:safe,width:640}}}));
  const bad=keys.flatMap(key=>['/relative-player','news.example.com/player',{width:640},[safe,'/relative-player'],{url:safe,$:{url:'/relative-player'}}].map(value=>({...clean,extra:{[key]:value}})));
  const ordinary={...clean,extra:{player:'Football player'}};
  const result=await persistRawObservationBatch(directory,batch(country,[...good,...bad,ordinary]));
  assert.equal(result.accepted,good.length+1,country);
  assert.equal(result.rejected,bad.length,country);
  const raw=JSON.parse(await readFile(result.file!,'utf8'));
  assert.equal(raw.rows.length,good.length+1);
  assert.equal(JSON.stringify(raw).includes('relative-player'),false);
  assert.deepEqual(raw.rows.find((item:typeof ordinary)=>item.extra.player),ordinary);
 }
}));

test('betting-brand exclusion protects raw persistence and historical replay without losing ordinary sports sources',()=>withDirectory(async directory=>{
 for(const country of ['sa','eg','sd','so','dj','km']){
  const clean={...row(country),term:'نتائج المباريات 365',sourceUrl:'https://example.com/sports',mediaUrl:'https://example.com/sports.jpg'};
  const blocked=[
   {...clean,term:'Bet365'},
   {...clean,description:'بيت 365'},
   {...clean,description:'B e t 3 6 5'},
   {...clean,sourceUrl:'https://bet365.com/sports'},
   {...clean,mediaUrl:'https://example.com/bet%33%36%35.jpg'},
   {...clean,extra:{'media:thumbnail':{url:'https://bet365.com/image.jpg'}}}
  ];
  const input=batch(country,[clean,...blocked]);
  const stored=await persistRawObservationBatch(directory,input);
  assert.equal(stored.status,'stored',country);
  assert.equal(stored.accepted,1,country);
  assert.equal(stored.rejected,blocked.length,country);
  assert.deepEqual(JSON.parse(await readFile(stored.file!,'utf8')),{country,day,rows:[clean]});
  const rejectedOnly=await persistRawObservationBatch(directory,batch(country,blocked));
  assert.equal(rejectedOnly.status,'empty',country);
  assert.equal(rejectedOnly.file,null);
  // Simulate a legacy batch admitted before the new policy. Replay must
  // filter it anew, without rewriting or deleting the historical original.
  const digest=createHash('sha256').update(input).digest('hex');
  const name=country+'-'+day+'-'+digest+'.json';
  const historical=join(directory,name);
  await writeFile(historical,input,{mode:0o600});
  const replay=await replayRawObservationBatch(directory,name);
  const admittedReplay=await replayRawObservationBatch(directory,stored.file!.split('/').pop()!);
  assert.equal(replay.accepted,1,country);
  assert.equal(replay.rejected,blocked.length,country);
  assert.deepEqual(replay.snapshot,admittedReplay.snapshot,country);
  assert.equal(replay.snapshot.terms[0].term,clean.term);
  assert.equal(await readFile(historical,'utf8'),input);
 }
 assert.equal((await readdir(directory)).length,12);
}));

test('Media RSS thumbnails require a destination before raw storage and historical replay',()=>withDirectory(async directory=>{
 const safe='https://news.example.com/photo.jpg';
 for(const country of ['sa','eg','sd','so','dj','km']){
  const clean=row(country);
  const keys=['media:thumbnail','media_thumbnail','media.thumbnail','mediaThumbnail','@_media:thumbnail','media%3athumbnail'];
  const good=keys.map(key=>({...clean,extra:{[key]:{url:safe,width:640,height:360}}}));
  const bad=keys.flatMap(key=>[{width:640,height:360},[safe,{width:640}],{$:{width:640}}, {url:safe,$:{url:'/relative.jpg'}}].map(value=>({...clean,extra:{[key]:value}})));
  const input=batch(country,[...good,...bad]);
  const result=await persistRawObservationBatch(directory,input);
  assert.equal(result.accepted,good.length,country);
  assert.equal(result.rejected,bad.length,country);
  const stored=JSON.parse(await readFile(result.file!,'utf8'));
  assert.deepEqual(stored.rows.map((item:typeof clean & {extra:Record<string,unknown>})=>Object.keys(item.extra)[0]).sort(),keys.slice().sort());
  const digest=createHash('sha256').update(input).digest('hex');
  const name=country+'-'+day+'-'+digest+'.json';
  await writeFile(join(directory,name),input,{mode:0o600});
  const replay=await replayRawObservationBatch(directory,name);
  assert.equal(replay.accepted,good.length,country);
  assert.equal(replay.rejected,bad.length,country);
  assert.equal(replay.snapshot.terms.length,1,country);
  assert.equal(await readFile(join(directory,name),'utf8'),input);
 }
}));


test('flattened embedded documents and form destinations are screened before raw storage in six countries',()=>withDirectory(async directory=>{
 const safeUrl='https://news.example.com/search';
 const forbidden=['/submit','//news.example.com/submit','http://news.example.com/submit','https://127.0.0.1/submit','https://onlyfans.com/submit','javascript:void(0)',{url:safeUrl}];
 for(const country of ['sa','eg','sd','so','dj','km']){
  const clean=row(country);
  const valid=[clean,{...clean,extra:{formAction:safeUrl,srcdoc:null,action:'market update'}},{...clean,extra:{formaction:null,srcdoc:''}}];
  const rejected=[];
  for(const key of ['srcdoc','srcDoc','@_srcdoc','s%72cdoc','media:srcdoc']){
   for(const value of ['<p>Market report</p>','https://news.example.com/embedded','document text',true,{text:'market report'}]){
    rejected.push({...clean,score:999,extra:{[key]:value}});
   }
  }
  for(const key of ['formaction','formAction','form-action','@_formaction','form%61ction','media:formaction']){
   for(const value of forbidden)rejected.push({...clean,score:999,extra:{[key]:value}});
  }
  const result=await persistRawObservationBatch(directory,batch(country,[...valid,...rejected]));
  assert.equal(result.status,'stored',country);
  assert.equal(result.accepted,valid.length,country);
  assert.equal(result.rejected,rejected.length,country);
  const stored=JSON.parse(await readFile(result.file!,'utf8'));
  assert.equal(stored.rows.length,valid.length,country);
  for(const item of valid)assert.ok(stored.rows.some((actual:unknown)=>{try{assert.deepEqual(actual,item);return true;}catch{return false;}}),country);
 }
 assert.equal((await readdir(directory)).length,6);
}));


test('Media RSS content objects require a real media URL or screened player before raw storage and replay',()=>withDirectory(async directory=>{
 const safe='https://news.example.com/video.mp4',player='https://news.example.com/player';
 for(const country of ['sa','eg','sd','so','dj','km']){
  const base=row(country);
  const keys=['media:content','media_content','media.content','mediaContent','@_media:content','media%3acontent'];
  const good=keys.flatMap(key=>[{url:safe,width:640},{'media:player':{$:{url:player}}},{player:{url:player}}, {url:safe,player:{url:player}}].map(value=>({...base,extra:{[key]:value}})));
  const bad=keys.flatMap(key=>[{width:640},{title:'Market report'},{player:{width:640}},{player:[]},{player:'/relative-player'},{url:safe,player:'/relative-player'},{url:'/relative-video',player:{url:player}}].map(value=>({...base,extra:{[key]:value}})));
  const ordinary={...base,extra:{image:{title:'Market report'},content:'Market report'}};
  const input=batch(country,[...good,...bad,ordinary]);
  const result=await persistRawObservationBatch(directory,input);
  assert.equal(result.accepted,good.length+1,country);
  assert.equal(result.rejected,bad.length,country);
  const stored=JSON.parse(await readFile(result.file!,'utf8'));
  assert.equal(stored.rows.length,good.length+1);
  assert.equal(JSON.stringify(stored).includes('/relative-'),false);
  assert.deepEqual(stored.rows.find((item:typeof ordinary)=>item.extra.image),ordinary);
  const name=country+'-'+day+'-'+createHash('sha256').update(input).digest('hex')+'.json';
  await writeFile(join(directory,name),input,{mode:0o600});
  const replay=await replayRawObservationBatch(directory,name);
  assert.equal(replay.accepted,good.length+1,country);
  assert.equal(replay.rejected,bad.length,country);
  assert.equal(replay.snapshot.terms.length,1,country);
  assert.equal(await readFile(join(directory,name),'utf8'),input);
 }
}));

test('a valid Media RSS player cannot mask malformed XML attribute groups before storage or replay',()=>withDirectory(async directory=>{
 const player={url:'https://news.example.com/player'},url='https://news.example.com/video.mp4';
 for(const country of ['sa','eg','sd','so','dj','km']){
  const base=row(country);
  const good=[{player},{player,$:{width:640}},{player,_attributes:{url}},{url,player}];
  const bad=[{player,$:'metadata'},{player,$:null},{player,$:[]},
   {player,_attributes:'metadata'},{player,_attributes:null},{player,_attributes:[]},
   {url,player,$:'metadata'},{url,player,_attributes:null},
   {player,$:{url:'/relative-video'}},{player,_attributes:{url:'/relative-video'}}];
  const wrap=(value:unknown)=>({...base,extra:{'media:content':value}});
  const input=batch(country,[...good.map(wrap),...bad.map(wrap)]);
  const result=await persistRawObservationBatch(directory,input);
  assert.equal(result.accepted,good.length,country);
  assert.equal(result.rejected,bad.length,country);
  const stored=JSON.parse(await readFile(result.file!,'utf8'));
  assert.equal(stored.rows.length,good.length,country);
  for(const value of good)assert.ok(stored.rows.some((r:ReturnType<typeof wrap>)=>{
   try{assert.deepEqual(r,wrap(value));return true;}catch{return false;}
  }),country);
  const name=country+'-'+day+'-'+createHash('sha256').update(input).digest('hex')+'.json';
  await writeFile(join(directory,name),input,{mode:0o600});
  const replay=await replayRawObservationBatch(directory,name);
  assert.equal(replay.accepted,good.length,country);
  assert.equal(replay.rejected,bad.length,country);
  assert.equal(await readFile(join(directory,name),'utf8'),input);
 }
}));


test('flattened meta refresh directives cannot enter raw storage or historical replay',()=>withDirectory(async directory=>{
 const keys=['http-equiv','http_equiv','httpEquiv','html:http-equiv','@_http-equiv','http%2Dequiv'];
 const directives=['refresh','ReFrEsH','re%66resh','re\u200bfresh',' refresh ','ｒｅｆｒｅｓｈ'];
 for(const country of ['sa','eg','sd','so','dj','km']){
  const base=row(country);
  const valid=[base,{...base,extra:{'http-equiv':'content-type',content:'text/html'}},{...base,extra:{refresh:'market update'}}];
  const invalid=keys.flatMap(key=>directives.map(directive=>({...base,extra:{[key]:directive,content:'0;url=/relative'}})));
  const input=batch(country,[...valid,...invalid]);
  const stored=await persistRawObservationBatch(directory,input);
  assert.equal(stored.status,'stored',country);
  assert.equal(stored.accepted,valid.length,country);
  assert.equal(stored.rejected,invalid.length,country);
  const saved=JSON.parse(await readFile(stored.file!,'utf8'));
  assert.equal(saved.rows.length,valid.length,country);
  assert.equal(JSON.stringify(saved).includes('/relative'),false);
  for(const expected of valid)assert.ok(saved.rows.some((actual:unknown)=>{try{assert.deepEqual(actual,expected);return true;}catch{return false;}}),country);
  const name=country+'-'+day+'-'+createHash('sha256').update(input).digest('hex')+'.json';
  await writeFile(join(directory,name),input,{mode:0o600});
  const replay=await replayRawObservationBatch(directory,name);
  assert.equal(replay.accepted,valid.length,country);
  assert.equal(replay.rejected,invalid.length,country);
  assert.equal(replay.snapshot.terms.length,1,country);
  assert.equal(await readFile(join(directory,name),'utf8'),input);
 }
}));


test('Atom icon and logo destinations are screened before raw storage and replay',()=>withDirectory(async directory=>{
 const safe='https://news.example.com/branding.png';
 for(const country of ['sa','eg','sd','so','dj','km']){
  const clean=row(country);
  const keys=['atom:icon','atom_icon','atom.icon','atomIcon','@_atom:icon','atom%3aicon',
              'atom:logo','atom_logo','atom.logo','atomLogo','@_atom:logo','atom%3alogo'];
  const valid=[...keys.map(key=>({...clean,extra:{[key]:safe}})),
    {...clean,extra:{logo:'News logo',icon:'Weather icon'}}];
  const invalid=keys.flatMap(key=>['/branding.png','news.example.com/branding.png',
    'http://news.example.com/branding.png','https://127.0.0.1/branding.png',
    'https://onlyfans.com/branding.png',{url:safe}].map(value=>({...clean,extra:{[key]:value}})));
  const input=batch(country,[...valid,...invalid]);
  const result=await persistRawObservationBatch(directory,input);
  assert.equal(result.accepted,valid.length,country);
  assert.equal(result.rejected,invalid.length,country);
  const stored=JSON.parse(await readFile(result.file!,'utf8'));
  assert.equal(stored.rows.length,valid.length,country);
  for(const item of valid)assert.ok(stored.rows.some((actual:unknown)=>{try{assert.deepEqual(actual,item);return true;}catch{return false;}}),country);
  const digest=createHash('sha256').update(input).digest('hex');
  const name=country+'-'+day+'-'+digest+'.json';
  const historical=join(directory,name);
  await writeFile(historical,input,{mode:0o600});
  const replay=await replayRawObservationBatch(directory,name);
  assert.equal(replay.accepted,valid.length,country);
  assert.equal(replay.rejected,invalid.length,country);
  assert.equal(replay.snapshot.terms.length,1,country);
  assert.equal(await readFile(historical,'utf8'),input);
 }
}));


test('namespaced RSS comment destinations are screened before raw storage and replay',()=>withDirectory(async directory=>{
 const safe='https://news.example.com/comments';
 const keys=['rss:comments','rss_comments','rss.comments','rssComments','@_rss:comments','rss%3acomments',
  'wfw:comment','wfw_comment','wfw.comment','wfwComment','wfw:commentRss','wfw_commentRss','@_wfw:commentRss','wfw%3acommentRss'];
 for(const country of ['sa','eg','sd','so','dj','km']){
  const clean=row(country);
  const valid=[...keys.map(key=>({...clean,extra:{[key]:safe}})),
   {...clean,extra:{comments:12,'slash:comments':3}},
   {...clean,extra:{'rss:comments':null,'wfw:commentRss':null}}];
  const invalid=keys.flatMap(key=>['/comments','news.example.com/comments','http://news.example.com/comments',
    'https://127.0.0.1/comments','https://onlyfans.com/comments',{url:safe}].map(value=>({...clean,extra:{[key]:value}})));
  const input=batch(country,[...valid,...invalid]);
  const stored=await persistRawObservationBatch(directory,input);
  assert.equal(stored.accepted,valid.length,country);
  assert.equal(stored.rejected,invalid.length,country);
  const rows=JSON.parse(await readFile(stored.file!,'utf8')).rows;
  assert.equal(rows.length,valid.length,country);
  for(const item of valid)assert.ok(rows.some((actual:unknown)=>{try{assert.deepEqual(actual,item);return true;}catch{return false;}}),country);
  const digest=createHash('sha256').update(input).digest('hex');
  const name=country+'-'+day+'-'+digest+'.json';
  const historical=join(directory,name);
  await writeFile(historical,input,{mode:0o600});
  const replay=await replayRawObservationBatch(directory,name);
  assert.equal(replay.accepted,valid.length,country);
  assert.equal(replay.rejected,invalid.length,country);
  assert.equal(replay.snapshot.terms.length,1,country);
  assert.equal(await readFile(historical,'utf8'),input);
 }
}));

test('valid podcast artwork cannot mask excluded metadata before storage or historical replay',()=>withDirectory(async directory=>{
 const safe='https://news.example.com/artwork.jpg';
 const keys=['itunes:image','itunes_image','itunesImage','@_itunes:image','itunes%3aimage'];
 for(const country of ['sa','eg','sd','so','dj','km']){
  const clean=row(country);
  const valid=keys.flatMap(key=>[
   safe,{href:safe,caption:'Market report'},{$:{href:safe,title:'Market report'}},
   [{href:safe},{url:safe,caption:'Market report'}]
  ].map(value=>({...clean,extra:{[key]:value}})));
  const invalid=keys.flatMap(key=>[
   {href:safe,caption:'OnlyFans'},
   {href:safe,extra:{poster:'/relative.jpg'}},
   {$:{href:safe,title:'OnlyFans'}},
   [{href:safe},{href:safe,description:'OnlyFans'}]
  ].map(value=>({...clean,score:999,extra:{[key]:value}})));
  const input=batch(country,[...valid,...invalid]);
  const result=await persistRawObservationBatch(directory,input);
  assert.equal(result.accepted,valid.length,country);
  assert.equal(result.rejected,invalid.length,country);
  const stored=JSON.parse(await readFile(result.file!,'utf8'));
  assert.equal(stored.rows.length,valid.length,country);
  assert.equal(JSON.stringify(stored).includes('OnlyFans'),false);
  assert.equal(JSON.stringify(stored).includes('/relative.jpg'),false);
  for(const item of valid)assert.ok(stored.rows.some((actual:unknown)=>{
   try{assert.deepEqual(actual,item);return true;}catch{return false;}
  }),country);
  const name=country+'-'+day+'-'+createHash('sha256').update(input).digest('hex')+'.json';
  const historical=join(directory,name);
  await writeFile(historical,input,{mode:0o600});
  const replay=await replayRawObservationBatch(directory,name);
  assert.equal(replay.accepted,valid.length,country);
  assert.equal(replay.rejected,invalid.length,country);
  assert.equal(replay.snapshot.terms.length,1,country);
  assert.equal(replay.snapshot.terms[0].score,null,country);
  assert.equal(await readFile(historical,'utf8'),input);
 }
}));


test('namespaced podcast transcript and chapter destinations are screened before persistence and replay',()=>withDirectory(async directory=>{
 const safe='https://news.example.com/podcast.json';
 const keys=['podcast:transcript','podcast_transcript','podcastTranscript','podcast:chapters','@_podcast:chapters','podcast%3achapters'];
 for(const country of ['sa','eg','sd','so','dj','km']){
  const clean=row(country);
  const valid=keys.flatMap(key=>[
   safe,{$:{url:safe},language:'ar'},[{url:safe},{href:safe,caption:'Market report'}]
  ].map(value=>({...clean,extra:{[key]:value}})));
  valid.push({...clean,extra:{transcript:'Market report',chapters:'Local news'}});
  const invalid=keys.flatMap(key=>[
   '/relative.json','news.example.com/podcast.json',{language:'ar'},[],
   [{url:safe},'/relative.json'],{url:safe,caption:'OnlyFans'}
  ].map(value=>({...clean,score:999,extra:{[key]:value}})));
  const input=batch(country,[...valid,...invalid]);
  const result=await persistRawObservationBatch(directory,input);
  assert.equal(result.accepted,valid.length,country);
  assert.equal(result.rejected,invalid.length,country);
  const stored=JSON.parse(await readFile(result.file!,'utf8'));
  assert.equal(stored.rows.length,valid.length,country);
  for(const item of valid)assert.ok(stored.rows.some((actual:unknown)=>{
   try{assert.deepEqual(actual,item);return true;}catch{return false;}
  }),country);
  const name=country+'-'+day+'-'+createHash('sha256').update(input).digest('hex')+'.json';
  const historical=join(directory,name);
  await writeFile(historical,input,{mode:0o600});
  const replay=await replayRawObservationBatch(directory,name);
  assert.equal(replay.accepted,valid.length,country);
  assert.equal(replay.rejected,invalid.length,country);
  assert.equal(replay.snapshot.terms.length,1,country);
  assert.equal(replay.snapshot.terms[0].score,null,country);
  assert.equal(await readFile(historical,'utf8'),input);
 }
}));


test('JSON Feed illustrations are screened before raw persistence and historical replay',()=>withDirectory(async directory=>{
 const safe='https://news.example.com/banner.jpg';
 const keys=['banner_image','bannerImage','banner%5fimage','jsonfeed:banner_image','jsonfeed_image','jsonFeedIcon','jsonfeed:favicon','@_jsonfeed:icon'];
 for(const country of ['sa','eg','sd','so','dj','km']){
  const clean=row(country);
  const valid=keys.flatMap(key=>[safe,null].map(value=>({...clean,extra:{[key]:value}})));
  valid.push({...clean,extra:{icon:'weather',favicon:'Site symbol'}});
  const invalid=keys.flatMap(key=>[
   '/banner.jpg','news.example.com/banner.jpg','http://news.example.com/banner.jpg',
   'https://pornhub.com/banner.jpg',{url:safe},[safe],false
  ].map(value=>({...clean,score:999,extra:{[key]:value}})));
  const input=batch(country,[...valid,...invalid]);
  const result=await persistRawObservationBatch(directory,input);
  assert.equal(result.accepted,valid.length,country);
  assert.equal(result.rejected,invalid.length,country);
  const stored=JSON.parse(await readFile(result.file!,'utf8'));
  assert.equal(stored.rows.length,valid.length,country);
  for(const item of valid)assert.ok(stored.rows.some((actual:unknown)=>{
   try{assert.deepEqual(actual,item);return true;}catch{return false;}
  }),country);
  const name=country+'-'+day+'-'+createHash('sha256').update(input).digest('hex')+'.json';
  const historical=join(directory,name);
  await writeFile(historical,input,{mode:0o600});
  const replay=await replayRawObservationBatch(directory,name);
  assert.equal(replay.accepted,valid.length,country);
  assert.equal(replay.rejected,invalid.length,country);
  assert.equal(replay.snapshot.terms.length,1,country);
  assert.equal(replay.snapshot.terms[0].score,null,country);
  assert.equal(await readFile(historical,'utf8'),input);
 }
}));

test('explicit podcast rating flags are screened before raw storage and historical replay',()=>withDirectory(async directory=>{
 const keys=['itunes:explicit','itunes_explicit','itunes.explicit','itunesExplicit','@_itunes:explicit','itunes%3aexplicit'];
 for(const country of ['sa','eg','sd','so','dj','km']){
  const clean=row(country);
  const valid=keys.flatMap(key=>[false,'false','no','Clean',null].map(value=>({...clean,extra:{[key]:value}})));
  valid.push({...clean,extra:{explicit:'Editorial note'}});
  const invalid=keys.flatMap(key=>[true,'true','yes','explicit','TRUE','unknown',1,{},['false']].map(value=>({...clean,score:999,extra:{[key]:value}})));
  const input=batch(country,[...valid,...invalid]);
  const result=await persistRawObservationBatch(directory,input);
  assert.equal(result.accepted,valid.length,country);
  assert.equal(result.rejected,invalid.length,country);
  const stored=JSON.parse(await readFile(result.file!,'utf8'));
  assert.equal(stored.rows.length,valid.length,country);
  for(const item of valid)assert.ok(stored.rows.some((actual:unknown)=>{
   try{assert.deepEqual(actual,item);return true;}catch{return false;}
  }),country);
  const name=country+'-'+day+'-'+createHash('sha256').update(input).digest('hex')+'.json';
  const historical=join(directory,name);
  await writeFile(historical,input,{mode:0o600});
  const replay=await replayRawObservationBatch(directory,name);
  assert.equal(replay.accepted,valid.length,country);
  assert.equal(replay.rejected,invalid.length,country);
  assert.equal(replay.snapshot.terms.length,1,country);
  assert.equal(replay.snapshot.terms[0].score,null,country);
  assert.equal(await readFile(historical,'utf8'),input);
 }
}));

test('namespace-grouped podcast explicit flags cannot bypass raw admission or replay',()=>withDirectory(async directory=>{
 for(const country of ['sa','eg','sd','so','dj','km']){
  const clean=row(country);
  const valid=[
   {itunes:{explicit:false}},{itunes:{explicit:'clean'}},{itunes:{explicit:'NO'}},
   {itunes:[{explicit:false},{explicit:'clean'}]},
   {itunes:{$:{explicit:'false'}}},{itunes:{_attributes:{'@_explicit':'no'}}},
   {explicit:true},{editorial:{explicit:'Editorial note'}}
  ].map(extra=>({...clean,extra}));
  const invalid=[
   {itunes:{explicit:true}},{itunes:{explicit:'yes'}},{itunes:{explicit:'unknown'}},
   {itunes:{explicit:['false']}},{itunes:{explicit:1}},
   {itunes:[{explicit:false},{explicit:true}]},
   {itunes:{$:{explicit:'yes'}}},{itunes:{_attributes:{'@_explicit':true}}},
   {'%69tunes':{explicit:true}},{ITUNES:{EXPLICIT:'TRUE'}}
  ].map(extra=>({...clean,score:999,extra}));
  const input=batch(country,[...valid,...invalid]);
  const result=await persistRawObservationBatch(directory,input);
  assert.equal(result.accepted,valid.length,country);
  assert.equal(result.rejected,invalid.length,country);
  const stored=JSON.parse(await readFile(result.file!,'utf8'));
  assert.equal(stored.rows.length,valid.length,country);
  for(const item of valid)assert.ok(stored.rows.some((actual:unknown)=>{
   try{assert.deepEqual(actual,item);return true;}catch{return false;}
  }),country);
  const name=country+'-'+day+'-'+createHash('sha256').update(input).digest('hex')+'.json';
  const historical=join(directory,name);
  await writeFile(historical,input,{mode:0o600});
  const replay=await replayRawObservationBatch(directory,name);
  assert.equal(replay.accepted,valid.length,country);
  assert.equal(replay.rejected,invalid.length,country);
  assert.equal(replay.snapshot.terms.length,1,country);
  assert.equal(replay.snapshot.terms[0].score,null,country);
  assert.equal(await readFile(historical,'utf8'),input);
 }
}));


test('Media RSS audience ratings exclude mature or ambiguous classifications before raw storage and replay',()=>withDirectory(async directory=>{
 const ratingKeys=['media:rating','media_rating','mediaRating','media%3arating','@_media:rating'];
 const adultKeys=['media:adult','media_adult','mediaAdult'];
 const validRating=["nonadult"," NONADULT ",null,{"_":"nonadult","$":{"scheme":"urn:simple"}},{"#text":"pg","@_scheme":"urn:mpaa"},{"text":"tv-g","_attributes":{"scheme":"urn:v-chip"}},["nonadult",{"_":"g","scheme":"urn:mpaa"}]];
 const badRating=["adult","ADULT","unknown",true,{},[],{"_":"adult","$":{"scheme":"urn:simple"}},{"_":"r","scheme":"urn:mpaa"},{"_":"tv-ma","scheme":"urn:v-chip"},{"_":"nonadult","scheme":"urn:unknown"},{"_":"nonadult","scheme":"urn:simple","$":{"scheme":"urn:mpaa"}},{"_":"nonadult","#text":"adult"},{"_":"nonadult","caption":"hidden"},["nonadult","adult"]];
 const validAdult=[false,"false"," FALSE ",null,{"_":"false"}];
 const badAdult=[true,"true","yes",1,{},["false",true],{"_":"false","scheme":"urn:simple"}];
 for(const country of ['sa','eg','sd','so','dj','km']){
  const clean=row(country);
  const groupedValid=[{media:{rating:'nonadult'}},{media:{adult:false}},{media:{rating:{_:'g',scheme:'urn:mpaa'}}},{media:[{rating:'nonadult'},{adult:'false'}]},{media:{$:{rating:'nonadult'}}},{media:{_attributes:{'@_adult':false}}},{MEDIA:{RATING:'nonadult'}},{editorial:{rating:'Market assessment',adult:true}},{media:{editorial:{rating:'Market assessment'}}}];
  const groupedInvalid=[{media:{rating:'adult'}},{media:{adult:true}},{media:{rating:{_:'r',scheme:'urn:mpaa'}}},{media:[{rating:'nonadult'},{adult:true}]},{media:{$:{rating:'adult'}}},{media:{_attributes:{'@_adult':true}}},{MEDIA:{RATING:'ADULT'}},{'%6dedia':{rating:'adult'}},{media:{rating:'unknown'}},{media:{rating:['nonadult','adult']}}];
  const valid=[...groupedValid.map(extra=>({...clean,extra})),...ratingKeys.flatMap(key=>validRating.map(value=>({...clean,extra:{[key]:value}}))),
   ...adultKeys.flatMap(key=>validAdult.map(value=>({...clean,extra:{[key]:value}}))),
   {...clean,extra:{rating:'Market assessment',adult:false}}];
  const invalid=[...groupedInvalid.map(extra=>({...clean,score:999,extra})),...ratingKeys.flatMap(key=>badRating.map(value=>({...clean,score:999,extra:{[key]:value}}))),
   ...adultKeys.flatMap(key=>badAdult.map(value=>({...clean,score:999,extra:{[key]:value}})))];
  const input=batch(country,[...valid,...invalid]);
  const result=await persistRawObservationBatch(directory,input);
  assert.equal(result.accepted,valid.length,country);
  assert.equal(result.rejected,invalid.length,country);
  const stored=JSON.parse(await readFile(result.file!,'utf8'));
  assert.equal(stored.rows.length,valid.length,country);
  for(const item of valid)assert.ok(stored.rows.some((actual:unknown)=>{
   try{assert.deepEqual(actual,item);return true;}catch{return false;}
  }),country);
  const name=country+'-'+day+'-'+createHash('sha256').update(input).digest('hex')+'.json';
  const historical=join(directory,name);
  await writeFile(historical,input,{mode:0o600});
  const replay=await replayRawObservationBatch(directory,name);
  assert.equal(replay.accepted,valid.length,country);
  assert.equal(replay.rejected,invalid.length,country);
  assert.equal(replay.snapshot.terms.length,1,country);
  assert.equal(replay.snapshot.terms[0].score,null,country);
  assert.equal(await readFile(historical,'utf8'),input);
 }
}));


test('Media RSS group and content audience ratings survive adapter namespace grouping at storage and replay boundaries',()=>withDirectory(async directory=>{
 for(const country of ['sa','eg','sd','so','dj','km']){
  const clean=row(country),url='https://example.com/media.mp4';
  const accepted=[
   {'media:group':{rating:'nonadult'}},
   {media:{group:{rating:'nonadult'}}},
   {'media:content':{url,rating:'nonadult'}},
   {media:{content:{url,rating:'nonadult'}}},
   {media:{group:{content:{url,rating:'nonadult'}}}},
   {'media:group':{editorial:{rating:'Market assessment'}}},
   {editorial:{group:{rating:'Market assessment',adult:true}}}
  ].map(extra=>({...clean,extra}));
  const rejected=[
   {'media:group':{rating:'adult'}},
   {media:{group:{rating:'adult'}}},
   {media:{group:{adult:true}}},
   {'media:content':{url,rating:'adult'}},
   {media:{content:{url,rating:'adult'}}},
   {media:{group:{content:{url,rating:{_:'r',scheme:'urn:mpaa'}}}}},
   {'media:group':{_attributes:{rating:'adult'}}},
   {media:{group:{rating:'unknown'}}}
  ].map(extra=>({...clean,score:999,extra}));
  const input=batch(country,[...accepted,...rejected]);
  const stored=await persistRawObservationBatch(directory,input);
  assert.equal(stored.accepted,accepted.length,country);
  assert.equal(stored.rejected,rejected.length,country);
  assert.equal(JSON.parse(await readFile(stored.file!,'utf8')).rows.length,accepted.length,country);
  const name=country+'-'+day+'-'+createHash('sha256').update(input).digest('hex')+'.json';
  const historical=join(directory,name);
  await writeFile(historical,input,{mode:0o600});
  const replay=await replayRawObservationBatch(directory,name);
  assert.equal(replay.accepted,accepted.length,country);
  assert.equal(replay.rejected,rejected.length,country);
  assert.equal(replay.snapshot.terms.length,1,country);
  assert.equal(replay.snapshot.terms[0].score,null,country);
  assert.equal(await readFile(historical,'utf8'),input);
 }
}));


test('canonical expansion cannot acknowledge a batch beyond the offline replay limit',()=>withDirectory(async directory=>{
 const country='sa';
 const fixture=(count:number)=>batch(country,Array.from({length:count},(_,i)=>({
  ...row(country),term:'Market report '+i,extra:{a:Array(24).fill(1e20),b:Array(24).fill(1e20),c:Array(24).fill(1e20),d:Array(24).fill(1e20)}
 }))).replaceAll('100000000000000000000','1e20');
 const oversized=fixture(140);
 assert.ok(Buffer.byteLength(oversized)<RAW_OBSERVATION_MAX_BYTES);
 assert.ok(Buffer.byteLength(JSON.stringify(JSON.parse(oversized)))>RAW_OBSERVATION_MAX_STORED_BYTES);
 await assert.rejects(persistRawObservationBatch(directory,oversized),/payload_too_large/);
 assert.deepEqual(await readdir(directory),[]);
 const smaller=fixture(125);
 const result=await persistRawObservationBatch(directory,smaller);
 assert.equal(result.status,'stored');assert.equal(result.accepted,125);assert.equal(result.rejected,0);
 const bytes=await readFile(result.file!);
 assert.ok(bytes.length<=RAW_OBSERVATION_MAX_STORED_BYTES);
 const name=result.file!.split('/').pop()!;
 const replay=await replayRawObservationBatch(directory,name);
 assert.equal(replay.accepted,125);assert.equal(replay.rejected,0);assert.equal(replay.snapshot.terms.length,125);
 await assert.rejects(persistRawObservationBatch(directory,oversized),/payload_too_large/);
 assert.deepEqual(await readdir(directory),[name]);assert.deepEqual(await readFile(result.file!),bytes);
}));


test('raw spool reports distinct stored observations separately from admitted duplicates in six countries',()=>withDirectory(async directory=>{
 for(const country of ['sa','eg','sd','so','dj','km']){
  const first=row(country);
  const reordered=Object.fromEntries(Object.entries(first).reverse());
  const other={...first,source:'youtube'};
  const invalid={...first,observedAt:'2026-12-03T09:00:00Z'};
  const input=batch(country,[first,reordered,other,first,invalid]);
  const result=await persistRawObservationBatch(directory,input);
  assert.deepEqual([result.status,result.accepted,result.rejected,result.storedRows,result.duplicates],['stored',4,1,2,2],country);
  const raw=JSON.parse(await readFile(result.file!,'utf8'));
  const replay=await replayRawObservationBatch(directory,result.file!.split('/').pop()!);
  assert.equal(raw.rows.length,result.storedRows,country);
  assert.equal(replay.accepted,result.storedRows,country);
  assert.deepEqual(replay.snapshot.terms[0].sources,['google','youtube']);
  const retry=await persistRawObservationBatch(directory,batch(country,[other,first]));
  assert.deepEqual([retry.status,retry.accepted,retry.rejected,retry.storedRows,retry.duplicates],['unchanged',2,0,2,0],country);
  assert.equal(retry.digest,result.digest,country);
 }
 assert.equal((await readdir(directory)).length,6);
}));

test('verified raw retries avoid temporary writes but still require durable file and directory sync',t=>withDirectory(async directory=>{
 const input=batch('sd',[row('sd')]);
 const stored=await persistRawObservationBatch(directory,input);
 const before=await readFile(stored.file!);
 const probe=await open(directory,'r');
 const prototype=Object.getPrototypeOf(probe);
 const originalSync=prototype.sync;
 await probe.close();
 let writes=0;
 const syncs:string[]=[];
 t.mock.method(prototype,'writeFile',async function(){
  writes++;
  throw Object.assign(new Error('injected_disk_full'),{code:'ENOSPC'});
 });
 t.mock.method(prototype,'sync',async function(this:FileHandle){
  syncs.push((await this.stat()).isDirectory()?'directory':'file');
  return originalSync.call(this);
 });
 const retry=await persistRawObservationBatch(directory,input);
 assert.equal(retry.status,'unchanged');
 assert.equal(retry.digest,stored.digest);
 assert.equal(writes,0);
 assert.deepEqual(syncs,['file','directory']);
 assert.deepEqual(await readFile(stored.file!),before);
 await assert.rejects(persistRawObservationBatch(directory,batch('sd',[{...row('sd'),term:'Market report'}])),/injected_disk_full/);
 assert.equal(writes,1);
 assert.deepEqual(await readdir(directory),[stored.file!.split('/').pop()!]);
 assert.deepEqual(await readFile(stored.file!),before);
}));

test('namespace-grouped Media RSS destinations obey the same raw and replay admission as prefixed fields',()=>withDirectory(async directory=>{
 const url='https://news.example.com/media.mp4';
 for(const country of ['sa','eg','sd','so','dj','km']){
  const clean=row(country);
  const accepted=[
   {media:{player:url}},
   {media:{thumbnail:{url}}},
   {media:{content:{url}}},
   {'media:group':{player:{url}}},
   {'media:group':{thumbnail:{url}}},
   {media:{group:{content:{url}}}},
   {editorial:{player:'Football player',content:{text:'Market report'}}}
  ].map(extra=>({...clean,extra}));
  const rejected=[
   {media:{player:'/relative-player'}},
   {media:{player:{width:640}}},
   {media:{thumbnail:{width:640}}},
   {media:{content:{width:640}}},
   {media:{content:'/relative-media'}},
   {'media:group':{player:'/relative-player'}},
   {'media:group':{thumbnail:{width:640}}},
   {'media:group':{content:{width:640}}},
   {media:{group:{player:'/relative-player'}}},
   {media:{group:{thumbnail:{width:640}}}},
   {media:{group:{content:{}}}}
  ].map(extra=>({...clean,score:999,extra}));
  const input=batch(country,[...accepted,...rejected]);
  const stored=await persistRawObservationBatch(directory,input);
  assert.equal(stored.accepted,accepted.length,country);
  assert.equal(stored.rejected,rejected.length,country);
  assert.equal(stored.storedRows,accepted.length,country);
  const raw=await readFile(stored.file!,'utf8');
  assert.equal(raw.includes('relative-player'),false,country);
  assert.equal(raw.includes('relative-media'),false,country);
  assert.ok(JSON.parse(raw).rows.every((record:{score?:number})=>record.score!==999),country);
  const name=country+'-'+day+'-'+createHash('sha256').update(input).digest('hex')+'.json';
  const historical=join(directory,name);
  await writeFile(historical,input,{mode:0o600});
  const replay=await replayRawObservationBatch(directory,name);
  assert.equal(replay.accepted,accepted.length,country);
  assert.equal(replay.rejected,rejected.length,country);
  assert.equal(replay.snapshot.terms.length,1,country);
  assert.equal(replay.snapshot.terms[0].score,null,country);
  assert.equal(await readFile(historical,'utf8'),input,country);
 }
}));

test('grouped iTunes artwork requires a real destination before raw storage and replay',()=>withDirectory(async directory=>{
 const url='https://news.example.com/artwork.jpg';
 for(const country of ['sa','eg','sd','so','dj','km']){
  const clean=row(country);
  const accepted=[
   {itunes:{image:url}},
   {itunes:{image:{href:url,caption:'Market report'}}},
   {itunes:{image:{$:{href:url}}}},
   {itunes:{image:[url,'https://news.example.com/second.jpg']}},
   {editorial:{image:{width:640}}}
  ].map(extra=>({...clean,extra}));
  const rejected=[
   {itunes:{image:{width:640}}},
   {itunes:{image:{}}},
   {itunes:{image:[]}},
   {itunes:{image:''}},
   {itunes:{image:[url,{width:640}]}},
   {itunes:{image:{href:url,caption:'OnlyFans'}}},
   {itunes:[{image:{width:640}}]}
  ].map(extra=>({...clean,score:999,extra}));
  const input=batch(country,[...accepted,...rejected]);
  const stored=await persistRawObservationBatch(directory,input);
  assert.equal(stored.accepted,accepted.length,country);
  assert.equal(stored.rejected,rejected.length,country);
  assert.equal(stored.storedRows,accepted.length,country);
  const raw=JSON.parse(await readFile(stored.file!,'utf8'));
  assert.ok(raw.rows.every((record:{score?:number})=>record.score!==999),country);
  const name=country+'-'+day+'-'+createHash('sha256').update(input).digest('hex')+'.json';
  const historical=join(directory,name);
  await writeFile(historical,input,{mode:0o600});
  const replay=await replayRawObservationBatch(directory,name);
  assert.equal(replay.accepted,accepted.length,country);
  assert.equal(replay.rejected,rejected.length,country);
  assert.equal(replay.snapshot.terms.length,1,country);
  assert.equal(replay.snapshot.terms[0].score,null,country);
  assert.equal(await readFile(historical,'utf8'),input,country);
 }
}));

test('grouped Podcasting 2.0 document destinations cannot bypass raw admission or replay',()=>withDirectory(async directory=>{
 const url='https://news.example.com/podcast.json';
 for(const country of ['sa','eg','sd','so','dj','km']){
  const clean=row(country);
  const valid=[
   {podcast:{transcript:url}},
   {podcast:{chapters:{url,language:'ar'}}},
   {podcast:{transcript:{$:{url}}}},
   {podcast:{transcript:[url,{href:url}]}},
   {podcast:{transcript:{href:url,caption:'Market report'}}},
   {transcript:'Market report',chapters:'Local news'},
   {podcast:{editorial:{transcript:'Market report'}}}
  ].map(extra=>({...clean,extra}));
  const invalid=[
   {podcast:{transcript:'/relative.json'}},
   {podcast:{chapters:'news.example.com/podcast.json'}},
   {podcast:{transcript:{language:'ar'}}},
   {podcast:{chapters:[]}},
   {podcast:{transcript:[url,'/relative.json']}},
   // A repeated element at depth four cannot add a free-text leaf at
   // depth five. Preserve the existing bounded traversal contract.
   {podcast:{transcript:[url,{href:url,caption:'Market report'}]}},
   {podcast:{transcript:{href:url,caption:'OnlyFans'}}},
   {podcast:{chapters:{url,caption:'OnlyFans'}}},
   {podcast:[{chapters:{language:'ar'}}]}
  ].map(extra=>({...clean,score:999,extra}));
  // Identify the individual adapter representation if admission regresses.
  for(const candidate of valid){
   assert.equal(isEditorialObservationAllowed(candidate),true, country+': '+JSON.stringify(candidate.extra));
  }
  for(const candidate of invalid){
   assert.equal(isEditorialObservationAllowed(candidate),false, country+': '+JSON.stringify(candidate.extra));
  }
  const input=batch(country,[...valid,...invalid]);
  const stored=await persistRawObservationBatch(directory,input);
  assert.equal(stored.accepted,valid.length,country);
  assert.equal(stored.rejected,invalid.length,country);
  assert.equal(stored.storedRows,valid.length,country);
  const raw=JSON.parse(await readFile(stored.file!,'utf8'));
  assert.ok(raw.rows.every((record:{score?:number})=>record.score!==999),country);
  const name=country+'-'+day+'-'+createHash('sha256').update(input).digest('hex')+'.json';
  const historical=join(directory,name);
  await writeFile(historical,input,{mode:0o600});
  const replay=await replayRawObservationBatch(directory,name);
  assert.equal(replay.accepted,valid.length,country);
  assert.equal(replay.rejected,invalid.length,country);
  assert.equal(replay.snapshot.terms.length,1,country);
  assert.equal(replay.snapshot.terms[0].score,null,country);
  assert.equal(await readFile(historical,'utf8'),input,country);
 }
}));

test('raw spool screens attachment destinations and rechecks historical batches',()=>withDirectory(async directory=>{
 for(const country of ['sa','eg','sd','so','dj','km']){
  const base=row(country);
  const valid=[
   {...base,attachments:[]},
   {...base,attachments:[{url:'https://example.com/audio.mp3',title:'Local report',mime_type:'audio/mpeg'}]},
   {...base,attachments:['https://example.com/document.pdf']},
   {...base,extra:{'jsonfeed:attachments':[{url:'https://example.com/video.mp4'}]}},
  ];
  const invalid=[
   {...base,attachments:['/relative.mp3']},
   {...base,attachments:[{title:'Local report',mime_type:'audio/mpeg'}]},
   {...base,attachments:['https://example.com/audio.mp3','relative.mp3']},
   {...base,attachments:[{url:'https://example.com/audio.mp3',title:'OnlyFans'}]},
   {...base,extra:{'jsonfeed:attachments':['/relative.mp3']}},
   {...base,extra:{'jsonfeed:attachments':[{title:'Local report'}]}},
  ];
  for(const item of valid)assert.equal(isEditorialObservationAllowed(item),true,country+' '+JSON.stringify(item));
  for(const item of invalid)assert.equal(isEditorialObservationAllowed(item),false,country+' '+JSON.stringify(item));
  const input=batch(country,[...valid,...invalid]);
  const stored=await persistRawObservationBatch(directory,input);
  assert.equal(stored.accepted,valid.length,country);
  assert.equal(stored.rejected,invalid.length,country);
  assert.equal(stored.storedRows,valid.length,country);
  const raw=JSON.parse(await readFile(stored.file!,'utf8'));
  assert.equal(raw.rows.length,valid.length,country);
  assert.ok(raw.rows.every((record:typeof base)=>isEditorialObservationAllowed(record)),country);
  const name=country+'-'+day+'-'+createHash('sha256').update(input).digest('hex')+'.json';
  const historical=join(directory,name);
  await writeFile(historical,input,{mode:0o600});
  const replay=await replayRawObservationBatch(directory,name);
  assert.equal(replay.accepted,valid.length,country);
  assert.equal(replay.rejected,invalid.length,country);
  assert.equal(await readFile(historical,'utf8'),input,country);
 }
}));

test('namespace-grouped JSON Feed and Atom destinations are screened before raw storage and replay',()=>withDirectory(async directory=>{
 for(const country of ['sa','eg','sd','so','dj','km']){
  const base=row(country);
  const valid=[
   {...base,extra:{jsonfeed:{attachments:[{url:'https://example.com/audio.mp3'}]}}},
   {...base,extra:{jsonfeed:{attachments:[],icon:'https://example.com/icon.png'}}},
   {...base,extra:{atom:{logo:'https://example.com/logo.png',icon:'https://example.com/icon.png'}}},
   {...base,extra:{atom:{metadata:{logo:'Local label'}}}},
   {...base,extra:{metadata:{icon:'Local label',attachments:['Local notes']}}},
  ];
  const invalid=[
   {...base,extra:{jsonfeed:{attachments:['/relative.mp3']}}},
   {...base,extra:{jsonfeed:{attachments:[{title:'Local report'}]}}},
   {...base,extra:{jsonfeed:{icon:'/relative.png'}}},
   {...base,extra:{jsonfeed:{favicon:'relative.png'}}},
   {...base,extra:{atom:{logo:'relative.png'}}},
   {...base,extra:{atom:{icon:'/relative.png'}}},
   {...base,extra:{atom:{logo:{caption:'Local label'}}}},
  ];
  for(const item of valid)assert.equal(isEditorialObservationAllowed(item),true,country+' '+JSON.stringify(item));
  for(const item of invalid)assert.equal(isEditorialObservationAllowed(item),false,country+' '+JSON.stringify(item));
  const input=batch(country,[...valid,...invalid]);
  const stored=await persistRawObservationBatch(directory,input);
  assert.equal(stored.accepted,valid.length,country);
  assert.equal(stored.rejected,invalid.length,country);
  assert.equal(stored.storedRows,valid.length,country);
  const raw=JSON.parse(await readFile(stored.file!,'utf8'));
  assert.equal(raw.rows.length,valid.length,country);
  assert.ok(raw.rows.every((record:typeof base)=>isEditorialObservationAllowed(record)),country);
  const name=country+'-'+day+'-'+createHash('sha256').update(input).digest('hex')+'.json';
  const historical=join(directory,name);
  await writeFile(historical,input,{mode:0o600});
  const replay=await replayRawObservationBatch(directory,name);
  assert.equal(replay.accepted,valid.length,country);
  assert.equal(replay.rejected,invalid.length,country);
  assert.equal(await readFile(historical,'utf8'),input,country);
 }
}));

test('grouped RDF resource and RSS comment destinations are screened before storage and replay',()=>withDirectory(async directory=>{
 for(const country of ['sa','eg','sd','so','dj','km']){
  const base=row(country);
  const valid=[
   {...base,extra:{rdf:{about:'https://example.com/item'}}},
   {...base,extra:{rdf:{$:{resource:'https://example.com/resource'}}}},
   {...base,extra:{rss:{comments:'https://example.com/comments'}}},
   {...base,extra:{wfw:{commentRss:'https://example.com/comment-feed'}}},
   {...base,extra:{metadata:{about:'Local report',resource:'Local reference',comments:12}}},
   {...base,extra:{rdf:{metadata:{resource:'Local reference'}}}},
  ];
  const invalid=[
   {...base,extra:{rdf:{about:'/relative'}}},
   {...base,extra:{rdf:{$:{resource:'relative'}}}},
   {...base,extra:{rdf:{resource:{caption:'Local report'}}}},
   {...base,extra:{rss:{comments:'relative'}}},
   {...base,extra:{wfw:{comment:'/relative'}}},
   {...base,extra:{wfw:{commentRss:'relative'}}},
  ];
  for(const item of valid)assert.equal(isEditorialObservationAllowed(item),true,country+' '+JSON.stringify(item));
  for(const item of invalid)assert.equal(isEditorialObservationAllowed(item),false,country+' '+JSON.stringify(item));
  const input=batch(country,[...valid,...invalid]);
  const stored=await persistRawObservationBatch(directory,input);
  assert.equal(stored.accepted,valid.length,country);
  assert.equal(stored.rejected,invalid.length,country);
  assert.equal(stored.storedRows,valid.length,country);
  const raw=JSON.parse(await readFile(stored.file!,'utf8'));
  assert.equal(raw.rows.length,valid.length,country);
  assert.ok(raw.rows.every((record:typeof base)=>isEditorialObservationAllowed(record)),country);
  const name=country+'-'+day+'-'+createHash('sha256').update(input).digest('hex')+'.json';
  const historical=join(directory,name);
  await writeFile(historical,input,{mode:0o600});
  const replay=await replayRawObservationBatch(directory,name);
  assert.equal(replay.accepted,valid.length,country);
  assert.equal(replay.rejected,invalid.length,country);
  assert.equal(await readFile(historical,'utf8'),input,country);
 }
}));

test('grouped RSS GUIDs retain explicit permalink semantics before storage and replay',()=>withDirectory(async directory=>{
 for(const country of ['sa','eg','sd','so','dj','km']){
  const base=row(country);
  const valid=[
   {...base,extra:{rss:{guid:'https://example.com/item'}}},
   {...base,extra:{rss:{guid:{_:'https://example.com/item',$:{isPermaLink:'true'}}}}},
   {...base,extra:{rss:{guid:{_:'opaque-id',$:{isPermaLink:'false'}}}}},
   {...base,extra:{metadata:{guid:'opaque-id'}}},
   {...base,extra:{rss:{metadata:{guid:'opaque-id'}}}},
  ];
  const invalid=[
   {...base,extra:{rss:{guid:'/relative-item'}}},
   {...base,extra:{rss:{guid:'opaque-id'}}},
   {...base,extra:{rss:{guid:''}}},
   {...base,extra:{rss:{guid:123}}},
   {...base,extra:{rss:{guid:{_:'/relative-item',$:{isPermaLink:'true'}}}}},
  ];
  for(const item of valid)assert.equal(isEditorialObservationAllowed(item),true,country+' '+JSON.stringify(item));
  for(const item of invalid)assert.equal(isEditorialObservationAllowed(item),false,country+' '+JSON.stringify(item));
  const input=batch(country,[...valid,...invalid]);
  const stored=await persistRawObservationBatch(directory,input);
  assert.equal(stored.accepted,valid.length,country);
  assert.equal(stored.rejected,invalid.length,country);
  assert.equal(stored.storedRows,valid.length,country);
  const raw=JSON.parse(await readFile(stored.file!,'utf8'));
  assert.equal(raw.rows.length,valid.length,country);
  assert.ok(raw.rows.every((record:typeof base)=>isEditorialObservationAllowed(record)),country);
  const name=country+'-'+day+'-'+createHash('sha256').update(input).digest('hex')+'.json';
  const historical=join(directory,name);
  await writeFile(historical,input,{mode:0o600});
  const replay=await replayRawObservationBatch(directory,name);
  assert.equal(replay.accepted,valid.length,country);
  assert.equal(replay.rejected,invalid.length,country);
  assert.equal(await readFile(historical,'utf8'),input,country);
 }
}));

test('grouped social media destinations are screened before raw storage and replay',()=>withDirectory(async directory=>{
 for(const country of ['sa','eg','sd','so','dj','km']){
  const base=row(country);
  const valid=[
   {...base,extra:{og:{video:'https://example.com/video.mp4'}}},
   {...base,extra:{open_graph:{audio:{url:'https://example.com/audio.mp3',type:'audio/mpeg'}}}},
   {...base,extra:{og:{image:{url:'https://example.com/photo.jpg',alt:'صورة توضيحية'}}}},
   {...base,extra:{twitter:{player:'https://example.com/player',player_stream:'https://example.com/video.mp4'}}},
   {...base,extra:{twitter:{player:{url:'https://example.com/player',stream:'https://example.com/video.mp4'}}}},
   {...base,extra:{metadata:{video:'تقرير مصور',audio:'تسجيل صوتي',player:'لاعب كرة قدم'}}},
  ];
  const invalid=[
   {...base,extra:{og:{video:'/relative-video'}}},
   {...base,extra:{open_graph:{audio:'audio.mp3'}}},
   {...base,extra:{og:{video:['https://example.com/video.mp4','/relative-video']}}},
   {...base,extra:{og:{audio:{type:'audio/mpeg'}}}},
   {...base,extra:{twitter:{player:'/player'}}},
   {...base,extra:{twitter:{player_stream:'stream.mp4'}}},
   {...base,extra:{twitter:{player:{url:'https://example.com/player',stream:'/stream'}}}},
   {...base,extra:{twitter:{player:{url:'https://example.com/player',stream:'http://example.com/video.mp4'}}}},
  ];
  for(const item of valid)assert.equal(isEditorialObservationAllowed(item),true,country+' '+JSON.stringify(item));
  for(const item of invalid)assert.equal(isEditorialObservationAllowed(item),false,country+' '+JSON.stringify(item));
  const input=batch(country,[...valid,...invalid]);
  const stored=await persistRawObservationBatch(directory,input);
  assert.equal(stored.accepted,valid.length,country);
  assert.equal(stored.rejected,invalid.length,country);
  assert.equal(stored.storedRows,valid.length,country);
  const raw=JSON.parse(await readFile(stored.file!,'utf8'));
  assert.equal(raw.rows.length,valid.length,country);
  assert.ok(raw.rows.every((record:typeof base)=>isEditorialObservationAllowed(record)),country);
  const name=country+'-'+day+'-'+createHash('sha256').update(input).digest('hex')+'.json';
  const historical=join(directory,name);
  await writeFile(historical,input,{mode:0o600});
  const replay=await replayRawObservationBatch(directory,name);
  assert.equal(replay.accepted,valid.length,country);
  assert.equal(replay.rejected,invalid.length,country);
  assert.equal(await readFile(historical,'utf8'),input,country);
 }
}));

test('grouped HTML attributes obey the markup policy before raw storage and replay',()=>withDirectory(async directory=>{
 for(const country of ['sa','eg','sd','so','dj','km']){
  const base=row(country);
  const valid=[
   {...base,extra:{html:{action:'https://example.com/search',cite:'https://example.com/article'}}},
   {...base,extra:{html:{style:'color: red',background:'https://example.com/photo.jpg'}}},
   {...base,extra:{html:{onerror:null,onclick:null}}},
   {...base,extra:{metadata:{action:'market update',cite:'editorial note',background:'historical context',onboarding:'new readers'}}},
  ];
  const invalid=[
   {...base,extra:{html:{onerror:'ready'}}},
   {...base,extra:{html:{onclick:'ready'}}},
   {...base,extra:{html:{onload:''}}},
   {...base,extra:{html:{action:'/relative-action'}}},
   {...base,extra:{html:{cite:'article.html'}}},
   {...base,extra:{html:{background:'/photo.jpg'}}},
  ];
  for(const item of valid)assert.equal(isEditorialObservationAllowed(item),true,country+' '+JSON.stringify(item));
  for(const item of invalid)assert.equal(isEditorialObservationAllowed(item),false,country+' '+JSON.stringify(item));
  const input=batch(country,[...valid,...invalid]);
  const stored=await persistRawObservationBatch(directory,input);
  assert.equal(stored.accepted,valid.length,country);
  assert.equal(stored.rejected,invalid.length,country);
  assert.equal(stored.storedRows,valid.length,country);
  const raw=JSON.parse(await readFile(stored.file!,'utf8'));
  assert.equal(raw.rows.length,valid.length,country);
  assert.ok(raw.rows.every((record:typeof base)=>isEditorialObservationAllowed(record)),country);
  const name=country+'-'+day+'-'+createHash('sha256').update(input).digest('hex')+'.json';
  const historical=join(directory,name);
  await writeFile(historical,input,{mode:0o600});
  const replay=await replayRawObservationBatch(directory,name);
  assert.equal(replay.accepted,valid.length,country);
  assert.equal(replay.rejected,invalid.length,country);
  assert.equal(await readFile(historical,'utf8'),input,country);
 }
}));

test('explicit HTML namespace rejects emerging event attributes before raw storage and replay',()=>withDirectory(async directory=>{
 for(const country of ['sa','eg','sd','so','dj','km']){
  const base=row(country);
  const valid=[
   {...base,extra:{html:{onbeforetoggle:null,onscrollend:null}}},
   {...base,extra:{html:{style:'color: red'}}},
   {...base,extra:{metadata:{onbeforetoggle:'ready',onboarding:'new readers'}}},
  ];
  const invalid=[
   ...['onbeforetoggle','onauxclick','onscrollend','onsecuritypolicyviolation','onpointerrawupdate'].map(key=>({...base,extra:{html:{[key]:'ready'}}})),
   {...base,extra:{html:{_attributes:{onbeforetoggle:'ready'}}}},
   {...base,extra:{html:{'@_onscrollend':'ready'}}},
   {...base,extra:{'html:onscrollend':'ready'}},
  ];
  for(const item of valid)assert.equal(isEditorialObservationAllowed(item),true,country+' '+JSON.stringify(item));
  for(const item of invalid)assert.equal(isEditorialObservationAllowed(item),false,country+' '+JSON.stringify(item));
  const input=batch(country,[...valid,...invalid]);
  const stored=await persistRawObservationBatch(directory,input);
  assert.equal(stored.accepted,valid.length,country);
  assert.equal(stored.rejected,invalid.length,country);
  assert.equal(stored.storedRows,valid.length,country);
  const raw=JSON.parse(await readFile(stored.file!,'utf8'));
  assert.equal(raw.rows.length,valid.length,country);
  assert.ok(raw.rows.every((record:typeof base)=>isEditorialObservationAllowed(record)),country);
  const historical=join(directory,country+'-'+day+'-'+createHash('sha256').update(input).digest('hex')+'.json');
  await writeFile(historical,input,{mode:0o600});
  const replay=await replayRawObservationBatch(directory,historical.split('/').at(-1)!);
  assert.equal(replay.accepted,valid.length,country);
  assert.equal(replay.rejected,invalid.length,country);
  assert.equal(await readFile(historical,'utf8'),input,country);
 }
}));

test('HTML element wrappers retain attribute screening before raw persistence and replay',()=>withDirectory(async directory=>{
 for(const country of ['sa','eg','sd','so','dj','km']){
  const base=row(country);
  const valid=[
   {...base,extra:{html:{img:{onbeforetoggle:null,alt:'Market photo'}}}},
   {...base,extra:{html:{div:{style:'color: red'}}}},
   {...base,extra:{html:{metadata:{onboarding:'new readers',onbeforetoggle:'ready'}}}},
   {...base,extra:{metadata:{img:{onbeforetoggle:'ready'}}}},
  ];
  const invalid=[
   {...base,extra:{html:{img:{onbeforetoggle:'ready'}}}},
   {...base,extra:{html:{video:{_attributes:{onscrollend:'ready'}}}}},
   {...base,extra:{'html:button':{onauxclick:'ready'}}},
   {...base,extra:{html:{form:{action:'/relative-action'}}}},
  ];
  for(const item of valid)assert.equal(isEditorialObservationAllowed(item),true,country+' '+JSON.stringify(item));
  for(const item of invalid)assert.equal(isEditorialObservationAllowed(item),false,country+' '+JSON.stringify(item));
  const input=batch(country,[...valid,...invalid]);
  const stored=await persistRawObservationBatch(directory,input);
  assert.equal(stored.accepted,valid.length,country);
  assert.equal(stored.rejected,invalid.length,country);
  assert.equal(stored.storedRows,valid.length,country);
  const raw=JSON.parse(await readFile(stored.file!,'utf8'));
  assert.equal(raw.rows.length,valid.length,country);
  assert.ok(raw.rows.every((record:typeof base)=>isEditorialObservationAllowed(record)),country);
  const name=country+'-'+day+'-'+createHash('sha256').update(input).digest('hex')+'.json';
  const historical=join(directory,name);
  await writeFile(historical,input,{mode:0o600});
  const replay=await replayRawObservationBatch(directory,name);
  assert.equal(replay.accepted,valid.length,country);
  assert.equal(replay.rejected,invalid.length,country);
  assert.equal(await readFile(historical,'utf8'),input,country);
 }
}));

test('parsed executable HTML elements cannot bypass the markup policy during persistence or replay',()=>withDirectory(async directory=>{
 for(const country of ['sa','eg','sd','so','dj','km']){
  const base=row(country);
  const valid=[
   {...base,extra:{html:{script:null}}},
   {...base,extra:{metadata:{script:'market report',frame:'weekly summary'}}},
   {...base,extra:{html:{section:{title:'Market report'}}}},
   {...base,extra:{html:{svg:{g:'Market illustration'}}}},
  ];
  const invalid=[
   {...base,extra:{html:{script:'market report'}}},
   {...base,extra:{'html:iframe':{src:'https://example.com/frame'}}},
   {...base,extra:{html:{object:{data:'https://example.com/file'}}}},
   {...base,extra:{html:{base:{href:'https://example.com/'}}}},
   {...base,extra:{html:{svg:{animate:'ready'}}}},
   {...base,extra:{html:{section:{onbeforetoggle:'ready'}}}},
   {...base,extra:{'html:embed':''}},
  ];
  for(const item of valid)assert.equal(isEditorialObservationAllowed(item),true,country+' '+JSON.stringify(item));
  for(const item of invalid)assert.equal(isEditorialObservationAllowed(item),false,country+' '+JSON.stringify(item));
  const input=batch(country,[...valid,...invalid]);
  const stored=await persistRawObservationBatch(directory,input);
  assert.equal(stored.accepted,valid.length,country);
  assert.equal(stored.rejected,invalid.length,country);
  assert.equal(stored.storedRows,valid.length,country);
  const raw=JSON.parse(await readFile(stored.file!,'utf8'));
  assert.equal(raw.rows.length,valid.length,country);
  const name=country+'-'+day+'-'+createHash('sha256').update(input).digest('hex')+'.json';
  const historical=join(directory,name);
  await writeFile(historical,input,{mode:0o600});
  const replay=await replayRawObservationBatch(directory,name);
  assert.equal(replay.accepted,valid.length,country);
  assert.equal(replay.rejected,invalid.length,country);
  assert.equal(await readFile(historical,'utf8'),input,country);
 }
}));

test('parsed HTML meta and link elements obey the same admission gate as markup',()=>withDirectory(async directory=>{
 for(const country of ['sa','eg','sd','so','dj','km']){
  const base=row(country);
  const valid=[
   {...base,extra:{html:{meta:null,link:null}}},
   {...base,extra:{metadata:{meta:'market report',link:'https://example.com/news'}}},
   {...base,extra:{html:{a:{href:'https://example.com/news'}}}},
   {...base,extra:{html:{div:{style:'color: red'}}}},
  ];
  const invalid=[
   {...base,extra:{html:{meta:{name:'description',content:'Market report'}}}},
   {...base,extra:{'html:meta':''}},
   {...base,extra:{html:{head:{meta:{name:'description',content:'Market report'}}}}},
   {...base,extra:{html:{link:{href:'https://example.com/style.css',rel:'stylesheet'}}}},
   {...base,extra:{'html:link':'https://example.com/style.css'}},
   {...base,extra:{html:{head:{link:{href:'https://example.com/style.css'}}}}},
  ];
  for(const item of valid)assert.equal(isEditorialObservationAllowed(item),true,country+' '+JSON.stringify(item));
  for(const item of invalid)assert.equal(isEditorialObservationAllowed(item),false,country+' '+JSON.stringify(item));
  const input=batch(country,[...valid,...invalid]);
  const stored=await persistRawObservationBatch(directory,input);
  assert.equal(stored.accepted,valid.length,country);
  assert.equal(stored.rejected,invalid.length,country);
  assert.equal(stored.storedRows,valid.length,country);
  const raw=JSON.parse(await readFile(stored.file!,'utf8'));
  assert.equal(raw.rows.length,valid.length,country);
  const name=country+'-'+day+'-'+createHash('sha256').update(input).digest('hex')+'.json';
  const historical=join(directory,name);
  await writeFile(historical,input,{mode:0o600});
  const replay=await replayRawObservationBatch(directory,name);
  assert.equal(replay.accepted,valid.length,country);
  assert.equal(replay.rejected,invalid.length,country);
  assert.equal(await readFile(historical,'utf8'),input,country);
 }
}));

test('SVG mutation variants cannot bypass raw admission as markup or parsed HTML',()=>withDirectory(async directory=>{
 for(const country of ['sa','eg','sd','so','dj','km']){
  const base=row(country);
  const valid=[
   {...base,description:'<svg><path d="M0 0 L5 5"/></svg> تقرير الأسواق'},
   {...base,extra:{metadata:{animateMotion:'market report',discard:'weekly review'}}},
   {...base,extra:{html:{svg:{g:'Market illustration'}}}},
   {...base,extra:{'html:animateMotion':null}},
  ];
  const invalid=['animateMotion','animateTransform','animateColor','discard'].flatMap(tag=>[
   {...base,description:'<svg><'+tag+'/></svg> تقرير الأسواق'},
   {...base,extra:{html:{svg:{[tag]:'ready'}}}},
   {...base,extra:{['html:'+tag]:''}},
  ]);
  for(const item of valid)assert.equal(isEditorialObservationAllowed(item),true,country+' '+JSON.stringify(item));
  for(const item of invalid)assert.equal(isEditorialObservationAllowed(item),false,country+' '+JSON.stringify(item));
  const input=batch(country,[...valid,...invalid]);
  const stored=await persistRawObservationBatch(directory,input);
  assert.equal(stored.accepted,valid.length,country);
  assert.equal(stored.rejected,invalid.length,country);
  assert.equal(stored.storedRows,valid.length,country);
  // Raw spool canonicalizes row order; verify the exact admitted set instead.
  const raw=JSON.parse(await readFile(stored.file!,'utf8'));
  assert.equal(raw.rows.length,valid.length,country);
  for(const expected of valid)assert.ok(raw.rows.some((record:unknown)=>isDeepStrictEqual(record,expected)),country);
  const name=country+'-'+day+'-'+createHash('sha256').update(input).digest('hex')+'.json';
  const historical=join(directory,name);
  await writeFile(historical,input,{mode:0o600});
  const replay=await replayRawObservationBatch(directory,name);
  assert.equal(replay.accepted,valid.length,country);
  assert.equal(replay.rejected,invalid.length,country);
  assert.equal(await readFile(historical,'utf8'),input,country);
 }
}));


test('inline XML Base cannot bypass raw observation admission or historical replay in six countries',()=>withDirectory(async directory=>{
 for(const country of ['sa','eg','sd','so','dj','km']){
  const clean={...row(country),description:'<svg xml:base="https://news.example.com/section/"><g>الأسواق المحلية</g></svg>'};
  const quoted={...row(country),description:'<span title=\'xml:base="/relative"\'>الأسواق المحلية</span>'};
  const blocked=['/relative','//news.example.com/path','http://news.example.com/path','https://localhost/path','javascript:void(0)'].map(base=>({...row(country),description:'<svg xml:base="'+base+'"><g>الأسواق المحلية</g></svg>'}));
  const missing={...row(country),description:'<svg xml:base><g>الأسواق المحلية</g></svg>'};
  const bad=[...blocked,missing];
  assert.equal(isEditorialObservationAllowed(clean),true);
  assert.equal(isEditorialObservationAllowed(quoted),true);
  for(const observation of bad)assert.equal(isEditorialObservationAllowed(observation),false,observation.description);
  const stored=await persistRawObservationBatch(directory,batch(country,[clean,quoted,...bad]));
  assert.equal(stored.accepted,2);
  assert.equal(stored.rejected,bad.length);
  const raw=JSON.parse(await readFile(stored.file!,'utf8'));
  assert.equal(raw.rows.length,2);
  assert.ok(raw.rows.every((observation:typeof clean)=>[clean.description,quoted.description].includes(observation.description)));
  const historical=batch(country,[clean,...bad]);
  const digest=createHash('sha256').update(historical).digest('hex');
  const name=country+'-'+day+'-'+digest+'.json';
  await writeFile(join(directory,name),historical,{mode:0o600});
  const replay=await replayRawObservationBatch(directory,name);
  assert.equal(replay.accepted,1);
  assert.equal(replay.rejected,bad.length);
  assert.equal(replay.snapshot.terms.length,1);
  assert.equal(await readFile(join(directory,name),'utf8'),historical);
 }
}));


test('namespace-grouped XML Base is screened before raw storage and historical replay',()=>withDirectory(async directory=>{
 const safe='https://news.example.com/section/';
 for(const country of ['sa','eg','sd','so','dj','km']){
  const clean=row(country);
  const wrappers=[
   (base:unknown)=>({xml:{base}}),
   (base:unknown)=>({xml:{'@_base':base}}),
   (base:unknown)=>({xml:{$:{base}}}),
   (base:unknown)=>({xml:{_attributes:{base}}})
  ];
  const valid=[...wrappers.map(wrap=>({...clean,extra:wrap(safe)})),
   {...clean,extra:{base:'Market base'}}];
  const invalid=wrappers.flatMap(wrap=>['/relative','//news.example.com/path',
   'http://news.example.com/path','https://localhost/path',
   'https://onlyfans.com/path',false,{url:safe}].map(base=>({...clean,extra:wrap(base)})));
  for(const item of valid)assert.equal(isEditorialObservationAllowed(item),true,country+' '+JSON.stringify(item));
  for(const item of invalid)assert.equal(isEditorialObservationAllowed(item),false,country+' '+JSON.stringify(item));
  const input=batch(country,[...valid,...invalid]);
  const stored=await persistRawObservationBatch(directory,input);
  assert.equal(stored.accepted,valid.length,country);
  assert.equal(stored.rejected,invalid.length,country);
  const raw=JSON.parse(await readFile(stored.file!,'utf8'));
  assert.equal(raw.rows.length,valid.length,country);
  for(const expected of valid)assert.ok(raw.rows.some((record:unknown)=>isDeepStrictEqual(record,expected)),country);
  const name=country+'-'+day+'-'+createHash('sha256').update(input).digest('hex')+'.json';
  await writeFile(join(directory,name),input,{mode:0o600});
  const replay=await replayRawObservationBatch(directory,name);
  assert.equal(replay.accepted,valid.length,country);
  assert.equal(replay.rejected,invalid.length,country);
  assert.equal(await readFile(join(directory,name),'utf8'),input,country);
 }
}));


test('raw ingest does not acknowledge a persistently aliased batch in six countries',()=>withDirectory(async directory=>{
 for(const country of ['sa','eg','sd','so','dj','km']){
  const input=batch(country,[row(country)]);
  const stored=await persistRawObservationBatch(directory,input);
  const original=await readFile(stored.file!);
  const alias=join(directory,country+'-alias.json');
  await link(stored.file!,alias);
  await assert.rejects(persistRawObservationBatch(directory,input),/raw_spool_digest_conflict/);
  assert.deepEqual(await readFile(stored.file!),original);
  assert.deepEqual(await readFile(alias),original);
  assert.equal((await lstat(stored.file!)).nlink,2);
  await unlink(alias);
  assert.equal((await persistRawObservationBatch(directory,input)).status,'unchanged');
  assert.equal((await replayRawObservationBatch(directory,stored.file!.split('/').pop()!)).accepted,1);
 }
 assert.equal((await readdir(directory)).length,6);
}));

test('retry rechecks permissions after syncing existing matching bytes',t=>withDirectory(async directory=>{
 const input=batch('sd',[row('sd')]);
 const stored=await persistRawObservationBatch(directory,input);
 const before=await readFile(stored.file!);
 const probe=await open(stored.file!,'r');
 const prototype=Object.getPrototypeOf(probe);
 const originalSync=prototype.sync;
 await probe.close();
 t.mock.method(prototype,'sync',async function(this:FileHandle){
  await originalSync.call(this);
  const stat=await this.stat();
  if(stat.isFile()&&stat.ino===(await lstat(stored.file!)).ino)await chmod(stored.file!,0o644);
 });
 await assert.rejects(persistRawObservationBatch(directory,input),/raw_spool_digest_conflict/);
 assert.deepEqual(await readFile(stored.file!),before);
 assert.equal((await readdir(directory)).length,1);
}));

test('raw retry refuses same-size rewrites and replaced pathnames during sync in six countries',t=>withDirectory(async directory=>{
 const probe=await open(join(directory,'probe'),'wx',0o600);
 const prototype=Object.getPrototypeOf(probe);
 const originalSync=prototype.sync;
 await probe.close();
 await unlink(join(directory,'probe'));
 let target:{file:string;dev:number;ino:number;kind:'rewrite'|'rename';corrupt:Buffer}|null=null;
 t.mock.method(prototype,'sync',async function(this:FileHandle){
  await originalSync.call(this);
  const info=await this.stat();
  const current=target;
  if(!current||!info.isFile()||info.dev!==current.dev||info.ino!==current.ino)return;
  target=null;
  if(current.kind==='rename'){
   await rename(current.file,current.file+'.original');
   await writeFile(current.file,current.corrupt,{mode:0o600});
  }else{
   await writeFile(current.file,current.corrupt);
   // Ensure a deterministic timestamp difference on coarse filesystems too.
   await utimes(current.file,100,100);
  }
 });
 for(const country of ['sa','eg','sd','so','dj','km']){
  for(const kind of ['rewrite','rename'] as const){
   const input=batch(country,[{...row(country),term:'أخبار الأسواق المحلية '+kind}]);
   const stored=await persistRawObservationBatch(directory,input);
   const file=stored.file!;
   const original=await readFile(file);
   const corrupt=Buffer.alloc(original.length,120);
   const stat=await lstat(file);
   target={file,dev:stat.dev,ino:stat.ino,kind,corrupt};
   await assert.rejects(persistRawObservationBatch(directory,input),/raw_spool_digest_conflict/,country+' '+kind);
   assert.equal(target,null);
   assert.deepEqual(await readFile(file),corrupt);
   if(kind==='rename')assert.deepEqual(await readFile(file+'.original'),original);
   await assert.rejects(persistRawObservationBatch(directory,input),/raw_spool_digest_conflict/);
  }
 }
 assert.equal((await readdir(directory)).length,18);
 assert.equal((await readdir(directory)).some(name=>name.startsWith('.raw-')),false);
}));
