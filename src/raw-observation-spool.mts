/** Explicitly invoked external-worker raw spool. Never called by Netlify or WordPress.
 * The caller supplies a trusted persistent directory; an ephemeral runtime is not a durable store.
 * Only JSON observations admitted by the same snapshot gate may reach disk.
 */
import {createHash,randomUUID} from 'node:crypto';
import {link,lstat,open,unlink} from 'node:fs/promises';
import {constants} from 'node:fs';
import {setTimeout as delay} from 'node:timers/promises';
import {isAbsolute,join,resolve} from 'node:path';
import {makeTrendSnapshot,type TrendRecord} from './trends.mts';

export const RAW_OBSERVATION_MAX_BYTES=100000;
// Shared with offline replay: canonical numeric serialization can expand input.
export const RAW_OBSERVATION_MAX_STORED_BYTES=RAW_OBSERVATION_MAX_BYTES*3;
const MAX_ROWS=200;

import {parseUnambiguousJson as parseUnambiguousRawJson} from './unambiguous-json.mts';
export {parseUnambiguousRawJson};

/** Enforce the private-directory contract at the library boundary too.
 * Normalize trailing separators before lstat so a directory symlink cannot
 * be followed implicitly. The worker and ancestor directories remain trusted.
 */
export async function requirePrivateRawDirectory(directory:string):Promise<string>{
 if(!isAbsolute(directory))throw new Error('invalid_directory');
 const normalized=resolve(directory);
 const info=await lstat(normalized).catch(()=>null);
 if(!info||!info.isDirectory()||info.isSymbolicLink()||(info.mode&0o077)!==0)throw new Error('invalid_directory');
 return normalized;
}

// Input is parsed JSON, not live provider objects with getters or toJSON methods.
// Stable ordering makes retries and reordered observations share a single file.
function canonicalJson(value:unknown):string {
 if(Array.isArray(value))return '['+value.map(canonicalJson).join(',')+']';
 if(value!==null&&typeof value==='object'){
  const object=value as Record<string,unknown>;
  return '{'+Object.keys(object).sort().map(key=>JSON.stringify(key)+':'+canonicalJson(object[key])).join(',')+'}';
 }
 return JSON.stringify(value);
}

// Retry verification must not follow symlinks, block on a FIFO, or allocate
// memory according to the size of an unexpected existing file.
async function matchesStoredBatch(file:string,body:string):Promise<boolean>{
 const expected=Buffer.from(body,'utf8');
 const handle=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
  .catch(error=>{
   if(['ELOOP','ENOENT','ENOTDIR'].includes((error as NodeJS.ErrnoException).code??''))return null;
   throw error;
  });
 if(!handle)return false;
 try{
  let info=await handle.stat();
  // The writer briefly links its exclusive temporary file to the final name.
  // Allow that bounded handoff, but never acknowledge a persistently aliased batch.
  for(let attempt=0;info.nlink>1&&attempt<5;attempt++){
   if(!info.isFile()||(info.mode&0o077)!==0||info.size!==expected.length)return false;
   await delay(10);
   info=await handle.stat();
  }
  if(!info.isFile()||info.nlink!==1||(info.mode&0o077)!==0||info.size!==expected.length)return false;
  const actual=Buffer.alloc(expected.length+1);
  let offset=0;
  while(offset<actual.length){
   const {bytesRead}=await handle.read(actual,offset,actual.length-offset,offset);
   if(bytesRead===0)break;
   offset+=bytesRead;
  }
  const matches=offset===expected.length&&actual.subarray(0,offset).equals(expected);
  if(!matches)return false;
  // An existing matching file must itself be durable before acknowledging a retry.
  await handle.sync();
  const after=await handle.stat();
  // A same-size rewrite or a renamed file must not receive a successful
  // retry acknowledgement merely because the opened descriptor is still valid.
  const unchanged=(stat:typeof info)=>stat.isFile()&&stat.nlink===1&&
   (stat.mode&0o077)===0&&stat.size===expected.length&&stat.dev===info.dev&&
   stat.ino===info.ino&&stat.mtimeMs===info.mtimeMs&&stat.ctimeMs===info.ctimeMs;
  if(!unchanged(after))return false;
  const named=await lstat(file).catch(error=>{
   if(['ENOENT','ENOTDIR'].includes((error as NodeJS.ErrnoException).code??''))return null;
   throw error;
  });
  return named!==null&&unchanged(named);
 }finally{await handle.close();}
}

/** accepted counts admitted input rows, storedRows counts distinct rows in the file. */
export type RawSpoolResult={status:'empty'|'stored'|'unchanged';accepted:number;rejected:number;storedRows:number;duplicates:number;digest:string|null;file:string|null};

/** Store one bounded country/day batch without overwriting or deleting earlier batches.
 * No automatic scheduling, cloud calls, raw request logging or production side effects.
 * Rejected rows are never serialized into a file (including temporary files).
 */
export async function persistRawObservationBatch(directory:string,inputJson:string):Promise<RawSpoolResult>{
 if(Buffer.byteLength(inputJson,'utf8')>RAW_OBSERVATION_MAX_BYTES)throw new Error('payload_too_large');
 directory=await requirePrivateRawDirectory(directory);
 const input=parseUnambiguousRawJson(inputJson,'invalid_batch') as {country?:unknown;day?:unknown;rows?:unknown};
 if(!input||typeof input!=='object'||Array.isArray(input)||
    typeof input.country!=='string'||typeof input.day!=='string'||
    !Array.isArray(input.rows)||input.rows.length>MAX_ROWS)throw new Error('invalid_batch');
 const {country,day,rows}=input;
 // Validate the partition even for an empty input. Reuse the full admission
 // path per row, so wrong dates, malformed sources and blocked metadata
 // cannot enter the raw spool merely because their labels look acceptable.
 makeTrendSnapshot(country,day,[]);
 const admitted:string[]=[];
 let rejected=0;
 for(const row of rows){
  if(makeTrendSnapshot(country,day,[row as TrendRecord]).terms.length===0){rejected++;continue;}
  admitted.push(canonicalJson(row));
 }
 if(admitted.length===0)return {status:'empty',accepted:0,rejected,storedRows:0,duplicates:0,digest:null,file:null};
 const uniqueRows=[...new Set(admitted)].sort();
 const storedRows=uniqueRows.length;
 const duplicates=admitted.length-storedRows;
 const body='{"country":'+JSON.stringify(country)+',"day":'+JSON.stringify(day)+',"rows":['+uniqueRows.join(',')+']}\n';
 // Reject an expanded batch before opening any file. The collector can retry
 // with smaller batches; never acknowledge a file that replay cannot read.
 if(Buffer.byteLength(body,'utf8')>RAW_OBSERVATION_MAX_STORED_BYTES)throw new Error('payload_too_large');
 const digest=createHash('sha256').update(body).digest('hex');
 const file=join(directory,country+'-'+day+'-'+digest+'.json');
 // Avoid a second temporary write for a verified retry. This also permits
 // an idempotent acknowledgement when a new write would fail for lack of space.
 let status:'stored'|'unchanged'='stored';
 if(await matchesStoredBatch(file,body))status='unchanged';
 else{
  const temp=join(directory,'.raw-'+randomUUID()+'.tmp');
  // Exclusive temporary file and same-directory hard link: no partial final
  // file is visible, and concurrent retries cannot replace an existing batch.
  const handle=await open(temp,'wx',0o600);
  try{
   try{await handle.writeFile(body,'utf8');await handle.sync();}
   finally{await handle.close();}
   try{await link(temp,file);}
   catch(error){
    if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;
    if(!await matchesStoredBatch(file,body))throw new Error('raw_spool_digest_conflict');
    status='unchanged';
   }
  }finally{await unlink(temp);}
 }
 // File sync alone does not make the directory entry durable. Acknowledge
 // only after syncing the containing directory, including successful retries.
 // If this fails, the final file may already exist; a retry verifies it
 // instead of overwriting it. The external worker must use a filesystem
 // that supports directory fsync (the existing spool targets Linux).
 const directoryHandle=await open(directory,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);
 try{await directoryHandle.sync();}finally{await directoryHandle.close();}
 return {status,accepted:admitted.length,rejected,storedRows,duplicates,digest,file};
}
