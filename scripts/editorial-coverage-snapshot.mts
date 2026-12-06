/** Read one reviewed JSON sample from stdin. No writes, network or publication.
 * node --experimental-strip-types scripts/editorial-coverage-snapshot.mts < reviewed.json
 */
import {buildEditorialCoverageSnapshot} from '../src/editorial-coverage-snapshot.mts';
import {Readable} from 'node:stream';
import {readBoundedJsonStream} from '../src/bounded-json.mts';
try{
 if(process.argv.length!==2)throw new Error('invalid_editorial_evidence');
 const input=await readBoundedJsonStream(Readable.toWeb(process.stdin) as ReadableStream<Uint8Array>,null,1_500_000);
 console.log(JSON.stringify(buildEditorialCoverageSnapshot(input)));
}catch{
 console.error(JSON.stringify({error:'editorial_coverage_snapshot_rejected'}));
 process.exitCode=1;
}
