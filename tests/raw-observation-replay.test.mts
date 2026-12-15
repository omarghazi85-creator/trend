import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,readFile,writeFile,rm,symlink,truncate,readdir,mkdir,chmod,link,unlink,open,lstat,rename,utimes,type FileHandle} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,basename} from 'node:path';
import {persistRawObservationBatch} from '../src/raw-observation-spool.mts';
import {replayRawObservationBatch} from '../src/raw-observation-replay.mts';
const day='2026-12-04';
const row=(country:string)=>({country,term:'أخبار الأسواق المحلية',source:'google',observedAt:day+'T09:00:00Z',sourceUrl:'https://example.com/news',mediaUrl:'https://example.com/image.jpg'});
async function withDirectory(fn:(directory:string)=>Promise<void>){
 const directory=await mkdtemp(join(tmpdir(),'atn-replay-'));
 try{await fn(directory);}finally{await rm(directory,{recursive:true,force:true});}
}
async function historical(directory:string,country:string,body:string|Buffer){
 const digest=createHash('sha256').update(body).digest('hex');
 const name=country+'-'+day+'-'+digest+'.json';
 await writeFile(join(directory,name),body,{mode:0o600});
 return name;
}
test('offline raw replay aggregates admitted observations in six countries without touching original files',()=>withDirectory(async directory=>{
 for(const country of ['sa','eg','sd','so','dj','km']){
  const clean=row(country);
  const stored=await persistRawObservationBatch(directory,JSON.stringify({country,day,rows:[clean,{...clean,source:'youtube',score:12}]}));
  const file=stored.file!;
  const before=await readFile(file);
  const result=await replayRawObservationBatch(directory,basename(file));
  assert.equal(result.digest,stored.digest);assert.equal(result.accepted,2);assert.equal(result.rejected,0);
  assert.equal(result.snapshot.country,country);assert.equal(result.snapshot.day,day);
  assert.equal(result.snapshot.terms.length,1);
  assert.deepEqual(result.snapshot.terms[0].sources,['google','youtube']);
  assert.equal(result.snapshot.terms[0].score,12);
  assert.deepEqual(await readFile(file),before);
 }
 assert.equal((await readdir(directory)).length,6);
}));
test('historical raw data is screened again, including nested excluded metadata and mismatched dates',()=>withDirectory(async directory=>{
 const clean=row('sd');
 const body=JSON.stringify({country:'sd',day,rows:[clean,{...clean,description:'OnlyFans'},{...clean,extra:{poster:'https://pornhub.com/image'}},{...clean,country:'eg'},{...clean,observedAt:'2026-12-03T09:00:00Z'}]});
 const name=await historical(directory,'sd',body);
 const result=await replayRawObservationBatch(directory,name);
 assert.equal(result.accepted,1);assert.equal(result.rejected,4);
 assert.equal(result.snapshot.terms.length,1);
 assert.equal(JSON.stringify(result).includes('OnlyFans'),false);
 assert.equal(await readFile(join(directory,name),'utf8'),body);
}));
test('raw replay rejects tampering, mismatched partition and oversized batches',()=>withDirectory(async directory=>{
 const body=JSON.stringify({country:'so',day,rows:[row('so')]});
 const name=await historical(directory,'so',body);
 await writeFile(join(directory,name),body.replace('google','youtub'));
 await assert.rejects(replayRawObservationBatch(directory,name),/raw_batch_digest_mismatch/);
 const mismatch=await historical(directory,'dj',body);
 await assert.rejects(replayRawObservationBatch(directory,mismatch),/invalid_raw_batch/);
 const big=await historical(directory,'so',JSON.stringify({country:'so',day,rows:Array(201).fill(row('so'))}));
 await assert.rejects(replayRawObservationBatch(directory,big),/invalid_raw_batch/);
 await truncate(join(directory,name),400000);
 await assert.rejects(replayRawObservationBatch(directory,name),/invalid_raw_batch_size/);
}));
test('raw replay refuses paths outside the selected spool, symlinks and invalid UTF-8',()=>withDirectory(async directory=>{
 const body=JSON.stringify({country:'km',day,rows:[row('km')]});
 const name=await historical(directory,'km',body);
 await assert.rejects(replayRawObservationBatch(directory,'../'+name),/invalid_raw_batch_path/);
 await assert.rejects(replayRawObservationBatch(directory,name+'\n'),/invalid_raw_batch_path/);
 await assert.rejects(replayRawObservationBatch('.',name),/invalid_raw_batch_path/);
 const alias='km-'+day+'-'+'a'.repeat(64)+'.json';
 await symlink(join(directory,name),join(directory,alias));
 await assert.rejects(replayRawObservationBatch(directory,alias));
 const invalid=await historical(directory,'km',Buffer.from([0xff]));
 await assert.rejects(replayRawObservationBatch(directory,invalid));
 assert.equal(await readFile(join(directory,name),'utf8'),body);
}));

test('direct raw replay refuses nonprivate and symbolic spool directories without modifying originals',()=>withDirectory(async root=>{
 const target=join(root,'private');
 const alias=join(root,'alias');
 await mkdir(target,{mode:0o700});
 const body=JSON.stringify({country:'km',day,rows:[row('km')]});
 const name=await historical(target,'km',body);
 await symlink(target,alias,'dir');
 for(const directory of [alias,alias+'/',join(root,'missing')]){
  await assert.rejects(replayRawObservationBatch(directory,name),/invalid_directory/);
 }
 await chmod(target,0o755);
 await assert.rejects(replayRawObservationBatch(target,name),/invalid_directory/);
 await chmod(target,0o700);
 const result=await replayRawObservationBatch(target+'/',name);
 assert.equal(result.accepted,1);
 assert.equal(await readFile(join(target,name),'utf8'),body);
 assert.deepEqual(await readdir(target),[name]);
}));

test('replay rejects a nonprivate historical file before returning any snapshot',()=>withDirectory(async directory=>{
 const body=JSON.stringify({country:'so',day,rows:[row('so')]});
 const name=await historical(directory,'so',body);
 const file=join(directory,name);
 await chmod(file,0o640);
 await assert.rejects(replayRawObservationBatch(directory,name),/invalid_raw_batch_permissions/);
 assert.equal(await readFile(file,'utf8'),body);
 await chmod(file,0o600);
 assert.equal((await replayRawObservationBatch(directory,name)).accepted,1);
}));


test('ambiguous JSON cannot hide excluded observations behind repeated decoded keys',()=>withDirectory(async directory=>{
 for(const country of ['sa','eg','sd','so','dj','km']){
  const clean=row(country);
  const valid=JSON.stringify({country,day,rows:[clean,{...clean,source:'youtube',extra:{caption:'Market report'}}]});
  const invalid=[
   valid.replace('"country":','"country":"zz","country":'),
   valid.replace('"term":','"term":"OnlyFans","term":'),
   valid.replace('"term":','"term":"OnlyFans","te\\u0072m":'),
   valid.replace('"sourceUrl":','"sourceUrl":"https://onlyfans.com/news","sourceUrl":'),
   valid.replace('"caption":','"caption":"OnlyFans","caption":'),
   valid.replace('"rows":','"rows":[],"rows":')
  ];
  for(const body of invalid){
   // These are syntactically valid JSON and the legacy parser silently
   // discards the earlier value. Never persist an ambiguous envelope.
   assert.equal(JSON.parse(body).country,country);
   await assert.rejects(persistRawObservationBatch(directory,body),/invalid_batch/);
  }
  const before=await readdir(directory);
  assert.equal(before.filter(name=>name.startsWith(country+'-')).length,0);
  for(const body of invalid){
   const name=await historical(directory,country,body);
   await assert.rejects(replayRawObservationBatch(directory,name),/invalid_raw_batch/);
   assert.equal(await readFile(join(directory,name),'utf8'),body);
  }
  const stored=await persistRawObservationBatch(directory,valid);
  assert.equal(stored.accepted,2);
  const replay=await replayRawObservationBatch(directory,basename(stored.file!));
  assert.equal(replay.accepted,2);
  assert.deepEqual(replay.snapshot.terms[0].sources,['google','youtube']);
 }
}));


test('Podcast artwork destinations are screened before raw persistence and on historical replay',()=>withDirectory(async directory=>{
 const safe='https://news.example.com/artwork.jpg';
 const aliases=['itunes:image','itunes_image','itunesImage','@_itunes:image','itunes%3aimage'];
 const valid=[safe,{href:safe},{$:{href:safe}},{_attributes:{href:safe}},null];
 const invalid=['/artwork.jpg','news.example.com/artwork.jpg','http://news.example.com/artwork.jpg',
  'https://onlyfans.com/artwork.jpg','',true,[],{caption:'Market artwork'},
  {href:safe,$:{href:'/relative.jpg'}},[safe,'/relative.jpg']];
 for(const country of ['sa','eg','sd','so','dj','km']){
  const clean=row(country);
  const accepted=[clean,...aliases.flatMap(key=>valid.map(value=>({...clean,extra:{[key]:value}})))];
  const blocked=aliases.flatMap(key=>invalid.map(value=>({...clean,score:999,extra:{[key]:value}})));
  const body=JSON.stringify({country,day,rows:[...accepted,...blocked]});
  const stored=await persistRawObservationBatch(directory,body);
  assert.equal(stored.accepted,accepted.length,country);
  assert.equal(stored.rejected,blocked.length,country);
  const persisted=JSON.parse(await readFile(stored.file!,'utf8'));
  assert.equal(persisted.rows.length,accepted.length,country);
  assert.ok(persisted.rows.every((item:{score?:number})=>item.score!==999));
  const current=await replayRawObservationBatch(directory,basename(stored.file!));
  assert.equal(current.accepted,accepted.length);
  assert.equal(current.rejected,0);
  const name=await historical(directory,country,body);
  const replay=await replayRawObservationBatch(directory,name);
  assert.equal(replay.accepted,accepted.length);
  assert.equal(replay.rejected,blocked.length);
  assert.deepEqual(replay.snapshot,current.snapshot);
  assert.equal(await readFile(join(directory,name),'utf8'),body);
 }
}));


test('raw replay refuses aliased historical batches without changing either path',()=>withDirectory(async root=>{
 const directory=join(root,'private');await mkdir(directory,{mode:0o700});
 for(const country of ['sa','eg','sd','so','dj','km']){
  const body=JSON.stringify({country,day,rows:[row(country)]});
  const name=await historical(directory,country,body);
  const file=join(directory,name),alias=join(root,country+'.json');
  await link(file,alias);
  await assert.rejects(replayRawObservationBatch(directory,name),/invalid_raw_batch_permissions/);
  assert.equal(await readFile(file,'utf8'),body);
  assert.equal(await readFile(alias,'utf8'),body);
  await unlink(alias);
  assert.equal((await replayRawObservationBatch(directory,name)).accepted,1);
 }
}));

test('raw replay refuses concurrent pathname replacement and same-size mutation after reading in six countries',t=>withDirectory(async directory=>{
 const probe=await open(join(directory,'probe'),'wx',0o600);
 const prototype=Object.getPrototypeOf(probe);
 const originalRead=prototype.read;
 await probe.close();
 await unlink(join(directory,'probe'));
 let target:{file:string;dev:number;ino:number;kind:'rewrite'|'replace';body:string}|null=null;
 t.mock.method(prototype,'read',async function(this:FileHandle,...args:unknown[]){
  const result=await originalRead.apply(this,args);
  if(result.bytesRead===0||!target)return result;
  const info=await this.stat();
  const current=target;
  if(info.dev!==current.dev||info.ino!==current.ino)return result;
  target=null;
  if(current.kind==='replace'){
   await rename(current.file,current.file+'.original');
   // Identical contents, but a different inode at the selected pathname.
   await writeFile(current.file,current.body,{mode:0o600});
  }else{
   await writeFile(current.file,current.body.replace('google','youtub'));
   await utimes(current.file,100,100);
  }
  return result;
 });
 for(const country of ['sa','eg','sd','so','dj','km']){
  for(const kind of ['rewrite','replace'] as const){
   const body=JSON.stringify({country,day,rows:[{...row(country),term:'أخبار الأسواق المحلية '+kind}]});
   const name=await historical(directory,country,body);
   const file=join(directory,name);
   const info=await lstat(file);
   target={file,dev:info.dev,ino:info.ino,kind,body};
   await assert.rejects(replayRawObservationBatch(directory,name),/raw_batch_digest_mismatch/,country+' '+kind);
   assert.equal(target,null);
   if(kind==='replace'){
    assert.equal(await readFile(file+'.original','utf8'),body);
    assert.equal(await readFile(file,'utf8'),body);
    assert.equal((await replayRawObservationBatch(directory,name)).accepted,1);
   }else{
    assert.equal(await readFile(file,'utf8'),body.replace('google','youtub'));
    await assert.rejects(replayRawObservationBatch(directory,name),/raw_batch_digest_mismatch/);
   }
  }
 }
 assert.equal((await readdir(directory)).length,18);
}));
