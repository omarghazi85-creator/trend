/** Explicitly invoked external-worker raw spool. Never called by Netlify or WordPress.
 * The caller supplies a trusted persistent directory; an ephemeral runtime is not a durable store.
 * Only JSON observations admitted by the same snapshot gate may reach disk.
 */
import {createHash,randomUUID} from 'node:crypto';
import {link,lstat,open,unlink} from 'node:fs/promises';
import {constants} from 'node:fs';
import {isAbsolute,join,resolve} from 'node:path';
import {makeTrendSnapshot,type TrendRecord} from './trends.mts';

export const RAW_OBSERVATION_MAX_BYTES=100000;
const MAX_ROWS=200;

/** Reject duplicate decoded object keys rather than silently using the last value.
 * JSON.parse first validates the grammar. The bounded input is then scanned
 * without recursion, with an independent key set for each object. */
export function parseUnambiguousRawJson(body:string,errorCode:string):unknown {
 const parsed:unknown=JSON.parse(body);
 const containers:Array<Set<string>|null>=[];
 const tokens=/"(?:\\[\s\S]|[^"\\])*"|[{}\[\]]/gu;
 const colon=/[\t\n\r ]*:/y;
 for(const match of body.matchAll(tokens)){
  const token=match[0];
  if(token==='{')containers.push(new Set());
  else if(token==='[')containers.push(null);
  else if(token==='}'||token===']')containers.pop();
  else {
   const keys=containers[containers.length-1];
   if(!keys)continue;
   colon.lastIndex=match.index!+token.length;
   if(!colon.test(body))continue;
   const key=JSON.parse(token) as string;
   if(keys.has(key))throw new Error(errorCode);
   keys.add(key);
  }
 }
 return parsed;
}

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
  const info=await handle.stat();
  // Do not accept an existing batch whose mode allows other users access.
  if(!info.isFile()||(info.mode&0o077)!==0||info.size!==expected.length)return false;
  const actual=Buffer.alloc(expected.length+1);
  let offset=0;
  while(offset<actual.length){
   const {bytesRead}=await handle.read(actual,offset,actual.length-offset,offset);
   if(bytesRead===0)break;
   offset+=bytesRead;
  }
  return offset===expected.length&&actual.subarray(0,offset).equals(expected);
 }finally{await handle.close();}
}

export type RawSpoolResult={status:'empty'|'stored'|'unchanged';accepted:number;rejected:number;digest:string|null;file:string|null};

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
 if(admitted.length===0)return {status:'empty',accepted:0,rejected,digest:null,file:null};
 const body='{"country":'+JSON.stringify(country)+',"day":'+JSON.stringify(day)+',"rows":['+[...new Set(admitted)].sort().join(',')+']}\n';
 const digest=createHash('sha256').update(body).digest('hex');
 const file=join(directory,country+'-'+day+'-'+digest+'.json');
 const temp=join(directory,'.raw-'+randomUUID()+'.tmp');
 // Exclusive temporary file and same-directory hard link: no partial final
 // file is visible, and concurrent retries cannot replace an existing batch.
 let status:'stored'|'unchanged'='stored';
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
 // File sync alone does not make the directory entry durable. Acknowledge
 // only after syncing the containing directory, including successful retries.
 // If this fails, the final file may already exist; a retry verifies it
 // instead of overwriting it. The external worker must use a filesystem
 // that supports directory fsync (the existing spool targets Linux).
 const directoryHandle=await open(directory,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);
 try{await directoryHandle.sync();}finally{await directoryHandle.close();}
 return {status,accepted:admitted.length,rejected,digest,file};
}
