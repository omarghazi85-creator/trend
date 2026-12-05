/** Explicit offline handoff of one selected raw batch to an external worker.
 * Usage: node --experimental-strip-types scripts/raw-observation-replay.mts /absolute/private/spool country-day-digest.json
 * stdout contains only the screened snapshot envelope; stderr contains fixed error codes.
 * No writes, directory scans, network calls, scheduling or production publishing.
 */
import {isAbsolute} from 'node:path';
import {lstat} from 'node:fs/promises';
import {replayRawObservationBatch} from '../src/raw-observation-replay.mts';

async function main():Promise<void>{
 const [directory,filename]=process.argv.slice(2);
 if(process.argv.length!==4||!directory||!filename||!isAbsolute(directory))throw new Error('invalid_directory');
 const info=await lstat(directory);
 if(!info.isDirectory()||info.isSymbolicLink()||(info.mode&0o077)!==0)throw new Error('invalid_directory');
 // As with ingest, the external worker account and ancestors must be trusted.
 const result=await replayRawObservationBatch(directory,filename);
 console.log(JSON.stringify(result));
}
try{await main();}catch(error){
 const message=error instanceof Error?error.message:'';
 const safe=['invalid_directory','invalid_raw_batch_path','invalid_country_or_day','invalid_raw_batch_size','invalid_raw_batch_permissions','raw_batch_digest_mismatch','invalid_raw_batch'];
 console.error(JSON.stringify({error:safe.includes(message)?message:'raw_replay_failed'}));
 process.exitCode=1;
}
