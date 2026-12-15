/** Offline editorial cross-link audit. Only use URLs observed in the visitor-facing
 * HTML and details independently checked by an editor. No matching by guessed
 * title/hash, network calls, WordPress writes, or automated publication. */
import {isEditorialTitleAllowed} from './trend-policy.mts';

export type CheckedTrendDetail = {url:string; title:string; checked:boolean; country?:string};
export type UnverifiedDetailReason = 'conflicting_checked_detail'|'missing_checked_detail'|'conflicting_review'|'missing_review'|'country_mismatch';
export type ReviewedEditorialLink = {detailUrl:string; country:string; topicMatch:boolean};
export type PublishedCoverage = {url:string; title:string; status:string; reviewed:boolean; hrefs:readonly string[]; countries?:readonly string[]; reviewedLinks?:readonly ReviewedEditorialLink[]};
const ORIGIN='https://arabiatrend.com';
const countries='sa|ae|eg|kw|qa|bh|om|jo|lb|iq|sy|sd|ps|ye|ly|tn|dz|ma|mr|so|dj|km';
const countryCode=new RegExp('^(?:'+countries+')$','u');
const focusedCountry=new RegExp('^'+ORIGIN.replaceAll('.','\\.')+'/trend-archive/('+countries+')-(?:search|music|week)-','u');
function validCountry(value:unknown):value is string{return typeof value==='string'&&value.length===2&&countryCode.test(value);}
const focused=new RegExp('^'+ORIGIN.replaceAll('.','\\.')+'/trend-archive/(?:'+countries+')-(?:search|music|week)-[a-z0-9]+(?:-[a-z0-9]+)*/?\\?atn_item=[a-f0-9]{16}$','u');
const native=/^https:\/\/arabiatrend\.com\/arab-trends-now\/?\?atn_topic=[a-f0-9]{64}$/u;
const topic=/^https:\/\/arabiatrend\.com\/trend-archive\/topic-[a-f0-9]{24,64}\/?$/u;
const article=/^https:\/\/arabiatrend\.com\/archives\/[1-9][0-9]{0,11}\/?$/u;

// Preserve the exact checked URL for output. A single trailing slash on the
// path is the only alias accepted for comparing existing WordPress links.
function detailKey(value:unknown):string|null {
 if(typeof value!=='string'||value.length>240||/[\s\p{Cc}\p{Default_Ignorable_Code_Point}]/u.test(value))return null;
 if(!native.test(value)&&!topic.test(value)&&!focused.test(value))return null;
 return value.replace(/\/(?=\?|$)/u,'');
}
// Report observed random-post variants separately. Removing the parameter is
// only a shape check, never evidence of a valid destination or a redirect.
function randomPostDetailVariant(value:unknown):value is string {
 if(typeof value!=='string'||value.length>300||/[\s\p{Cc}\p{Default_Ignorable_Code_Point}#]/u.test(value))return false;
 const i=value.indexOf('?');
 if(i<0)return false;
 const query=value.slice(i+1).split('&');
 // WordPress receives decoded query names and values. Diagnose encoded
 // aliases too, but never decode or rewrite the remaining detail identity.
 const remaining=query.filter(part=>{
  const separator=part.indexOf('=');
  if(separator<0)return true;
  try{
   return decodeURIComponent(part.slice(0,separator))!=='random-post'||
     decodeURIComponent(part.slice(separator+1))!=='1';
  }catch{return true;}
 });
 if(remaining.length!==query.length-1)return false;
 const candidate=value.slice(0,i)+(remaining.length?'?'+remaining.join('&'):'');
 return detailKey(candidate)!==null;
}
function label(value:unknown):value is string {
 // Explicit embedding/override controls can reverse the visible meaning of
 // an otherwise safe title. Preserve normal Arabic, accents and directional marks.
 return typeof value==='string'&&value.length<=240&&!/[<>\p{Cc}\u202a-\u202e]/u.test(value)&&isEditorialTitleAllowed(value);
}
// Runtime evidence may originate in JSON, not just typed callers. A string
// country has an includes() method too; it must never count as a country list.
function validReviewShape(post:PublishedCoverage):boolean {
 const {countries,reviewedLinks}=post;
 if(countries!==undefined&&!Array.isArray(countries))return false;
 if(reviewedLinks!==undefined&&!Array.isArray(reviewedLinks))return false;
 // Preserve the href budget error when both input lists exceed their caps.
 if(!Array.isArray(post.hrefs))return false;
 if(post.hrefs.length>100)throw new Error('editorial_href_limit');
 if((reviewedLinks?.length??0)>100||(countries?.length??0)>22)throw new Error('editorial_review_limit');
 // Match the bounded snapshot input contract for direct audit callers too.
 // A malformed observation for an article must quarantine its identity,
 // rather than approve the remaining hrefs or abort unrelated articles as duplicates.
 for(const href of post.hrefs){if(typeof href!=='string'||href.length>2048)return false;}
 // Array.every skips sparse slots, but the later for-of review loop visits
 // them as undefined. Reject holes at the evidence boundary instead of
 // throwing during rendering or treating an incomplete country list as valid.
 for(const country of countries??[]){if(!validCountry(country))return false;}
 for(const review of reviewedLinks??[]){
  // A malformed review for an unrelated href must not be silently ignored.
  // Match snapshot bounds and scalar types before accepting any pair. A
  // valid negative review or a geographic mismatch remains pair-specific.
  if(!review||typeof review!=='object'||Array.isArray(review)||
     typeof review.detailUrl!=='string'||review.detailUrl.length>240||
     !validCountry(review.country)||typeof review.topicMatch!=='boolean')return false;
 }
 return true;
}
export function auditEditorialLinks(details:readonly CheckedTrendDetail[],coverage:readonly PublishedCoverage[]){
 if(!Array.isArray(details)||!Array.isArray(coverage)||details.length>80||coverage.length>5)throw new Error('editorial_audit_limit');
 const checked=new Map<string,CheckedTrendDetail>();
 const ambiguous=new Set<string>();
 for(const detail of details){
  // An unidentifiable malformed row cannot invalidate independent checked evidence.
  if(!detail||typeof detail!=='object'||Array.isArray(detail))continue;
  const key=detailKey(detail.url);
  if(!key||detail.checked!==true)continue;
  const inPath=focusedCountry.exec(detail.url)?.[1];
  // Contradictory checked evidence must not be silently discarded in favor
  // of another row for the same canonical detail. Quarantine the identity
  // for this audit only, including the permitted trailing-slash alias.
  if(!label(detail.title)||!validCountry(detail.country)||(inPath&&inPath!==detail.country)){
   ambiguous.add(key);checked.delete(key);continue;
  }
  const prev=checked.get(key);
  if(prev&&(prev.title!==detail.title||prev.country!==detail.country)){ambiguous.add(key);checked.delete(key);continue;}
  if(!ambiguous.has(key)&&!prev)checked.set(key,detail);
 }
 const results:Array<{articleUrl:string;articleTitle:string;state:'linked'|'missing_verified_detail'|'unverified_detail';detailUrls:string[];randomPostDetailUrls?:string[];unverifiedDetails?:Array<{detailUrl:string;reason:UnverifiedDetailReason}>}>=[];
 const reverse=new Map<string,Array<{url:string;title:string}>>();
 const seenArticles=new Set<string>();
 // A withdrawn, unreviewed or invalid observation for the same article is
 // conflicting evidence, not something to silently discard. Quarantine that
 // identity for this audit; unrelated reviewed articles remain eligible.
 const articleIdentity=(value:unknown):string|null=>typeof value==='string'&&article.test(value)&&!/[\s\p{Cc}]/u.test(value)?value.replace(/\/$/u,''):null;
 const withheld=new Set<string>();
 for(const post of coverage){
  if(!post||typeof post!=='object'||Array.isArray(post))continue;
  const key=articleIdentity(post.url);
  if(key&&(post.status!=='publish'||post.reviewed!==true||!label(post.title)||!validReviewShape(post)))withheld.add(key);
 }
 for(const post of coverage){
  if(!post||typeof post!=='object'||Array.isArray(post))continue;
  const articleKey=articleIdentity(post.url);
  if(!articleKey||withheld.has(articleKey))continue;
  if(!Array.isArray(post.hrefs)||post.hrefs.length>100)throw new Error('editorial_href_limit');
  if(seenArticles.has(articleKey))throw new Error('duplicate_editorial_article');
  seenArticles.add(articleKey);
  // A published hyperlink is not proof of topical or geographic relevance.
  const reviewedPairs=new Map<string,string>();
  const conflictingPairs=new Set<string>();
  for(const review of post.reviewedLinks??[]){
   const key=detailKey(review.detailUrl);
   if(!key)continue;
   if(review.topicMatch!==true||!validCountry(review.country)||!post.countries?.includes(review.country)){
    conflictingPairs.add(key);continue;
   }
   const previous=reviewedPairs.get(key);
   if(previous&&previous!==review.country)conflictingPairs.add(key);
   else reviewedPairs.set(key,review.country);
  }
  const matched=new Set<string>();const randomPostDetailUrls=new Set<string>();
  const unverifiedDetails=new Map<string,UnverifiedDetailReason>();let unverified=false;
  for(const href of post.hrefs){
   // Visitor HTML can legitimately contain root-relative internal hrefs.
   // Expand only a single leading slash against the fixed article origin;
   // do not normalize dot segments, encoded paths or network-path references.
   // Checked detail URLs and editorial reviews still require absolute evidence.
   const observed=typeof href==='string'&&href.startsWith('/')&&!href.startsWith('//')?ORIGIN+href:href;
   const key=detailKey(observed);
   if(!key){
    if(randomPostDetailVariant(observed)){unverified=true;randomPostDetailUrls.add(href);}
    continue;
   }
   const detail=checked.get(key);
   // Keep exact observed internal hrefs and reasons for diagnosis, even when
   // another detail on the same article is valid. Never promote them to links.
   const reason:UnverifiedDetailReason|null=ambiguous.has(key)?'conflicting_checked_detail':!detail?'missing_checked_detail':
    conflictingPairs.has(key)?'conflicting_review':!reviewedPairs.has(key)?'missing_review':
    reviewedPairs.get(key)!==detail.country?'country_mismatch':null;
   if(reason!==null||!detail){unverified=true;unverifiedDetails.set(href,reason??'missing_checked_detail');continue;}
   if(matched.has(detail.url))continue;
   matched.add(detail.url);
   const linked=reverse.get(detail.url)??[];
   linked.push({url:post.url,title:post.title});
   reverse.set(detail.url,linked);
  }
  results.push({articleUrl:post.url,articleTitle:post.title,state:matched.size?'linked':unverified?'unverified_detail':'missing_verified_detail',detailUrls:[...matched],...(randomPostDetailUrls.size?{randomPostDetailUrls:[...randomPostDetailUrls]}:{}),...(unverifiedDetails.size?{unverifiedDetails:[...unverifiedDetails].map(([detailUrl,reason])=>({detailUrl,reason}))}:{})});
 }
 return {articles:results,reverseLinks:[...reverse].map(([detailUrl,articles])=>({detailUrl,articles}))};
}

type ReviewedCoverageGroup=ReturnType<typeof auditEditorialLinks>['reverseLinks'][number];
// Only the audit's verified groups reach this private renderer.
function renderReviewedGroup(group:ReviewedCoverageGroup):string {
 if(!group.articles.length)return '';
 const escapeHtml=(value:string):string=>value.replace(/[&<>"']/gu,char=>(
  {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'} as Record<string,string>
 )[char]);
 const items=group.articles.map(post=>'<li><a href="'+escapeHtml(post.url)+'">'+escapeHtml(post.title)+'</a></li>').join('');
 return '<section class="atn-editorial-coverage" dir="rtl" aria-label="تغطيات صحفية ذات صلة"><h2>تغطيات صحفية ذات صلة</h2><ul>'+items+'</ul></section>';
}

/** Build all reviewed HTML sections in one bounded audit. Never accept
 * arbitrary prebuilt links, and keep diagnostics separate from rendered HTML.
 * The offline snapshot can contain up to 80 details: avoid rerunning the
 * same title, evidence and relationship checks for every accepted detail.
 */
export function auditRenderedEditorialCoverage(details:readonly CheckedTrendDetail[],coverage:readonly PublishedCoverage[]){
 const result=auditEditorialLinks(details,coverage);
 return {...result,reverseLinks:result.reverseLinks.map(group=>({...group,html:renderReviewedGroup(group)}))};
}

/** Render a bounded, crawlable HTML section for one exact reviewed detail.
 * This is a pure renderer for a future archive adapter, not a publication hook.
 * Always recompute the audit from the reviewed evidence rather than accepting
 * arbitrary prebuilt links. Unknown details and empty coverage emit no section.
 */
export function renderReviewedEditorialCoverage(detailUrl:string,details:readonly CheckedTrendDetail[],coverage:readonly PublishedCoverage[]):string {
 const key=detailKey(detailUrl);
 if(!key)return '';
 const result=auditEditorialLinks(details,coverage);
 const group=result.reverseLinks.find(entry=>detailKey(entry.detailUrl)===key);
 return group?renderReviewedGroup(group):'';
}
