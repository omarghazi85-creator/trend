import test from 'node:test';
import assert from 'node:assert/strict';
import {makeTrendSnapshot,snapshotDigest} from '../src/trends.mts';
import {PILOT_MANIFEST,selectLivePointer,validateCandidate} from '../src/google-trends-promotion.mts';
import {trendFreshness,THREE_HOURS_MS,HIDE_AFTER_MS} from '../src/google-trends-freshness.mjs';
const observedAt='2027-01-02T13:00:00Z';
const now=Date.parse(observedAt);
async function fixture(){
 const countries=await Promise.all(PILOT_MANIFEST.map(async country=>{
  const snapshot=makeTrendSnapshot(country,'2027-01-02',[{country,term:'الطقس',source:'google',observedAt,score:100}]);
  return {country,status:'ok',observedAt,snapshot,digest:await snapshotDigest(snapshot)};
 }));
 return {version:1,mode:'shadow-only',source:'Google Trends Trending now RSS',attribution:'Google Trends',sourceHome:'https://trends.google.com/trending',volumeMeaning:'Approximate reported threshold, not exact search count; null when unavailable.',countries};
}
test('missed collection cycles age a frozen healthy snapshot without requests or mutating data',async()=>{
 const candidate=await fixture(), country=candidate.countries[0], raw=JSON.stringify(candidate);
 assert.equal(trendFreshness(country,now).state,'current');
 assert.equal(trendFreshness(country,now+2*THREE_HOURS_MS-1).state,'current');
 const stale=trendFreshness(country,now+2*THREE_HOURS_MS);
 assert.equal(stale.label,'آخر رصد متاح');assert.equal(stale.observedAt,observedAt);
 assert.equal(stale.terms.length,1);
 assert.equal(trendFreshness(country,now+HIDE_AFTER_MS).state,'hidden');
 assert.deepEqual(trendFreshness(country,now+HIDE_AFTER_MS).terms,[]);
 assert.equal(JSON.stringify(candidate),raw);
 assert.equal(trendFreshness({...country,status:'stale'},now).state,'stale');
 assert.equal(trendFreshness({...country,observedAt:'2027-02-30T13:00:00Z'},now).state,'hidden');
});
test('release manifest forbids silently reduced or duplicate coverage',async()=>{
 const candidate=await fixture(),previous={immutable:'existing-pointer'};
 assert.equal((await selectLivePointer(previous,JSON.stringify(candidate),PILOT_MANIFEST,now)).promote,true);
 for(const countries of [candidate.countries.slice(0,5),[...candidate.countries.slice(0,5),candidate.countries[0]]]){
  const result=await selectLivePointer(previous,JSON.stringify({...candidate,countries}),PILOT_MANIFEST,now);
  assert.equal(result.promote,false);assert.strictEqual(result.pointer,previous);
 }
});
test('reject corrupt, empty, all-failed, all-stale and edited candidates; preserve last pointer',async()=>{
 const candidate=await fixture(),previous={immutable:'existing-pointer'};
 const failures=['{bad',JSON.stringify({...candidate,countries:[]}),JSON.stringify({...candidate,countries:PILOT_MANIFEST.map(country=>({country,status:'unavailable'}))}),JSON.stringify({...candidate,countries:candidate.countries.map(c=>({...c,status:'stale'}))})];
 const corrupt=structuredClone(candidate);corrupt.countries[0].snapshot.terms[0].term='تعديل';failures.push(JSON.stringify(corrupt));
 const disallowed=structuredClone(candidate);disallowed.countries[0].snapshot.terms[0].term='OnlyFans';
 disallowed.countries[0].digest=await snapshotDigest(disallowed.countries[0].snapshot);failures.push(JSON.stringify(disallowed));
 for(const raw of failures){const result=await selectLivePointer(previous,raw,PILOT_MANIFEST,now);assert.equal(result.promote,false);assert.strictEqual(result.pointer,previous);}
 assert.equal((await selectLivePointer(previous,JSON.stringify(candidate),PILOT_MANIFEST,now+2*THREE_HOURS_MS)).promote,false);
});
test('a complete manifest can retain screened stale rows and explicitly unavailable countries when at least one fresh country is present',async()=>{
 const d=await fixture();
 d.countries[1].status='stale';d.countries[2]={country:d.countries[2].country,status:'unavailable'} as any;
 const approved=await validateCandidate(JSON.stringify(d),PILOT_MANIFEST,now);
 assert.equal(approved.countries[1].status,'stale');assert.equal(approved.countries[2].status,'unavailable');
});
