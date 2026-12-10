import {auditEditorialLinks,renderReviewedEditorialCoverage} from './editorial-link-audit.mts';
import type {CheckedTrendDetail,PublishedCoverage,ReviewedEditorialLink} from './editorial-link-audit.mts';
import {isEditorialTitleAllowed} from './trend-policy.mts';
/** Bounded offline handoff of reviewed coverage, not a publishing endpoint. */
export function buildEditorialCoverageSnapshot(input:unknown){
 const invalid=():never=>{throw new Error('invalid_editorial_evidence');};
 const record=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
 const str=(v:unknown,max=240):v is string=>typeof v==='string'&&v.length<=max;
 const list=(v:unknown,max:number):v is unknown[]=>Array.isArray(v)&&v.length<=max;
 const country=(v:unknown):v is string=>typeof v==='string'&&v.length===2&&
  /^(?:sa|ae|eg|kw|qa|bh|om|jo|lb|iq|sy|sd|ps|ye|ly|tn|dz|ma|mr|so|dj|km)$/u.test(v);
 if(!record(input)||!list(input.details,80)||!list(input.coverage,5))return invalid();
 const details:CheckedTrendDetail[]=[];
 const coverage:PublishedCoverage[]=[];
 for(const d of input.details){
  if(!record(d)||!str(d.url)||!str(d.title)||typeof d.checked!=='boolean'||!country(d.country))return invalid();
  details.push({url:d.url,title:d.title,checked:d.checked,country:d.country});
 }
 for(const p of input.coverage){
  if(!record(p)||!str(p.url)||!str(p.title)||!str(p.status,32)||typeof p.reviewed!=='boolean'||
     !list(p.hrefs,100)||!list(p.countries,22)||!list(p.reviewedLinks,100))return invalid();
  const hrefs:string[]=[],countries:string[]=[],reviewedLinks:ReviewedEditorialLink[]=[];
  for(const h of p.hrefs){if(!str(h,2048))return invalid();hrefs.push(h);}
  for(const c of p.countries){if(!country(c))return invalid();countries.push(c);}
  for(const r of p.reviewedLinks){
   if(!record(r)||!str(r.detailUrl)||!country(r.country)||typeof r.topicMatch!=='boolean')return invalid();
   reviewedLinks.push({detailUrl:r.detailUrl,country:r.country,topicMatch:r.topicMatch});
  }
  coverage.push({url:p.url,title:p.title,status:p.status,reviewed:p.reviewed,hrefs,countries,reviewedLinks});
 }
 const audited=auditEditorialLinks(details,coverage);
 const blocks=audited.reverseLinks.flatMap(group=>{
  const pathCountry=/^https:\/\/arabiatrend\.com\/trend-archive\/([a-z]{2})-(?:search|music|week)-/u.exec(group.detailUrl)?.[1];
  const d=details.find(d=>d.checked&&d.url===group.detailUrl&&!/[<>]/u.test(d.title)&&
    isEditorialTitleAllowed(d.title)&&(!pathCountry||d.country===pathCountry));
  if(!d||!group.articles.length)return [];
  const html=renderReviewedEditorialCoverage(group.detailUrl,details,coverage);
  return html?[{detailUrl:group.detailUrl,detailTitle:d.title,country:d.country!,articles:group.articles,html}]:[];
 });
 // Preserve observed routing anomalies for editorial diagnosis in the full
 // offline report. They are never candidates, HTML links, or merge metadata.
 // Keep clean reports backward-compatible; do not expose unrelated hrefs.
 const randomPostDiagnostics=audited.articles.flatMap(article=>article.randomPostDetailUrls?.length
  ?[{articleUrl:article.articleUrl,detailUrls:article.randomPostDetailUrls}]:[]);
 // A valid reciprocal link does not excuse a second unverified link. Expose
 // only observed internal detail URLs in the offline report, not import data.
 const unverifiedDetailDiagnostics=audited.articles.flatMap(article=>article.unverifiedDetails?.length
  ?[{articleUrl:article.articleUrl,details:article.unverifiedDetails}]:[]);
 return {version:1,scope:'offline_reviewed_coverage_only',blocks,
  ...(randomPostDiagnostics.length?{randomPostDiagnostics}:{}),
  ...(unverifiedDetailDiagnostics.length?{unverifiedDetailDiagnostics}:{})};
}
