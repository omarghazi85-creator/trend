import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,writeFile,readFile,readdir,chmod,rm,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';

const day='2026-12-04';
const row={country:'dj',term:'أخبار الأسواق المحلية',source:'google',observedAt:day+'T09:00:00Z',sourceUrl:'https://example.com/news',mediaUrl:'https://example.com/image.jpg'};
const run=(directory:string,filename:string)=>spawnSync(process.execPath,['--experimental-strip-types','scripts/raw-observation-replay.mts',directory,filename],{encoding:'utf8',timeout:5000});
async function withDirectory(fn:(directory:string)=>Promise<void>){
 const directory=await mkdtemp(join(tmpdir(),'atn-replay-cli-'));
 try{await fn(directory);}finally{await rm(directory,{recursive:true,force:true});}
}
async function fixture(directory:string,body:string){
 const digest=createHash('sha256').update(body).digest('hex');
 const name='dj-'+day+'-'+digest+'.json';
 await writeFile(join(directory,name),body,{mode:0o600});
 return name;
}
test('offline replay CLI emits only admitted snapshot, never raw rejected metadata or source file paths',()=>withDirectory(async directory=>{
 const body=JSON.stringify({country:'dj',day,rows:[row,{...row,description:'OnlyFans'}]});
 const name=await fixture(directory,body);
 const result=run(directory,name);
 assert.equal(result.status,0,result.stderr);
 const parsed=JSON.parse(result.stdout);
 assert.equal(parsed.accepted,1);assert.equal(parsed.rejected,1);
 assert.equal(parsed.snapshot.country,'dj');assert.equal(parsed.snapshot.terms[0].term,row.term);
 assert.equal(result.stdout.includes('OnlyFans'),false);assert.equal(result.stdout.includes(directory),false);
 assert.equal(await readFile(join(directory,name),'utf8'),body);
 assert.deepEqual(await readdir(directory),[name]);
}));
test('offline replay CLI refuses nonprivate spool, symlink directory and traversal without disclosing paths',()=>withDirectory(async directory=>{
 const name=await fixture(directory,JSON.stringify({country:'dj',day,rows:[row]}));
 await chmod(directory,0o755);
 const nonprivate=run(directory,name);
 assert.equal(nonprivate.status,1);assert.equal(nonprivate.stdout,'');
 assert.deepEqual(JSON.parse(nonprivate.stderr.trim().split('\n').at(-1)!),{error:'invalid_directory'});
 await chmod(directory,0o700);
 const alias=join(directory,'alias');await symlink(directory,alias);
 const linked=run(alias,name);assert.equal(linked.status,1);assert.equal(linked.stdout,'');
 const traversed=run(directory,'../'+name);assert.equal(traversed.status,1);assert.equal(traversed.stdout,'');
 assert.equal(traversed.stderr.includes(directory),false);
}));
test('offline replay CLI never emits a partial snapshot for a tampered or malformed batch',()=>withDirectory(async directory=>{
 const name=await fixture(directory,JSON.stringify({country:'dj',day,rows:[row]}));
 await writeFile(join(directory,name),'sensitive corrupt payload');
 const tampered=run(directory,name);
 assert.equal(tampered.status,1);assert.equal(tampered.stdout,'');
 assert.deepEqual(JSON.parse(tampered.stderr.trim().split('\n').at(-1)!),{error:'raw_batch_digest_mismatch'});
 const malformed=await fixture(directory,'sensitive malformed payload');
 const invalid=run(directory,malformed);assert.equal(invalid.status,1);assert.equal(invalid.stdout,'');
 assert.equal(invalid.stderr.includes('sensitive'),false);
}));

test('offline replay CLI rejects exposed file permissions without leaking paths or observations',()=>withDirectory(async directory=>{
 const name=await fixture(directory,JSON.stringify({country:'dj',day,rows:[row]}));
 await chmod(join(directory,name),0o644);
 const denied=run(directory,name);
 assert.equal(denied.status,1);assert.equal(denied.stdout,'');
 assert.deepEqual(JSON.parse(denied.stderr.trim().split('\\n').at(-1)!),{error:'invalid_raw_batch_permissions'});
 assert.equal(denied.stderr.includes(directory),false);
 await chmod(join(directory,name),0o600);
 assert.equal(run(directory,name).status,0);
}));

test('offline replay CLI uses the same normalized private-directory check as ingest',()=>withDirectory(async root=>{
 const name=await fixture(root,JSON.stringify({country:'dj',day,rows:[row]}));
 const alias=join(root,'alias');await symlink(root,alias,'dir');
 for(const dest of [alias+'/',join(root,'missing')]){
  const result=run(dest,name);assert.equal(result.status,1);assert.equal(result.stdout,'');
  assert.deepEqual(JSON.parse(result.stderr.trim().split('\n').at(-1)!),{error:'invalid_directory'});
  assert.equal(result.stderr.includes(root),false);
 }
 assert.equal(run(root+'/',name).status,0);
}));
