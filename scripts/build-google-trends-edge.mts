/** Offline packager: requires explicit editorial allowlist of every visible term;
 * it cannot deploy, write KV, or modify the live site.
 */
import {validateCandidate,PILOT_MANIFEST} from '../src/google-trends-promotion.mts';
import {readFile} from 'node:fs/promises';
export async function buildApprovedPacket(raw:string,approved:unknown,now=Date.now()){
 const d=await validateCandidate(raw,PILOT_MANIFEST,now);
 if(!approved||typeof approved!=='object'||Array.isArray(approved))throw Error('approval_required');
 const map=approved as Record<string,unknown>;
 if(Object.keys(map).some(k=>!PILOT_MANIFEST.includes(k)))throw Error('invalid_approval_manifest');
 const countries=d.countries.map(c=>{
  const terms=c.snapshot?.terms??[];
  if(!Array.isArray(map[c.country])|| !(map[c.country] as unknown[]).every(v=>typeof v==='string'&&terms.some(t=>t.key===v)))throw Error('country_approval_required');
  const allowed=new Set(map[c.country] as string[]);
  const safe=terms.filter(t=>allowed.has(t.key)).map(t=>({term:t.term,score:t.score}));
  return {country:c.country,status:safe.length?c.status:(c.status==='ok'||c.status==='stale'?'filtered_empty':c.status),...(c.observedAt?{observedAt:c.observedAt}:{}),terms:safe};
 });
 if(!countries.some(c=>c.status==='ok'&&c.terms.length))throw Error('no_approved_fresh_terms');
 const out={version:1,mode:'approved-live',attribution:d.attribution,sourceHome:d.sourceHome,countries};
 if(new TextEncoder().encode(JSON.stringify(out)).length>128000)throw Error('release_too_large');
 return out;
}
if(process.argv[1]?.endsWith('build-google-trends-edge.mts')){
 if(process.argv.length!==4)throw Error('usage: candidate.json reviewed-allowlist.json');
 console.log(JSON.stringify(await buildApprovedPacket(await readFile(process.argv[2],'utf8'),JSON.parse(await readFile(process.argv[3],'utf8')))));
}
