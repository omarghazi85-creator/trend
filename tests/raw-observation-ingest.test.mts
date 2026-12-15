import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp,readdir,readFile,rm,mkdir,chmod,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {RAW_OBSERVATION_MAX_BYTES} from '../src/raw-observation-spool.mts';

const script=fileURLToPath(new URL('../scripts/raw-observation-ingest.mts',import.meta.url));
const day='2026-12-04';
const run=(directory:string,input:string|Buffer)=>spawnSync(process.execPath,['--experimental-strip-types','--disable-warning=ExperimentalWarning',script,directory],{input,encoding:'utf8',timeout:10000});
const row=(country:string)=>({country,term:'أخبار الأسواق المحلية',source:'google',observedAt:day+'T09:00:00Z',sourceUrl:'https://example.com/news',mediaUrl:'https://example.com/image.jpg'});
async function withDirectory(fn:(directory:string)=>Promise<void>){
 const directory=await mkdtemp(join(tmpdir(),'atn-ingest-'));
 try{await fn(directory);}finally{await rm(directory,{recursive:true,force:true});}
}

test('explicit external collector handoff filters before persistence and returns only counts and digest',()=>withDirectory(async directory=>{
 for(const country of ['sa','eg','sd','so','dj','km']){
  const clean=row(country),input=JSON.stringify({country,day,rows:[clean,{...clean,description:'OnlyFans'},Object.fromEntries(Object.entries(clean).reverse())]});
  const first=run(directory,input);
  assert.equal(first.status,0,first.stderr);
  const result=JSON.parse(first.stdout);
  assert.deepEqual(Object.keys(result).sort(),['accepted','digest','duplicates','rejected','status','storedRows']);
  assert.equal(result.status,'stored');assert.equal(result.accepted,2);assert.equal(result.rejected,1);
  assert.equal(result.storedRows,1);assert.equal(result.duplicates,1);
  assert.match(result.digest,/^[0-9a-f]{64}$/);
  const file=join(directory,country+'-'+day+'-'+result.digest+'.json');
  assert.deepEqual(JSON.parse(await readFile(file,'utf8')),{country,day,rows:[clean]});
  const retry=run(directory,JSON.stringify({country,day,rows:[clean,{...clean,description:'OnlyFans'}]}));
  assert.equal(retry.status,0,retry.stderr);
  assert.deepEqual(JSON.parse(retry.stdout),{...result,status:'unchanged',accepted:1,duplicates:0});
  assert.equal(first.stdout.includes(directory),false);
  assert.equal(first.stdout.includes('OnlyFans'),false);
 }
 assert.equal((await readdir(directory)).length,6);
}));

test('external handoff rejects oversized, malformed and invalid UTF-8 input without writing or echoing payload',()=>withDirectory(async directory=>{
 const marker='private-provider-payload';
 const malformed='{'+marker;
 const tooLarge=' '.repeat(RAW_OBSERVATION_MAX_BYTES+1);
 // JSON.parse would accept a replacement character inside a string if UTF-8 decoding were not fatal.
 const invalidUtf8=Buffer.concat([Buffer.from(JSON.stringify({country:'sd',day,rows:[{...row('sd'),description:'MARKER'}]}).split('MARKER')[0]),Buffer.from([0xff]),Buffer.from(JSON.stringify({country:'sd',day,rows:[{...row('sd'),description:'MARKER'}]}).split('MARKER')[1])]);
 // Malformed grammar and duplicate decoded keys share the parser's fixed
 // invalid_batch code. UTF-8 decoding errors remain a separate generic failure.
 const duplicate='{"country":"sd","co\\u0075ntry":"'+marker+'","day":"'+day+'","rows":[]}';
 const invalidShape=JSON.stringify({country:'sd',day,rows:marker});
 for(const [input,expected] of [[malformed,'invalid_batch'],[duplicate,'invalid_batch'],[invalidShape,'invalid_batch'],[tooLarge,'payload_too_large'],[invalidUtf8,'raw_ingest_failed']] as const){
  const result=run(directory,input);
  assert.equal(result.status,1,result.stderr);
  assert.equal(result.stdout,'');
  assert.deepEqual(JSON.parse(result.stderr),{error:expected});
  assert.equal(result.stderr.includes(marker),false);
  assert.equal(result.stderr.includes(directory),false);
  assert.deepEqual(await readdir(directory),[]);
 }
 assert.deepEqual(await readdir(directory),[]);
}));

test('external handoff rejects public and symbolic-link spool directories before writing',()=>withDirectory(async directory=>{
 const publicDir=join(directory,'public');
 const privateDir=join(directory,'private');
 const alias=join(directory,'alias');
 await mkdir(publicDir,{mode:0o700});
 await chmod(publicDir,0o755);
 await mkdir(privateDir,{mode:0o700});
 await symlink(privateDir,alias,'dir');
 const input=JSON.stringify({country:'dj',day,rows:[row('dj')]});
 for(const dest of [publicDir,alias]){
  const result=run(dest,input);
  assert.equal(result.status,1,result.stderr);
  assert.equal(result.stdout,'');
  assert.deepEqual(JSON.parse(result.stderr),{error:'invalid_directory'});
 }
 assert.deepEqual(await readdir(publicDir),[]);
 assert.deepEqual(await readdir(privateDir),[]);
 const admitted=run(privateDir,input);
 assert.equal(admitted.status,0,admitted.stderr);
 assert.equal(JSON.parse(admitted.stdout).status,'stored');
 assert.equal((await readdir(privateDir)).length,1);
}));

test('external ingest rejects missing or trailing-slash symbolic directories before consuming oversized input',()=>withDirectory(async root=>{
 const target=join(root,'private');const alias=join(root,'alias');
 await mkdir(target,{mode:0o700});await symlink(target,alias,'dir');
 for(const dest of [alias+'/',join(root,'missing')]){
  const result=run(dest,' '.repeat(RAW_OBSERVATION_MAX_BYTES+1));
  assert.equal(result.status,1,result.stderr);assert.equal(result.stdout,'');
  assert.deepEqual(JSON.parse(result.stderr),{error:'invalid_directory'});
 }
 assert.deepEqual(await readdir(target),[]);
}));

test('external handoff reports zero stored rows for a fully rejected batch',()=>withDirectory(async directory=>{
 const country='sd';
 const result=run(directory,JSON.stringify({country,day,rows:[{...row(country),description:'OnlyFans'}]}));
 assert.equal(result.status,0,result.stderr);
 assert.deepEqual(JSON.parse(result.stdout),{status:'empty',accepted:0,rejected:1,storedRows:0,duplicates:0,digest:null});
 assert.deepEqual(await readdir(directory),[]);
}));
