import {parseUnambiguousJson} from './unambiguous-json.mts';
import {isDeepStrictEqual} from 'node:util';
import {isEditorialTitleAllowed} from './trend-policy.mts';

/** Offline, additive import planning. Never writes to WordPress. Require an
 * explicit read of the existing metadata for every affected page, including
 * null for an absent key. Preserve exact prior values for a future CAS check.
 */
type Article={url:string;title:string};
type Block={detailUrl:string;detailTitle:string;country:string;articles:Article[]};
type Page={pageUrl:string;metaKey:string;metaValue:string};
const KEY='_atn_reviewed_coverage_v1';
const SCOPE='offline_reviewed_coverage_only';
const LIMIT=262144;
const MAX_CHANGED_PAGES=5;
const MAX_NEW_ARTICLES=5;
// Match ATN_Reviewed_Coverage_Write::additions: each page can add at most
// five article/detail relationships, including links on newly added blocks.
const MAX_ADDITIONS_PER_PAGE=5;
const pagePattern=/^https:\/\/arabiatrend\.com\/trend-archive\/(sa|ae|eg|kw|qa|bh|om|jo|lb|iq|sy|sd|ps|ye|ly|tn|dz|ma|mr|so|dj|km)-(?:search|music|week)-[a-z0-9]+(?:-[a-z0-9]+)*\/$/u;
const articlePattern=/^https:\/\/arabiatrend\.com\/archives\/[1-9][0-9]{0,11}\/?$/u;
const fail=():never=>{throw new Error('wordpress_coverage_merge_conflict');};
function record(value:unknown):value is Record<string,unknown>{return !!value&&typeof value==='object'&&!Array.isArray(value);}
function keys(value:Record<string,unknown>,expected:string[]):boolean{return Object.keys(value).length===expected.length&&expected.every(k=>Object.hasOwn(value,k));}
// Apply the same visible-label guard as the original reviewed-link audit.
// Existing metadata must not reintroduce control characters or bidi overrides.
function title(value:unknown):value is string{return typeof value==='string'&&value.length<=240&&!/[<>\p{Cc}\u202a-\u202e]/u.test(value)&&isEditorialTitleAllowed(value);}
function readBlocks(raw:string,pageUrl:string):Block[]{
 const country=pagePattern.exec(pageUrl)?.[1];
 if(!country||pageUrl.length>240||Buffer.byteLength(raw,'utf8')>LIMIT)return fail();
 let data:unknown;
 try{data=parseUnambiguousJson(raw,'wordpress_coverage_merge_conflict');}catch{return fail();}
 if(!record(data)||!keys(data,['version','scope','blocks'])||data.version!==1||data.scope!==SCOPE||!Array.isArray(data.blocks)||data.blocks.length>80)return fail();
 const seen=new Set<string>();
 const result:Block[]=[];
 for(const b of data.blocks){
  if(!record(b)||!keys(b,['detailUrl','detailTitle','country','articles'])||typeof b.detailUrl!=='string'||b.detailUrl.length>240||!title(b.detailTitle)||b.country!==country||!Array.isArray(b.articles)||b.articles.length<1||b.articles.length>5)return fail();
  const match=/^(.*?)(\/?)\?atn_item=([a-f0-9]{16})$/u.exec(b.detailUrl);
  if(!match||match[0]!==b.detailUrl||match[1]+'/'!==pageUrl||seen.has(match[3]))return fail();
  seen.add(match[3]);
  const articles:Article[]=[];
  const ids=new Set<string>();
  for(const a of b.articles){
   if(!record(a)||!keys(a,['url','title'])||typeof a.url!=='string'||!articlePattern.test(a.url)||/\s/u.test(a.url)||!title(a.title))return fail();
   const id=a.url.replace(/\/$/u,'');
   if(ids.has(id))return fail();
   ids.add(id);
   // Preserve the validated article's original property order. The PHP
   // writer uses strict array equality for existing links, so rebuilding
   // an otherwise identical article can turn an append into a rejection.
   articles.push(a as Article);
  }
  result.push({detailUrl:b.detailUrl,detailTitle:b.detailTitle,country,articles});
 }
 return result;
}
export function planWordPressCoverageMerge(pages:readonly Page[],current:unknown){
 if(!Array.isArray(pages)||pages.length>80||!Array.isArray(current)||current.length!==pages.length)return fail();
 // Validate every candidate before flatMap: sparse arrays otherwise skip
 // missing pages and leave a supplied baseline silently unused.
 for(const page of pages){
  if(!record(page)||!keys(page,['pageUrl','metaKey','metaValue'])||
     typeof page.pageUrl!=='string'||typeof page.metaValue!=='string')return fail();
 }
 const old=new Map<string,string|null>();
 for(const entry of current){
  if(!record(entry)||!keys(entry,['pageUrl','metaValue'])||typeof entry.pageUrl!=='string'||!pagePattern.test(entry.pageUrl)||old.has(entry.pageUrl)||!(entry.metaValue===null||typeof entry.metaValue==='string'))return fail();
  old.set(entry.pageUrl,entry.metaValue as string|null);
 }
 const seenPages=new Set<string>();
 // A direct caller must not bypass the shared five-article editorial budget
 // by spreading distinct additions across several archive pages. Count only
 // new relationships and deduplicate the existing trailing-slash article alias.
 const newArticles=new Map<string,string>();
 const updates=pages.flatMap(page=>{
  if(page.metaKey!==KEY||!old.has(page.pageUrl)||seenPages.has(page.pageUrl))return fail();
  seenPages.add(page.pageUrl);
  const expected=old.get(page.pageUrl)!;
  const before=expected===null?[]:readBlocks(expected,page.pageUrl);
  const incoming=readBlocks(page.metaValue,page.pageUrl);
  const merged=new Map(before.map(b=>[b.detailUrl.split('=')[1],b]));
  let additions=0;
  const countAdditions=(articles:readonly Article[])=>{
   additions+=articles.length;
   if(additions>MAX_ADDITIONS_PER_PAGE)return fail();
   for(const article of articles){
    const identity=article.url.replace(/\/$/u,'');
    const previousTitle=newArticles.get(identity);
    if(previousTitle!==undefined&&previousTitle!==article.title)return fail();
    newArticles.set(identity,article.title);
    if(newArticles.size>MAX_NEW_ARTICLES)return fail();
   }
  };
  for(const b of incoming){
   const id=b.detailUrl.split('=')[1];
   const previous=merged.get(id);
   if(!previous){countAdditions(b.articles);merged.set(id,b);continue;}
   // readBlocks already validates the exact parent and unique focus ID.
   // The only allowed URL alias is the trailing slash before atn_item;
   // preserve the previously reviewed URL rather than replacing it.
   if(previous.detailUrl.replace('/?atn_item=','?atn_item=')!==b.detailUrl.replace('/?atn_item=','?atn_item=')||
      previous.detailTitle!==b.detailTitle||previous.country!==b.country)return fail();
   const articles=new Map(previous.articles.map(a=>[a.url.replace(/\/$/u,''),a]));
   for(const a of b.articles){
    const key=a.url.replace(/\/$/u,'');
    const prior=articles.get(key);
    if(prior&&prior.title!==a.title)return fail();
    if(!prior){countAdditions([a]);articles.set(key,a);}
   }
   if(articles.size>5)return fail();
   merged.set(id,{...previous,articles:[...articles.values()]});
  }
  if(merged.size>80)return fail();
  const blocks=[...merged.values()];
  const metaValue=JSON.stringify({version:1,scope:SCOPE,blocks});
  if(Buffer.byteLength(metaValue,'utf8')>LIMIT)return fail();
  // Identical semantic state requires no write even if prior JSON formatting differs.
  // The writer returns unchanged when there are no additions, including
  // an absent baseline and an empty candidate. Never propose that write.
  if(additions===0)return [];
  return [{pageUrl:page.pageUrl,metaKey:KEY,expectedMetaValue:expected,metaValue}];
 });
 if(updates.length>MAX_CHANGED_PAGES)return fail();
 return {version:1,scope:'offline_wordpress_coverage_merge_only',updates};
}

/** Recompute a previously reviewed plan against a fresh, exact metadata read.
 * A stale baseline, edited evidence or modified proposed value must go back to
 * editorial review. This is not authentication or an atomic database write;
 * the eventual importer must still enforce capability, CSRF and atomic CAS.
 */
export function preflightWordPressCoverageMerge(pages:readonly Page[],current:unknown,reviewedPlan:unknown){
 const fresh=planWordPressCoverageMerge(pages,current);
 if(!isDeepStrictEqual(fresh,reviewedPlan))return fail();
 return {version:1,scope:'offline_wordpress_coverage_preflight_only',updates:fresh.updates};
}

