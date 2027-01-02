/** Produce screened preview data; no network, WordPress, persistence or publishing. */
import { makeTrendSnapshot, snapshotDigest, type TrendRecord } from '../src/trends.mts';
import { readFileSync } from 'node:fs';
const body=JSON.parse(readFileSync(0,'utf8'));
if(body.version!==1 || !Array.isArray(body.observations) || body.observations.length>22) throw Error('invalid_batch');
const countries=[];
for (const batch of body.observations) {
 if (!/^[a-z]{2}$/.test(batch.country)) throw Error('invalid_country');
 if (batch.status!=='ok') {countries.push({country:batch.country,status:batch.status==='empty'?'empty':'unavailable'});continue;}
 if (!Array.isArray(batch.rows)||batch.rows.length>50||typeof batch.observedAt!=='string') throw Error('invalid_rows');
 const day=batch.observedAt.slice(0,10);
 const snapshot=makeTrendSnapshot(batch.country,day,batch.rows as TrendRecord[]);
 countries.push({country:batch.country,observedAt:batch.observedAt,status:snapshot.terms.length?'ok':'filtered_empty',snapshot,digest:await snapshotDigest(snapshot)});
}
console.log(JSON.stringify({version:1,mode:'shadow-only',source:'Google Trends Trending now RSS',attribution:'Google Trends',sourceHome:'https://trends.google.com/trending',volumeMeaning:'Approximate reported threshold, not exact search count; null when unavailable.',countries}));
