/** 
 * WordPress.com public Jetpack API is the canonical read-only archive transport.
 * This deliberately avoids requesting arabiatrend.com through its bot protection.
 * One bounded request; no WordPress writes, cron jobs or credentials.
 */
import {decodeEditorialText,isEditorialTrendAllowed,isEditorialObservationAllowed} from '../../src/trend-policy.mts';
import {readBoundedJsonStream} from '../../src/bounded-json.mts';
const ORIGIN='https://arabiatrend.com';
const API='https://public-api.wordpress.com/rest/v1.1/sites/250183068/posts/';
const ARCHIVE_PARENT_ID=61269;
const PAGE_SIZE=100;
const MAX_PAGE=10;
// Bound untrusted upstream JSON even when Content-Length is absent or understated.
// This does not change the number of WordPress requests or fetch individual pages.
const MAX_UPSTREAM_JSON_BYTES=8_000_000;
const COUNTRY:Record<string,string>={
 sa:'السعودية',ae:'الإمارات',eg:'مصر',kw:'الكويت',qa:'قطر',bh:'البحرين',
 om:'عُمان',jo:'الأردن',lb:'لبنان',iq:'العراق',sy:'سوريا',ps:'فلسطين',
 ye:'اليمن',ly:'ليبيا',tn:'تونس',dz:'الجزائر',ma:'المغرب',mr:'موريتانيا',
 sd:'السودان',so:'الصومال',dj:'جيبوتي',km:'جزر القمر'
};
const KINDS=new Set(['search','music','week']);
type PublicPage={title?:unknown;content?:unknown;excerpt?:unknown;URL?:unknown;slug?:unknown;date?:unknown;status?:unknown;parent?:{ID?:unknown}|false;};
/** Keep title navigation on the verified internal WordPress archive path. */
function canonicalArchiveUrl(value:string,slug:string):boolean{
 // A WordPress archive slug is one path segment, never a nested route.
 if(!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug))return false;
 // Compare the original string, not URL's normalized pathname: the latter
 // accepts dot segments, backslashes and invisible controls. Keep both
 // existing canonical permalink forms unchanged.
 const expected=ORIGIN+'/trend-archive/'+slug;
 return value===expected||value===expected+'/';
}
function classify(page:PublicPage){
 if(page.parent===false||!page.parent||page.parent.ID!==ARCHIVE_PARENT_ID||page.status!=='publish')return null;
 if(typeof page.URL!=='string'||typeof page.slug!=='string'||!canonicalArchiveUrl(page.URL,page.slug))return null;
 // Screen the retained archive slug too: a neutral title/body must not
 // expose an excluded source name through a public detail destination.
 if(!isEditorialTrendAllowed(page.slug))return null;
 if(typeof page.title!=='string'||typeof page.date!=='string')return null;
 // Inspect the upstream HTML *before* stripping tags. A prohibited source may
 // be concealed in href/src while the visible headline looks innocuous.
 // The same check also handles nested HTML entities and URL encoding.
 if(!isEditorialObservationAllowed({title:page.title}))return null;
 // A harmless archive heading must not link visitors to excluded body content
 // or source URLs hidden inside an excerpt. Inspect only fields already present
 // in this single public API response; do not fetch pages individually.
 // A missing or empty body is not evidence of editorial clearance. The
 // canonical Jetpack list includes page content; fail closed on partial rows
 // instead of exposing an unscreened detail link or fetching it separately.
 if(typeof page.content!=='string'||!isEditorialTrendAllowed(page.content))return null;
 if(page.excerpt!==undefined&&page.excerpt!==''&&
    (typeof page.excerpt!=='string'||!isEditorialTrendAllowed(page.excerpt)))return null;
 // Use the same bounded decoder as the policy gate so nested entity-encoded
 // formatting cannot leak into a headline after passing editorial screening.
 const decodedTitle=decodeEditorialText(page.title);
 if(decodedTitle===null)return null;
 // The shared observation gate above rejects hidden and incomplete title markup.
 // Remove whole tags, including quoted angle brackets in attributes, and
 // non-visible HTML comments. The policy above already screens raw markup.
 // Remove invisible direction overrides and normalize layout controls before
 // measuring or displaying the label. Keep Arabic letters, emoji and joiners.
 const title=decodedTitle.replace(/<!--[\s\S]*?-->|<\/?[a-z](?:"[^"]*"|'[^']*'|[^<>"'])*>/giu,tag=>/^<\/?(?:address|article|aside|blockquote|br|dd|div|dl|dt|figcaption|figure|footer|h[1-6]|header|hr|li|main|nav|ol|p|pre|section|table|tbody|td|tfoot|th|thead|tr|ul)(?=[\s/>])/iu.test(tag)?' ':'')
  .replace(/\p{Bidi_Control}/gu,'')
  .replace(/[\u0000-\u001f\u007f-\u009f]/gu,' ')
  .replace(/\s+/gu,' ').trim();
 if(!title||!isEditorialTrendAllowed(title))return null;
 const slug=page.slug;
 const match=/^([a-z]{2})-(search|music|week)-/.exec(slug);
 let country='',kind='';
 if(match && COUNTRY[match[1]] && KINDS.has(match[2])){
   country=COUNTRY[match[1]];kind=match[2]==='week'?'weekly':match[2];
 }else if(/^topic-[a-f0-9]+$/.test(slug)){kind='topic';}
 else return null;
 // A dated archive slug records the actual trend period. WordPress may publish
 // the page a day or a week later; showing publication time as the trend date
 // would mislabel historical search/music/weekly records. Preserve legacy
 // slugs without a day and topic pages by using their publication date.
 const archiveDay=/^[a-z]{2}-(?:search|music|week)-(\d{4}-\d{2}-\d{2})(?:-[a-z0-9]+)*$/.exec(slug)?.[1];
 // A malformed complete date must not fall back to the publication day as a legacy slug.
 if(!archiveDay&&/^[a-z]{2}-(?:search|music|week)-\d{4}-\d+-\d+(?:-|$)/u.test(slug))return null;
 const publishedDay=page.date.slice(0,10);
 const validDay=(day:string)=>/^\d{4}-\d{2}-\d{2}$/.test(day)&&
  Number.isFinite(Date.parse(day+'T00:00:00Z'))&&new Date(day+'T00:00:00Z').toISOString().slice(0,10)===day;
 // The upstream publication timestamp must remain valid even when the label
 // comes from a dated archive slug; corrupted WordPress rows are not shown.
 // Check the entire publication timestamp, not just its calendar prefix.
 // Keep the original offset and calendar day for existing archive links.
 const timestamp=/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$(?![\s\S])/u;
 if(!validDay(publishedDay)||!timestamp.test(page.date)||!Number.isFinite(Date.parse(page.date)))return null;
 const date=archiveDay??publishedDay;
 if(!validDay(date))return null;
 // Bound the displayed label by Unicode code points, not UTF-16 units.
 // Recheck the actual public string: truncation can turn a benign longer
 // word into an excluded standalone term.
 const displayTitle=Array.from(title).slice(0,240).join('').trimEnd();
 // Match the browser's visible-title rule after truncation and before deduplication.
 if(!/[^\s\p{Default_Ignorable_Code_Point}\p{Mark}\p{Cc}\u0640]/u.test(displayTitle)||!isEditorialTrendAllowed(displayTitle))return null;
 return {title:displayTitle,link:page.URL,country,kind,date,date_iso:page.date};
}
export default async(request:Request):Promise<Response>=>{
 if(request.method!=='GET')return new Response('method_not_allowed',{status:405});
 // Accept only the canonical pagination query used by the frontend.
 // Duplicate, encoded or extra parameters otherwise create alternate cache
 // keys for the same upstream request, bypassing the bounded archive cache.
 const query=new URL(request.url).search;
 const match=/^\?page=([1-9][0-9]?)$/u.exec(query);
 const page=query===''?1:match?Number(match[1]):0;
 if(page<1||page>MAX_PAGE)return Response.json({error:'invalid_page'},{status:400,headers:{'cache-control':'no-store'}});
 const u=new URL(API);u.searchParams.set('type','page');u.searchParams.set('parent_id',String(ARCHIVE_PARENT_ID));u.searchParams.set('number',String(PAGE_SIZE));u.searchParams.set('offset',String((page-1)*PAGE_SIZE));
 const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),8500);
 // Stop upstream work when the client aborts, as well as on the existing deadline.
 const signal=AbortSignal.any([request.signal,controller.signal]);
 try{
   signal.throwIfAborted();
   const response=await fetch(u.toString(),{method:'GET',redirect:'error',signal,headers:{accept:'application/json'}});
   // The list endpoint must return a complete, authoritative HTTP 200 response.
   // Do not cache accepted/partial/non-authoritative responses as archive pages.
   // Fetch may expose raw, parseable bytes for an unsupported or ambiguous
   // Content-Encoding. Only accept the single codings verified in Node 22.
   // A Content-Range on HTTP 200 also contradicts a complete archive response.
   const encoding=response.headers.get('content-encoding')?.trim().toLowerCase();
   // Reject explicit non-JSON representations before reading or caching them.
   // Missing media type remains compatible with existing upstream responses.
   const rawMediaType=response.headers.get('content-type');
   // A repeated Content-Type can be joined by Fetch after a parameter.
   // Reject ambiguous combined values, not just the first media token.
   const mediaType=rawMediaType?.split(';',1)[0].trim().toLowerCase();
   if(response.status!==200||response.headers.has('content-range')||
      (mediaType!==undefined&&(mediaType!=='application/json'||rawMediaType?.includes(',')))||
      (encoding!==undefined&&!['identity','gzip','x-gzip','deflate','br'].includes(encoding))){
    // Do not leave an error response streaming after the deadline is cleared.
    void response.body?.cancel('upstream_unavailable').catch(()=>{});
    throw new Error('upstream_unavailable');
   }
   const payload:unknown=await readBoundedJsonStream(response.body,response.headers.get('content-length'),MAX_UPSTREAM_JSON_BYTES,signal,!encoding||encoding==='identity');
   if(!payload||typeof payload!=='object'||Array.isArray(payload))throw new Error('bad_wpcom_payload');
   const record=payload as Record<string,unknown>;
   if(!Array.isArray(record.posts)||record.posts.length>PAGE_SIZE||typeof record.found!=='number'||!Number.isSafeInteger(record.found)||record.found<0)throw new Error('no_pages');
   // Fixed offsets are only safe when the raw slice covers its entire reported range.
   // A short intermediate or final slice would silently skip unseen rows on advance.
   // Check before editorial filtering; an admitted empty page can still be valid.
   const expectedRows=Math.min(PAGE_SIZE,Math.max(0,record.found-(page-1)*PAGE_SIZE));
   if(record.posts.length!==expectedRows)throw new Error('inconsistent_page_count');
   // Deduplicate only after editorial admission. A rejected duplicate must not
   // reserve a destination and suppress a valid row later in the same response.
   // Both accepted permalink forms refer to the same archive page; preserve
   // the first admitted URL verbatim and never merge different dated slugs.
   const seen=new Set<string>();
   const items=record.posts.map(p=>p&&typeof p==='object'?classify(p as PublicPage):null)
    .filter((p):p is NonNullable<typeof p>=>{
     if(p===null)return false;
     const key=p.link.replace(/\/$/u,'');
     if(seen.has(key))return false;
     seen.add(key);
     return true;
    });
   return Response.json({scope:'latest_archived_pages_only',items,available_in_window:items.length,
     page,per_page:PAGE_SIZE,total_public_pages:record.found, // count of public children of archive parent
     has_more:page<MAX_PAGE && page*PAGE_SIZE<record.found,
     window_truncated:record.found>PAGE_SIZE*MAX_PAGE,
     source:'wordpress_com_public_jetpack',max_candidates:PAGE_SIZE*MAX_PAGE},{
       headers:{'cache-control':'public, max-age=300, s-maxage=600','x-content-type-options':'nosniff'}
     });
 }catch{
   return Response.json({error:'archive_temporarily_unavailable',items:[]},{status:503,headers:{'cache-control':'no-store'}});
 }finally{clearTimeout(timeout);}
};
