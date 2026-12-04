/** Explicit external collector handoff, not a Netlify function or scheduled job.
 * Usage: node --experimental-strip-types scripts/raw-observation-ingest.mts /absolute/existing/spool < batch.json
 * Supply a trusted private persistent directory. No provider payload or file path is logged.
 */
import {isAbsolute} from 'node:path';
import {lstat} from 'node:fs/promises';
import {persistRawObservationBatch,RAW_OBSERVATION_MAX_BYTES} from '../src/raw-observation-spool.mts';

async function main():Promise<void>{
 const directory=process.argv[2];
 if(process.argv.length!==3||!directory||!isAbsolute(directory))throw new Error('invalid_directory');
 // A private spool is an explicit precondition, not just a comment. Refuse
 // symbolic links and group/world-accessible directories before reading input.
 // Ancestor directories and the external worker account must remain trusted.
 const info=await lstat(directory);
 if(!info.isDirectory()||info.isSymbolicLink()||(info.mode&0o077)!==0)throw new Error('invalid_directory');
 const chunks:Buffer[]=[];
 let size=0;
 for await(const chunk of process.stdin){
  const bytes=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk);
  size+=bytes.length;
  if(size>RAW_OBSERVATION_MAX_BYTES)throw new Error('payload_too_large');
  if(bytes.length)chunks.push(bytes);
 }
 const input=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks,size));
 const {status,accepted,rejected,digest}=await persistRawObservationBatch(directory,input);
 console.log(JSON.stringify({status,accepted,rejected,digest}));
}
try{await main();}catch(error){
 // Do not echo JSON parse exceptions, provider text or filesystem paths.
 const message=error instanceof Error?error.message:'';
 const safe=['invalid_directory','payload_too_large','invalid_batch','invalid_country_or_day','raw_spool_digest_conflict'];
 console.error(JSON.stringify({error:safe.includes(message)?message:'raw_ingest_failed'}));
 process.exitCode=1;
}
