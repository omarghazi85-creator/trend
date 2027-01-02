import test from 'node:test';
import assert from 'node:assert/strict';
import reader,{visiblePacket} from '../edge/google-trends-reader.mjs';
import {buildApprovedPacket} from '../scripts/build-google-trends-edge.mts';
import {makeTrendSnapshot,snapshotDigest} from '../src/trends.mts';
import {PILOT_MANIFEST} from '../src/google-trends-promotion.mts';
const url='https://example.invalid', now=Date.now(), at=new Date(now-1000).toISOString();
async function fixture(){
 const countries=await Promise.all(PILOT_MANIFEST.map(async country=>{
  const snapshot=makeTrendSnapshot(country,at.slice(0,10),[{country,term:'الطقس',source:'google',observedAt:at,score:100},{country,term:'التعليم',source:'google',observedAt:at,score:20}]);
  return {country,status:'ok',observedAt:at,snapshot,digest:await snapshotDigest(snapshot)};
 }));
 const candidate={version:1,mode:'shadow-only',source:'Google Trends Trending now RSS',attribution:'Google Trends',sourceHome:'https://trends.google.com/trending',volumeMeaning:'Approximate reported threshold, not exact search count; null when unavailable.',countries};
 const approvals=Object.fromEntries(countries.map(c=>[c.country,c.snapshot.terms.filter(t=>t.term==='الطقس').map(t=>t.key)]));
 return {candidate,approvals};
}
test('packager requires exact reviewed terms for every country, strips unreviewed terms',async()=>{
 const {candidate,approvals}=await fixture(),raw=JSON.stringify(candidate);
 await assert.rejects(buildApprovedPacket(raw,{},now));
 await assert.rejects(buildApprovedPacket(raw,{...approvals,sa:['fake']},now));
 const packet=await buildApprovedPacket(raw,approvals,now);
 for(const c of packet.countries)assert.deepEqual(c.terms,[{term:'الطقس',score:100}]);
 const age=visiblePacket(packet,now+25*60*60*1000);
 assert.ok(age.countries.every(c=>c.state==='hidden'&&!c.terms.length));
});
test('disabled edge has no KV reads; cannot expose shadow, write or fetch origin',async()=>{
 let reads=0;
 const kv={get:async()=>{reads++;throw Error('unexpected');}};
 assert.equal((await reader.fetch(new Request(url+'/current.json'),{TRENDS_KV:kv})).status,404);
 assert.equal((await reader.fetch(new Request(url+'/shadow.json'),{PUBLIC_RELEASE:'true',TRENDS_KV:kv})).status,404);
 assert.equal((await reader.fetch(new Request(url+'/current.json',{method:'POST'}),{PUBLIC_RELEASE:'true',TRENDS_KV:kv})).status,405);
 assert.equal((await reader.fetch(new Request(url+'/health'),{TRENDS_KV:kv})).status,200);
 assert.equal(reads,0);
});
test('enabled edge reads approved key once, serves only reviewed rows, fails closed on error',async()=>{
 const {candidate,approvals}=await fixture(),raw=JSON.stringify(await buildApprovedPacket(JSON.stringify(candidate),approvals,now));
 let reads=0;
 const kv={get:async(key)=>{assert.equal(key,'approved-current-v1.json');reads++;return raw;}};
 const r=await reader.fetch(new Request(url+'/current.json'),{PUBLIC_RELEASE:'true',TRENDS_KV:kv});
 assert.equal(r.status,200);assert.equal(reads,1);assert.ok((await r.json()).countries.every(c=>c.terms.length===1));
 const bad=await reader.fetch(new Request(url+'/current.json'),{PUBLIC_RELEASE:'true',TRENDS_KV:{get:async()=>JSON.stringify(candidate)}});
 assert.equal(bad.status,503);
 assert.equal((await reader.fetch(new Request(url+'/current.json?refresh=1'),{PUBLIC_RELEASE:'true',TRENDS_KV:kv})).status,404);assert.equal(reads,1);
});
