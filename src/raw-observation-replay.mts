/** Offline replay of a single explicitly selected external raw batch.
 * No directory scans, network, automatic publishing, or production hooks.
 * The caller supplies a trusted private persistent directory.
 */
import {createHash} from 'node:crypto';
import {constants} from 'node:fs';
import {lstat,open} from 'node:fs/promises';
import {isAbsolute,join} from 'node:path';
import {RAW_OBSERVATION_MAX_STORED_BYTES,requirePrivateRawDirectory,parseUnambiguousRawJson} from './raw-observation-spool.mts';
import {makeTrendSnapshot,type TrendRecord,type TrendSnapshot} from './trends.mts';

const FILE=/^([a-z]{2})-(\d{4}-\d{2}-\d{2})-([a-f0-9]{64})\.json$/u;

export type RawReplayResult={digest:string;accepted:number;rejected:number;snapshot:TrendSnapshot};

export async function replayRawObservationBatch(directory:string,filename:string):Promise<RawReplayResult>{
 const match=FILE.exec(filename);
 if(!isAbsolute(directory)||!match||match[0]!==filename)throw new Error('invalid_raw_batch_path');
 directory=await requirePrivateRawDirectory(directory);
 const [,country,day,digest]=match;
 makeTrendSnapshot(country,day,[]);
 // Refuse symlinks, FIFOs and unexpectedly large files. Do not allocate
 // memory according to a caller-controlled file size or use unbounded reads.
 const handle=await open(join(directory,filename),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 let body:Buffer;
 try{
  const info=await handle.stat();
  if(!info.isFile()||info.size<1||info.size>RAW_OBSERVATION_MAX_STORED_BYTES)throw new Error('invalid_raw_batch_size');
  // Refuse aliased private batches, including a transient ingest hard link.
  if(info.nlink!==1||(info.mode&0o077)!==0)throw new Error('invalid_raw_batch_permissions');
  const bytes=Buffer.alloc(info.size+1);
  let offset=0;
  while(offset<bytes.length){
   const {bytesRead}=await handle.read(bytes,offset,bytes.length-offset,offset);
   if(bytesRead===0)break;
   offset+=bytesRead;
  }
  if(offset!==info.size)throw new Error('invalid_raw_batch_size');
  const after=await handle.stat();
  if(after.nlink!==1||(after.mode&0o077)!==0)throw new Error('invalid_raw_batch_permissions');
  if(after.size!==info.size)throw new Error('invalid_raw_batch_size');
  // A digest validates the bytes read, not whether the selected pathname
  // still refers to that unchanged private file. Refuse concurrent mutation.
  const unchanged=(stat:typeof info)=>stat.isFile()&&stat.nlink===1&&
   (stat.mode&0o077)===0&&stat.size===info.size&&stat.dev===info.dev&&
   stat.ino===info.ino&&stat.mtimeMs===info.mtimeMs&&stat.ctimeMs===info.ctimeMs;
  if(!unchanged(after))throw new Error('raw_batch_digest_mismatch');
  const named=await lstat(join(directory,filename)).catch(error=>{
   if(['ENOENT','ENOTDIR'].includes((error as NodeJS.ErrnoException).code??''))return null;
   throw error;
  });
  if(!named||!unchanged(named))throw new Error('raw_batch_digest_mismatch');
  body=bytes.subarray(0,offset);
 }finally{await handle.close();}
 if(createHash('sha256').update(body).digest('hex')!==digest)throw new Error('raw_batch_digest_mismatch');
 const input=parseUnambiguousRawJson(new TextDecoder('utf-8',{fatal:true}).decode(body),'invalid_raw_batch') as {country?:unknown;day?:unknown;rows?:unknown};
 if(!input||typeof input!=='object'||Array.isArray(input)||input.country!==country||
    input.day!==day||!Array.isArray(input.rows)||input.rows.length>200)throw new Error('invalid_raw_batch');
 // Never trust historical admission: reapply the current editorial and
 // partition gate before producing a snapshot. Raw originals stay untouched.
 const admitted:TrendRecord[]=[];
 let rejected=0;
 for(const row of input.rows){
  if(makeTrendSnapshot(country,day,[row as TrendRecord]).terms.length===0){rejected++;continue;}
  admitted.push(row as TrendRecord);
 }
 return {digest,accepted:admitted.length,rejected,snapshot:makeTrendSnapshot(country,day,admitted)};
}
