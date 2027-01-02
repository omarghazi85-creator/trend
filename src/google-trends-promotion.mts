/** Offline release gate. Validates before any future external pointer swap. */
import {makeTrendSnapshot,snapshotDigest,type TrendRecord,type TrendSnapshot} from './trends.mts';
import {observationTime,trendFreshness} from './google-trends-freshness.mjs';

export const PILOT_MANIFEST=Object.freeze(['sa','eg','ma','qa','tn','ae']);
const MAX_DOCUMENT_BYTES=512_000;
type Status='ok'|'stale'|'unavailable'|'empty'|'filtered_empty';
type Country={country:string,status:Status,observedAt?:string,snapshot?:TrendSnapshot,digest?:string};
type Candidate={version:1,mode:'shadow-only',source:string,attribution:string,sourceHome:string,volumeMeaning:string,countries:Country[]};
function record(v:unknown):v is Record<string,unknown>{return !!v&&typeof v==='object'&&!Array.isArray(v);}
function onlyKeys(v:Record<string,unknown>,keys:string[]){return Object.keys(v).every(k=>keys.includes(k));}
function fail(reason:string):never{throw Error(reason);}

export async function validateCandidate(raw:string,manifest:readonly string[]=PILOT_MANIFEST,now=Date.now()):Promise<Candidate>{
 if(typeof raw!=='string'||new TextEncoder().encode(raw).length>MAX_DOCUMENT_BYTES)fail('document_size');
 if(!manifest.length||manifest.length>22||new Set(manifest).size!==manifest.length||manifest.some(x=>!(/^[a-z]{2}$/).test(x)))fail('invalid_manifest');
 let d:unknown;
 try{d=JSON.parse(raw);}catch{fail('invalid_json');}
 if(!record(d)||!onlyKeys(d,['version','mode','source','attribution','sourceHome','volumeMeaning','countries'])||
    d.version!==1||d.mode!=='shadow-only'||d.source!=='Google Trends Trending now RSS'||
    d.attribution!=='Google Trends'||d.sourceHome!=='https://trends.google.com/trending'||
    d.volumeMeaning!=='Approximate reported threshold, not exact search count; null when unavailable.'||
    !Array.isArray(d.countries)||d.countries.length!==manifest.length)fail('manifest_or_document');
 const seen=new Set<string>();let fresh=0;
 for(const c of d.countries){
  if(!record(c)||typeof c.country!=='string'||!manifest.includes(c.country)||seen.has(c.country)||
     !['ok','stale','unavailable','empty','filtered_empty'].includes(String(c.status))||
     !onlyKeys(c,['country','status','observedAt','snapshot','digest']))fail('country_record');
  seen.add(c.country);
  if(c.status==='unavailable'||c.status==='empty'){
   if(Object.keys(c).length!==2)fail('unexpected_payload');
   continue;
  }
  const time=observationTime(c.observedAt);
  if(!Number.isFinite(time)||time>now)fail('invalid_observation_time');
  const s=c.snapshot;
  if(!record(s)||!onlyKeys(s,['country','day','terms'])||s.country!==c.country||
    s.day!==new Date(time).toISOString().slice(0,10)||!Array.isArray(s.terms)||s.terms.length>50)fail('invalid_snapshot');
  if((c.status==='filtered_empty')!==(s.terms.length===0))fail('invalid_status_count');
  const rows:TrendRecord[]=[];
  for(const term of s.terms){
   if(!record(term)||!onlyKeys(term,['key','term','sources','score'])||typeof term.key!=='string'||typeof term.term!=='string'||
      !Array.isArray(term.sources)||term.sources.length!==1||term.sources[0]!=='google'||
      !(term.score===null||(typeof term.score==='number'&&Number.isSafeInteger(term.score)&&term.score>=0)))fail('invalid_term');
   rows.push({country:c.country,term:term.term,source:'google',observedAt:String(c.observedAt),...(term.score===null?{}:{score:term.score as number})});
  }
  // Re-run current editorial gate on every candidate, even a reused stale observation.
  const expected=makeTrendSnapshot(c.country,String(s.day),rows);
  if(JSON.stringify(s)!==JSON.stringify(expected)||typeof c.digest!=='string'||c.digest!==await snapshotDigest(expected))fail('snapshot_integrity_or_editorial_gate');
  if(c.status==='ok'&&trendFreshness(c,now).state==='current')fresh++;
 }
 if(seen.size!==manifest.length||fresh===0)fail('no_usable_fresh_country');
 return d as Candidate;
}

/** Pure decision: only a validated candidate is returned for a future single-writer atomic swap. */
export async function selectLivePointer<T>(previous:T, raw:string, manifest:readonly string[]=PILOT_MANIFEST,now=Date.now()){
 try{return {promote:true as const,pointer:await validateCandidate(raw,manifest,now)};}
 catch(error){return {promote:false as const,pointer:previous,reason:error instanceof Error?error.message:'invalid_candidate'};}
}
