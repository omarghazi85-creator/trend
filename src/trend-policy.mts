import {domainToUnicode} from 'node:url';

/**
 * Pure, side-effect-free editorial gate for external trend observations.
 * Call before persistence, index updates, or public archive responses.
 */
/** Safely decode the common entities returned in WordPress titles and excerpts.
 * Never use the decoded value as HTML: consumers must write it as textContent.
 */
const NAMED_ENTITIES:Record<string,string>={
 amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' ',ndash:'–',
 mdash:'—',hellip:'…',rsquo:'’',lsquo:'‘',rdquo:'”',ldquo:'“',bull:'•',
 // Entity-encoded invisible separators must not split excluded names or schemes.
 shy:'\u00ad',zwnj:'\u200c',zwj:'\u200d',lrm:'\u200e',rlm:'\u200f',
 nobreak:'\u2060',tab:'\t',newline:'\n',
 zerowidthspace:'\u200b',negativethinspace:'\u200b',negativeverythinspace:'\u200b',
 negativemediumspace:'\u200b',negativethickspace:'\u200b',
 applyfunction:'\u2061',invisibletimes:'\u2062',invisiblecomma:'\u2063',
 af:'\u2061',it:'\u2062',ic:'\u2063',
 // HTML space entities are visible separators, including in French feeds.
 ensp:'\u2002',emsp:'\u2003',emsp13:'\u2004',emsp14:'\u2005',
 numsp:'\u2007',puncsp:'\u2008',thinsp:'\u2009',thinspace:'\u2009',
 hairsp:'\u200a',verythinspace:'\u200a',mediumspace:'\u205f',
 thickspace:'\u205f\u200a',nonbreakingspace:'\u00a0',
 // HTML5 named punctuation is interpreted by browsers inside attributes.
 // Decode before source and executable-scheme checks, not after admission.
 colon:':',sol:'/',bsol:'\\',period:'.',lowbar:'_',hyphen:'-',
 lpar:'(',rpar:')'
};
// Common named Latin letter references occur in French-language feeds.
// Preserve the original letter case for display; existing brand matching
// folds accents for screening. Keep the table bounded and case-correct.
const NAMED_LATIN_ENTITIES:Record<string,string>={
 agrave:'à',aacute:'á',acirc:'â',atilde:'ã',auml:'ä',aring:'å',aelig:'æ',ccedil:'ç',
 egrave:'è',eacute:'é',ecirc:'ê',euml:'ë',igrave:'ì',iacute:'í',icirc:'î',iuml:'ï',
 ntilde:'ñ',ograve:'ò',oacute:'ó',ocirc:'ô',otilde:'õ',ouml:'ö',oslash:'ø',
 ugrave:'ù',uacute:'ú',ucirc:'û',uuml:'ü',yacute:'ý',yuml:'ÿ',oelig:'œ',scaron:'š'
};
// HTML text parsers also accept a limited, case-sensitive set of Latin
// references without semicolons. Use only the HTML legacy names, not newer
// entities such as OElig or Scaron (which require their semicolon).
const LEGACY_LATIN_ENTITIES:Record<string,string>={};
for(const [key,letter] of Object.entries(NAMED_LATIN_ENTITIES)){
 if(key==='oelig'||key==='scaron')continue;
 LEGACY_LATIN_ENTITIES[key]=letter;
 if(key!=='yuml'){
  const upper=key==='aelig'?'AElig':key[0].toUpperCase()+key.slice(1);
  LEGACY_LATIN_ENTITIES[upper]=letter.toUpperCase();
 }
}
const LEGACY_LATIN_PATTERN=new RegExp('&('+Object.keys(LEGACY_LATIN_ENTITIES).join('|')+')','g');
export function decodeHtmlEntities(raw:string):string {
 // Consume the complete numeric reference, including arbitrary leading zeros.
 // A fixed digit cap can decode a prefix and hide the remaining character.
 return raw.replace(/&#(?:x([0-9a-f]+)|([0-9]+));?/gi,(match,hex:string|undefined,decimal:string|undefined)=>{
  const n=parseInt(hex??decimal??'',hex?16:10);
  return Number.isFinite(n)&&n>0&&n<=0x10ffff&&(n<0xd800||n>0xdfff)?String.fromCodePoint(n):match;
 }).replace(/&([a-z][a-z0-9]{1,23});/gi,(match,name:string)=>{
  const key=name.toLowerCase();
  if(Object.hasOwn(NAMED_LATIN_ENTITIES,key)){
   const letter=NAMED_LATIN_ENTITIES[key];
   if(name===key)return letter;
   const upperName=key==='aelig'?'AElig':key==='oelig'?'OElig':key[0].toUpperCase()+key.slice(1);
   if(name===upperName)return letter.toUpperCase();
  }
  return Object.hasOwn(NAMED_ENTITIES,key)?NAMED_ENTITIES[key]:match;
 // HTML parsers also recognize these two legacy references without a semicolon.
 // In particular, a soft hyphen can split a prohibited brand in plain feed text.
 // Decode only these legacy separators, not arbitrary entity-like substrings.
 }).replace(/&shy(?!;)/g,'\u00ad').replace(/&nbsp(?!;)/g,' ')
  .replace(LEGACY_LATIN_PATTERN,(_match,name:string)=>LEGACY_LATIN_ENTITIES[name]);
}

/** Resolve literal JSON/JavaScript \uNNNN and \xNN escapes sometimes
 * double-serialized by feed aggregators. Treat these as data, never as code.
 * This only runs inside the existing six-pass bounded editorial decoder.
 */
function decodeUnicodeEscapes(raw:string):string {
 return raw.replace(/\\u\{([0-9a-f]{1,6})\}/giu,(match,hex:string)=>{
  const point=parseInt(hex,16);
  // Leave invalid scalar escapes unresolved so the bounded decoder rejects them.
  return point>0&&point<=0x10ffff&&(point<0xd800||point>0xdfff)?String.fromCodePoint(point):match;
 }).replace(/\\(?:u([0-9a-f]{4})|x([0-9a-f]{2}))/giu,
  (_match,unicode:string|undefined,hex:string|undefined)=>
   String.fromCharCode(parseInt(unicode??hex??'',16)));
}
/**
 * Peel bounded HTML and percent-encoding layers in raw observation labels.
 * Return null on malformed, unfinished, or excessive encodings rather than
 * retaining obfuscated labels in an external snapshot or future storage.
 * Plain percentage signs such as "25%" remain valid.
 */
export function decodeEditorialText(raw:string):string|null {
 let decoded=raw;
 for(let i=0;i<6;i++){
  let next=decodeUnicodeEscapes(decodeHtmlEntities(decoded));
  if(/%[0-9a-f]{2}/i.test(next)){
   try{next=decodeURIComponent(next);}catch{return null;}
  }
  if(next===decoded)break;
  decoded=next;
 }
 if(/&(?:amp;?|#(?:x[0-9a-f]{1,6}|[0-9]{1,7});?)/i.test(decoded)||
    /%[0-9a-f]{2}/i.test(decoded)||/\\u\{/iu.test(decoded))return null;
 return decoded;
}
const terms=[
 'سكس','سيكس','سكسي','سيكسي','اباحي','اباحيه','اباحيات',
 'افلام اباحيه','مقاطع اباحيه','صور عاريه','محتوى جنسي صريح',
 'ميا خليفه','امارنا ميلر',
 'porn','porno','pornography','pornographic','pornographically','pornographer','pornographers',
 'pornhub','xvideos','xnxx','xhamster',
 // French-language feeds (notably Djibouti and Comoros): match explicit
 // descriptors, not generic words for sexuality or public health.
 'pornographie','pornographies','pornographique','pornographiques',
 'onlyfans','only fans','redtube','youporn','adult video','adult videos',
 'xxx','nudes','nude pics','sex tape','sex video','sex videos',
 'lesbian porn','gay porn','hentai','sex','sex pistols','nsfw',
 'nude','nudity','erotica','erotic','gay','lesbian','explicit sex',
 'مثلي','مثليه','المثليه','شذوذ جنسي','محتوى اباحي','محتوي اباحي',
];
export function normalizeTrendText(raw:string,keepMarkup=false,preserveBlockBoundaries=false):string {
 const decoded=decodeEditorialText(raw);
 if(decoded===null)return '';
 return (keepMarkup?decoded:decoded.replace(/<!--[\s\S]*?-->|<\/?[a-z](?:"[^"]*"|'[^']*'|[^<>"'])*>/giu,tag=>
   preserveBlockBoundaries&&/^<\/?(?:address|article|aside|blockquote|br|dd|div|dl|dt|figcaption|figure|footer|h[1-6]|header|hr|li|main|nav|ol|p|pre|section|table|tbody|td|tfoot|th|thead|tr|ul)(?=[\s/>])/iu.test(tag)?' ':'')).normalize('NFKC').toLowerCase()
  // Do not erase an unresolved nested &amp; layer: the gate must fail closed.
  .replace(/&(?:nbsp|lt|gt|quot);/gi,' ')
  // Remove Arabic-script combining marks beyond the common harakat block.
  // This is editorial matching only; original titles and Latin accents stay intact.
  .replace(/\u0640|(?=\p{Script_Extensions=Arabic})\p{Mark}/gu,'')
  .replace(/[أإآٱ]/gu,'ا').replace(/ى/gu,'ي')
  .replace(/ؤ/gu,'و').replace(/ئ/gu,'ي').replace(/ة/gu,'ه')
  // Include supplementary variation selectors, tags and invisible fillers.
  .replace(/\p{Default_Ignorable_Code_Point}/gu,'')
  .replace(/\s+/gu,' ').trim();
}
// Terms contain only literal words and spaces; match exact word/phrase boundaries.
const patterns=terms.map(s=>new RegExp('(?:^|[^\\p{L}\\p{N}])'+normalizeTrendText(s)+'(?=$|[^\\p{L}\\p{N}])','u'));
// Arabic articles and attached conjunctions/prepositions are part of the
// same word. Recognize these inflections only for explicit adult-content
// descriptors, not general substrings or the unrelated word إباحة.
const explicitArabicPattern=/(?:^|[^\p{L}\p{N}])(?:[وف]?(?:(?:[بك]?ال|لل|[بكل])?))?اباح(?:ي(?:ه|ات|ون|ين)?)(?=$|[^\p{L}\p{N}])/u;
// A few distinctive excluded source names are also disguised with dots,
// underscores or hyphens between letters in feed titles and URLs. Match
// these brands only, rather than stripping punctuation from every headline:
// that would create false positives in ordinary Arabic and English text.
const obfuscatedBrandPatterns=['onlyfans','pornhub','xvideos','xnxx','xhamster','redtube','youporn']
 // Some feeds separate every letter with whitespace rather than punctuation.
 // Keep this limited to distinctive source names to avoid broad false positives.
 .map(brand=>new RegExp('(?:^|[^\\p{L}\\p{N}])'+[...brand].join('[._·•/+\\s-]*')+'(?=$|[^\\p{L}\\p{N}])','u'));
/**
 * Reject executable URL schemes concealed in HTML link/media attributes.
 * WordPress archive titles, excerpts and draft bodies can contain raw or
 * entity-escaped markup; strip ASCII whitespace/control inside the scheme as
 * browsers may ignore it. This validates text without fetching any URL.
 */
/** CSS hexadecimal and single-character escapes must not conceal source schemes. */
function decodeCssEscapes(raw:string):string {
 return raw.replace(/\\([0-9a-f]{1,6})(?:\r\n|[\t\n\r\f ])?|\\([^\r\n\f])/giu, (_match,hex:string|undefined,plain:string|undefined)=>{
  if(hex){
   const point=parseInt(hex,16);
   return point>0&&point<=0x10ffff&&(point<0xd800||point>0xdfff)?String.fromCodePoint(point):'\uFFFD';
  }
  return plain??'';
 });
}
/** Fold marks and embedded control bytes for distinctive excluded brands only.
 * Preserve the original normalized text for ordinary word/phrase checks so
 * legitimate French, Somali, Arabic and other accented labels are unchanged.
 */
function hasObfuscatedBrand(value:string):boolean {
 const probe=value.normalize('NFKD').replace(/\p{Mark}|\p{Cc}/gu,'');
 return obfuscatedBrandPatterns.some(pattern=>pattern.test(value)||pattern.test(probe));
}
/** Decode bounded IDNA labels before editorial matching. A provider may
 * expose only the ASCII hostname, including inside an HTML source attribute.
 * Keep legitimate internationalized domains and never dereference a URL. */
function hasExcludedLabel(value:string):boolean {
 return patterns.some(p=>p.test(value))||explicitArabicPattern.test(value)||hasObfuscatedBrand(value);
}
function hasExcludedIdnLabel(value:string):boolean {
 if(!value.includes('xn--'))return false;
 for(const match of value.matchAll(/(?:^|[^a-z0-9-])(xn--[a-z0-9-]{1,59})(?=$|[^a-z0-9-])/gu)){
  const label=domainToUnicode(match[1]);
  if(label&&hasExcludedLabel(normalizeTrendText(label)))return true;
 }
 return false;
}
function hasUnsafeEmbeddedScheme(raw:string):boolean {
 const decoded=decodeEditorialText(raw);
 if(decoded===null)return true;
 const inspected=decoded.includes('\\')?decodeCssEscapes(decoded):decoded;
 // Reject executable HTML even when a safe HTTPS link or innocuous title
 // conceals an event handler, srcdoc document, or active-content element.
 // Inspect only markup tags: ordinary text such as "onload=ready" is allowed.
 if(/<\s*\/?\s*(?:script|object|embed|base|meta)\b/iu.test(inspected))return true;
 // Browsers accept <svg/onload=...> and <img/src=...> as attributes.
 // Do not let oversized tags skip the bounded event-handler scanner.
 if(/<\s*[a-z][^<>]{4097}/iu.test(inspected))return true;
 // Match whole tags even when a quoted attribute contains '>' or '<'.
 // A simple [^<>]* scanner truncates at a quoted '>', missing later onload.
 // This matches the public PHP archive guard without trusting unbounded tags.
 for(const tag of inspected.matchAll(/<\s*[a-z](?:"[^"]*"|'[^']*'|[^<>"'])*>/giu)){
  if(tag[0].length>4096)return true;
  // Ignore quoted values: `/onload=` inside a legitimate URL is not an event.
  const attributeNames=tag[0].replace(/"[^"]*"|'[^']*'/gu,'""');
  if(/[\s/](?:on[a-z][a-z0-9_-]*|srcdoc)\s*=/iu.test(attributeNames))return true;
 }
 // A source can be embedded in responsive-image candidates, lazy-loading
 // attributes, a poster, or inline CSS without appearing in href/src.
 const attributes=/(?:^|[\s</])(href|src|srcset|data-srcset|poster|data-src|data-href|xlink:href|action|formaction|style)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/giu;
 const normalizeDestination=(value:string):string=>value.normalize('NFKC')
   .replace(/[\u0000-\u0020\u007f]|\p{Default_Ignorable_Code_Point}/gu,'')
   .toLowerCase();
 const unsafe=(value:string):boolean=>/^(?:javascript|vbscript|data|file|blob):/u.test(normalizeDestination(value));
 for(const match of inspected.matchAll(attributes)){
  const name=match[1].toLowerCase();
  const value=match[2]??match[3]??match[4]??'';
  if(name==='srcset'||name==='data-srcset'){
   // Each candidate is a separate URL; checking only the start of the whole
   // attribute misses an unsafe second candidate after a legitimate first.
   if(value.split(',').some(unsafe))return true;
  }else if(name==='style'){
   // CSS url() can carry an executable scheme hidden behind safe headlines.
   const css=normalizeDestination(value);
   if(/url\((?:"|')?(?:javascript|vbscript|data|file|blob):/u.test(css))return true;
  }else if(unsafe(value))return true;
 }
 return false;
}
export function isEditorialTrendAllowed(title:unknown):title is string {
 if(typeof title!=='string'||title.trim().length===0)return false;
 // Scan both visible text and raw markup. Otherwise an excluded URL in an
 // HTML href/src attribute disappears when tags are stripped, allowing a
 // harmless-looking headline or draft body to conceal a prohibited source.
 const normalized=normalizeTrendText(title);
 // HTML block boundaries separate visible words; preserve inline continuity
 // as well so an excluded word cannot hide between adjacent paragraphs.
 const blockText=normalizeTrendText(title,false,true);
 const decoded=decodeEditorialText(title);
 const markup=normalizeTrendText(decoded===null?'':decodeCssEscapes(decoded),true);
 // Match the visible-label admission rule before observations reach any adapter.
 return /[^\s\p{Default_Ignorable_Code_Point}\p{Mark}\p{Cc}\u0640]/u.test(normalized) &&
  !hasUnsafeEmbeddedScheme(title) &&
  !/&(?:amp;?|#(?:x[0-9a-f]{1,6}|[0-9]{1,7});?)/i.test(normalized) &&
  ![normalized,markup,blockText].some(value=>
   hasExcludedLabel(value)||hasExcludedIdnLabel(value));
}
/**
 * Source destinations must be HTTPS and safe after URL and percent decoding.
 * A neutral title pointing to a prohibited media source is not admissible.
 * Pure validation: never dereferences the URL.
 */
export function isEditorialSourceUrlAllowed(value:unknown):value is string {
 if(typeof value!=='string'||value.length>2048||/[\s\u0000-\u001f\u007f]/u.test(value))return false;
 // The URL parser repairs malformed schemes/backslashes and removes dot
 // segments. Screen the retained original before any such normalization.
 if(!/^https:\/\/[^/?#\\]/iu.test(value)||value.includes('\\')||
    !isEditorialTrendAllowed(value))return false;
 let url:URL;
 try {url=new URL(value);}catch{return false;}
 if(url.protocol!=='https:'||!url.hostname||url.username||url.password)return false;
 // An observation's original source must be an external named HTTPS site.
 // Reject loopback, private DNS zones, IP literals (including IPv6 and
 // alternate IPv4 spellings normalized by URL), and single-label intranet
 // names before aggregation. These links are never fetched here.
 const host=url.hostname.toLowerCase().replace(/\.+$/u,'');
 // Special-use names cannot be normal public media destinations. Check
 // label boundaries so legitimate names such as local-news.example.com
 // are not rejected. URL already converts international names to ASCII.
 const reserved=/(?:^|\.)(?:localhost|local|internal|test|invalid|example|onion|home\.arpa|alt)$/u;
 if(host.length>253||!host.includes('.')||reserved.test(host)||
    /^\d{1,3}(?:\.\d{1,3}){3}$/u.test(host)||host.startsWith('[')||
    host.split('.').some(label=>!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(label)))return false;
 const raw=[url.hostname,url.pathname,url.search,url.hash].join(' ');
 let decoded=raw;
 for(let i=0;i<6;i++){
  if(!isEditorialTrendAllowed(decoded)||/[\x00-\x1f\x7f]/u.test(decoded))return false;
  let next:string;
  try{next=decodeURIComponent(decoded.replace(/\+/g,' '));}catch{return false;}
  if(next===decoded)return true;
  decoded=next;
 }
 // Reject a remaining nested escape instead of accepting partially decoded input.
 return isEditorialTrendAllowed(decoded)&&!/%[0-9a-f]{2}/i.test(decoded);
}
/** Shared pre-admission policy for source observations and archive records. */
export type EditorialObservation={
 title?:unknown;name?:unknown;term?:unknown;source?:unknown;artist?:unknown;publisher?:unknown;
 provider?:unknown;channel?:unknown;author?:unknown;platform?:unknown;byline?:unknown;
 description?:unknown;excerpt?:unknown;summary?:unknown;caption?:unknown;content?:unknown;
 subtitle?:unknown;body?:unknown;text?:unknown;
 url?:unknown;sourceUrl?:unknown;mediaUrl?:unknown;imageUrl?:unknown;originalUrl?:unknown;link?:unknown;
 permalink?:unknown;canonicalUrl?:unknown;thumbnailUrl?:unknown;videoUrl?:unknown;postUrl?:unknown;
 source_url?:unknown;media_url?:unknown;image_url?:unknown;original_url?:unknown;video_url?:unknown;thumbnail_url?:unknown;
 enclosure?:unknown;enclosures?:unknown;links?:unknown;attachments?:unknown;
 media?:unknown;media_content?:unknown;media_thumbnail?:unknown;image?:unknown;thumbnail?:unknown;
 'media:content'?:unknown;'media:thumbnail'?:unknown;
};
/**
 * RSS enclosures and media/Atom links can hide destinations inside arrays
 * and nested objects. Screen these before aggregation, with a strict
 * traversal budget so malformed feeds cannot exhaust a serverless worker.
 * This is validation only; it does not fetch or persist feed data.
 */
// A structured Atom/RSS link must carry an actual validated destination.
// Do not treat arbitrary objects with only a relative path or label as links.
// Some XML parsers put attributes in a single $ or _attributes dictionary.
// Check both direct and wrapped destinations, including mixed representations;
// a valid direct link must never mask an invalid wrapped one.
function isEditorialFeedDestinationObjectAllowed(value:unknown,allowSrc=false):boolean {
 if(!value||typeof value!=='object'||Array.isArray(value))return false;
 const record=value as Record<string,unknown>;
 const fields=allowSrc?/^(?:@_?)?(?:href|url|src)$/iu:/^(?:@_?)?(?:href|url)$/iu;
 const groups=[record];
 for(const key of ['
// A plural Atom link field must contain destinations, not arbitrary labels.
function isEditorialFeedLinksAllowed(value:unknown):boolean {
 if(value===undefined||value===null)return true;
 const allowed=(entry:unknown)=>isEditorialSourceUrlAllowed(entry)||isEditorialFeedLinkObjectAllowed(entry);
 return Array.isArray(value)?value.length<=24&&value.every(allowed):allowed(value);
}
// RSS enclosures are media destinations, even when an XML parser exposes
// URL attributes with @ or @_ prefixes. Metadata alone is not an enclosure.
function isEditorialEnclosuresAllowed(value:unknown):boolean {
 if(value===undefined||value===null)return true;
 const allowed=(entry:unknown):boolean=>{
  if(isEditorialSourceUrlAllowed(entry))return true;
  return isEditorialFeedDestinationObjectAllowed(entry,true);
 };
 return Array.isArray(value)?value.length<=24&&value.every(allowed):allowed(value);
}
function isEditorialStructuredFeedFieldAllowed(value:unknown, budget:{nodes:number}, depth=0, allowLabelPrefix=false):boolean {
 if(++budget.nodes>128||depth>4)return false;
 if(value===undefined||value===null)return true;
 if(typeof value==='string'){
  if(value.length>4096)return false;
  // Optional RSS captions and display labels are commonly empty.
  if(value.trim()==='')return true;
  // An unknown provider field can carry a destination with leading spaces,
  // invisible controls, or an encoded scheme. Detect it after decoding, but
  // validate the original value so disguised destinations cannot be retained.
  const decoded=decodeEditorialText(value);
  if(decoded===null)return false;
  const schemeProbe=decoded.normalize('NFKC')
   .replace(/[\u0000-\u0020\u007f]|\p{Default_Ignorable_Code_Point}/gu,'');
  // A root editorial label such as "Weather: today" is prose, not an URI.
  // Keep explicit destinations and unknown nested fields fail-closed, and
  // always screen known schemes even in a label with spaces after the colon.
  const prosePrefix=allowLabelPrefix&&/^[a-z][a-z0-9+.-]*:\s+\S/iu.test(value);
  const looksLikeDestination=(!prosePrefix&&/^(?:[a-z][a-z0-9+.-]*:|\/\/)/iu.test(value))||
   /^(?:(?:https?|javascript|vbscript|data|file|blob|ftp|mailto):|\/\/)/iu.test(schemeProbe);
  return looksLikeDestination
   ? isEditorialSourceUrlAllowed(value) : isEditorialTrendAllowed(value);
 }
 if(typeof value==='number')return Number.isFinite(value);
 if(typeof value==='boolean')return true;
 if(typeof value!=='object')return false;
 if(Array.isArray(value)){
  return value.length<=24 && value.every(entry=>isEditorialStructuredFeedFieldAllowed(entry,budget,depth+1));
 }
 const entries=Object.entries(value);
 return entries.length<=32&&entries.every(([key,entry])=>{
  // Feed labels may put an excluded brand or disguised URL in a JSON key,
  // while giving that key an innocuous value. Scan property names as well as
  // values before the observation can enter a snapshot or future raw store.
  // Scan camelCase and punctuation-separated aliases; fused adjacent tokens
  // also catch "x_videos_channel" without stripping the trailing boundary.
  // Limit the window to four tokens and the key to 100 characters.
  if(key.length>100)return false;
  const decodedKey=decodeEditorialText(key);
  if(decodedKey===null)return false;
  // Split camelCase after decoding too: an encoded capital or invisible
  // joiner can otherwise prevent the word boundary from being recognized.
  const normalizedKey=decodedKey.normalize('NFKC')
   .replace(/[\p{Cc}\p{Default_Ignorable_Code_Point}]/gu,'');
  // Separate acronym prefixes as well as ordinary camelCase: RSSNews and
  // APIPublisher must not hide a distinctive excluded source after decoding.
  for(const candidateKey of new Set([key,normalizedKey])){
   const spacedKey=candidateKey.replace(/([A-Z])([A-Z][a-z])/g,'$1 $2').replace(/([a-z0-9])([A-Z])/g,'$1 $2').replace(/[_.-]+/g,' ');
   const compactKey=spacedKey.replace(/\s+/gu,'');
   if(!isEditorialTrendAllowed(spacedKey)||
      (compactKey!==spacedKey&&!isEditorialTrendAllowed(compactKey)))return false;
   const pieces=spacedKey.trim().split(/\s+/u);
   for(let i=0;i<pieces.length;i++){
    let joined=pieces[i];
    for(let j=i+1;j<Math.min(i+4,pieces.length);j++){
     joined+=pieces[j];
     if(!isEditorialTrendAllowed(joined))return false;
    }
   }
  }
  // Recognize common snake-case and camelCase destination keys.
  // Unknown feed metadata must not smuggle source URLs into observations.
  // Apply the same destination rule to encoded, invisible or compatibility
  // variants of metadata keys; otherwise a relative URL can look like prose.
  const destinationKey=decodedKey.normalize('NFKC')
   .replace(/[\s\p{Cc}\p{Default_Ignorable_Code_Point}]/gu,'');
  // Plural URL aliases are destinations, not free-text metadata.
  // Restrict prefixes to common feed fields; do not treat unrelated metrics as links.
  const pluralDestinationKey=destinationKey.replace(/[_-]/gu,'');
  if(/^enclosures?$/iu.test(pluralDestinationKey)&&!isEditorialEnclosuresAllowed(entry))return false;
  if(/^(?:source|media|image|original|canonical|thumbnail|video|post|target|external|alternate|article|feed|audio|photo|attachment|enclosure)?(?:urls|hrefs|srcs|links|uris|permalinks)$/iu.test(pluralDestinationKey)&&
     !isEditorialFeedLinksAllowed(entry))return false;
  if(/(?:url|href|src|link|uri|permalink)$/iu.test(destinationKey)){
   if(typeof entry==='string')return isEditorialSourceUrlAllowed(entry);
   // Optional destinations can be absent, but a scalar URL field must not
   // bypass HTTPS validation by wrapping a relative path in an array or object.
   // Atom/RSS link objects are legitimate containers; their own href is screened.
   if(entry!==undefined&&entry!==null&&
      (!/^link$/iu.test(destinationKey)||!isEditorialFeedLinkObjectAllowed(entry)))return false;
  }
  const isRootLabel=depth===0&&/^(?:title|name|term|description|excerpt|summary|caption|content|subtitle|body|text)$/u.test(key);
  return isEditorialStructuredFeedFieldAllowed(entry,budget,depth+1,isRootLabel);
 });
}
/** Titles are labels, not documents. Fail closed on hidden or unfinished
 * markup before admitting an observation to any downstream raw-store adapter.
 * Keep ordinary comparisons such as "5 < 10" and complete inline formatting. */
function hasUnusableTitleMarkup(value:string):boolean {
 const decoded=decodeEditorialText(value);
 if(decoded===null)return true;
 if(/<\s*\/?\s*(?:style|template|noscript|head|title|textarea|iframe)\b/iu.test(decoded))return true;
 // A hidden element is not a visible headline. Reject it rather than
 // flattening its contents into a different label in the public archive.
 // Consume complete quoted values before examining attribute names.
 for(const match of decoded.replace(/<!--[\s\S]*?-->/gu,'').matchAll(/<[a-z](?:"[^"]*"|'[^']*'|[^<>"'])*>/giu)){
  const attributes=match[0].replace(/^<[a-z][^\s/>]*/iu,'');
  for(const attr of attributes.matchAll(/([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+)))?/gu)){
   const name=attr[1].toLowerCase();
   if(name==='hidden')return true;
   if(name==='style'){
    const style=decodeCssEscapes(attr[2]??attr[3]??attr[4]??'').replace(/\/\*[\s\S]*?\*\//gu,'');
    if(/(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*(?:hidden|collapse)|content-visibility\s*:\s*hidden)\s*(?:!\s*important\s*)?(?=;|$)/iu.test(style))return true;
   }
  }
 }
 const stripped=decoded.replace(/<!--[\s\S]*?-->|<\/?[a-z](?:"[^"]*"|'[^']*'|[^<>"'])*>/giu,'');
 return /<\s*(?:[a-z]|\/\s*[a-z]|!|\?)/iu.test(stripped);
}
/** Apply the same visible-title and markup admission rule to archive and draft inputs. */
export function isEditorialTitleAllowed(title:unknown):title is string {
 return isEditorialTrendAllowed(title)&&!hasUnusableTitleMarkup(title);
}
export function isEditorialObservationAllowed(item:EditorialObservation):boolean {
 if(!item||typeof item!=='object')return false;
 const title=item.title??item.name??item.term;
 if(!isEditorialTitleAllowed(title))return false;
 for(const field of ['title','name','term'] as const){
  const value=item[field];
  if(typeof value==='string'&&hasUnusableTitleMarkup(value))return false;
 }
 for(const field of ['title','name','term','source','artist','publisher','provider','channel','author','platform','byline'] as const){
  if(item[field]!==undefined&&!isEditorialTrendAllowed(item[field]))return false;
 }
 // Raw feeds often hide excluded source terms in captions, excerpts or bodies
 // while displaying a harmless title. Check them before any aggregation or
 // future raw persistence. Blank optional fields mean no supplied text.
 for(const field of ['description','excerpt','summary','caption','content','subtitle','body','text'] as const){
  const value=item[field];
  if(value!==undefined&&value!==null&&value!==''&&!isEditorialTrendAllowed(value))return false;
 }
 // Keep external media/source destinations distinct from the local detail URL,
 // but never admit an unsafe one simply because the headline was legitimate.
 // Common RSS/JSON feed aliases are screened as well: a clean title must not
 // allow an excluded source to pass through `permalink` or `thumbnail_url`.
 for(const field of ['url','sourceUrl','mediaUrl','imageUrl','originalUrl','link',
   'permalink','canonicalUrl','thumbnailUrl','videoUrl','postUrl',
   'source_url','media_url','image_url','original_url','video_url','thumbnail_url'] as const){
  const value=item[field];
  if(value!==undefined&&!isEditorialSourceUrlAllowed(value)&&
     !(field==='link'&&isEditorialFeedLinkObjectAllowed(value)))return false;
 }
 // Feed libraries expose media links as arrays/objects, not just flat URLs.
 // Unknown nested markup or source destinations must fail closed as well.
 const budget={nodes:0};
 for(const field of ['enclosure','enclosures','links','attachments','media',
   'media_content','media_thumbnail','image','thumbnail','media:content','media:thumbnail'] as const){
  if(!isEditorialStructuredFeedFieldAllowed(item[field],budget))return false;
 }
 // Fail closed for *every* extra provider field, not only known RSS aliases.
 // Shadow input may contain arbitrary nested JSON metadata. Validate the full
 // bounded envelope before a caller can persist an original observation;
 // this does not itself connect the live WordPress collector.
 if(!isEditorialStructuredFeedFieldAllowed(item,{nodes:0}))return false;
 return true;
}
export function filterTrendObservations<T extends EditorialObservation>(items:readonly T[]):T[] {
 return items.filter(isEditorialObservationAllowed);
}
,'_attributes']){
  if(!Object.hasOwn(record,key))continue;
  const attributes=record[key];
  if(!attributes||typeof attributes!=='object'||Array.isArray(attributes))return false;
  groups.push(attributes as Record<string,unknown>);
 }
 let destinations=0;
 for(const group of groups){
  const keys=Object.keys(group);
  if(keys.length>32)return false;
  for(const key of keys){
   if(!fields.test(key))continue;
   destinations++;
   if(!isEditorialSourceUrlAllowed(group[key]))return false;
  }
 }
 return destinations>0;
}
function isEditorialFeedLinkObjectAllowed(value:unknown):boolean {
 return isEditorialFeedDestinationObjectAllowed(value);
}
// A plural Atom link field must contain destinations, not arbitrary labels.
function isEditorialFeedLinksAllowed(value:unknown):boolean {
 if(value===undefined||value===null)return true;
 const allowed=(entry:unknown)=>isEditorialSourceUrlAllowed(entry)||isEditorialFeedLinkObjectAllowed(entry);
 return Array.isArray(value)?value.length<=24&&value.every(allowed):allowed(value);
}
// RSS enclosures are media destinations, even when an XML parser exposes
// URL attributes with @ or @_ prefixes. Metadata alone is not an enclosure.
function isEditorialEnclosuresAllowed(value:unknown):boolean {
 if(value===undefined||value===null)return true;
 const allowed=(entry:unknown):boolean=>{
  if(isEditorialSourceUrlAllowed(entry))return true;
  if(!entry||typeof entry!=='object'||Array.isArray(entry))return false;
  const record=entry as Record<string,unknown>;
  const keys=Object.keys(record).filter(key=>/^(?:@_?)?(?:url|href|src)$/iu.test(key));
  return keys.length>0&&keys.every(key=>isEditorialSourceUrlAllowed(record[key]));
 };
 return Array.isArray(value)?value.length<=24&&value.every(allowed):allowed(value);
}
function isEditorialStructuredFeedFieldAllowed(value:unknown, budget:{nodes:number}, depth=0, allowLabelPrefix=false):boolean {
 if(++budget.nodes>128||depth>4)return false;
 if(value===undefined||value===null)return true;
 if(typeof value==='string'){
  if(value.length>4096)return false;
  // Optional RSS captions and display labels are commonly empty.
  if(value.trim()==='')return true;
  // An unknown provider field can carry a destination with leading spaces,
  // invisible controls, or an encoded scheme. Detect it after decoding, but
  // validate the original value so disguised destinations cannot be retained.
  const decoded=decodeEditorialText(value);
  if(decoded===null)return false;
  const schemeProbe=decoded.normalize('NFKC')
   .replace(/[\u0000-\u0020\u007f]|\p{Default_Ignorable_Code_Point}/gu,'');
  // A root editorial label such as "Weather: today" is prose, not an URI.
  // Keep explicit destinations and unknown nested fields fail-closed, and
  // always screen known schemes even in a label with spaces after the colon.
  const prosePrefix=allowLabelPrefix&&/^[a-z][a-z0-9+.-]*:\s+\S/iu.test(value);
  const looksLikeDestination=(!prosePrefix&&/^(?:[a-z][a-z0-9+.-]*:|\/\/)/iu.test(value))||
   /^(?:(?:https?|javascript|vbscript|data|file|blob|ftp|mailto):|\/\/)/iu.test(schemeProbe);
  return looksLikeDestination
   ? isEditorialSourceUrlAllowed(value) : isEditorialTrendAllowed(value);
 }
 if(typeof value==='number')return Number.isFinite(value);
 if(typeof value==='boolean')return true;
 if(typeof value!=='object')return false;
 if(Array.isArray(value)){
  return value.length<=24 && value.every(entry=>isEditorialStructuredFeedFieldAllowed(entry,budget,depth+1));
 }
 const entries=Object.entries(value);
 return entries.length<=32&&entries.every(([key,entry])=>{
  // Feed labels may put an excluded brand or disguised URL in a JSON key,
  // while giving that key an innocuous value. Scan property names as well as
  // values before the observation can enter a snapshot or future raw store.
  // Scan camelCase and punctuation-separated aliases; fused adjacent tokens
  // also catch "x_videos_channel" without stripping the trailing boundary.
  // Limit the window to four tokens and the key to 100 characters.
  if(key.length>100)return false;
  const decodedKey=decodeEditorialText(key);
  if(decodedKey===null)return false;
  // Split camelCase after decoding too: an encoded capital or invisible
  // joiner can otherwise prevent the word boundary from being recognized.
  const normalizedKey=decodedKey.normalize('NFKC')
   .replace(/[\p{Cc}\p{Default_Ignorable_Code_Point}]/gu,'');
  // Separate acronym prefixes as well as ordinary camelCase: RSSNews and
  // APIPublisher must not hide a distinctive excluded source after decoding.
  for(const candidateKey of new Set([key,normalizedKey])){
   const spacedKey=candidateKey.replace(/([A-Z])([A-Z][a-z])/g,'$1 $2').replace(/([a-z0-9])([A-Z])/g,'$1 $2').replace(/[_.-]+/g,' ');
   const compactKey=spacedKey.replace(/\s+/gu,'');
   if(!isEditorialTrendAllowed(spacedKey)||
      (compactKey!==spacedKey&&!isEditorialTrendAllowed(compactKey)))return false;
   const pieces=spacedKey.trim().split(/\s+/u);
   for(let i=0;i<pieces.length;i++){
    let joined=pieces[i];
    for(let j=i+1;j<Math.min(i+4,pieces.length);j++){
     joined+=pieces[j];
     if(!isEditorialTrendAllowed(joined))return false;
    }
   }
  }
  // Recognize common snake-case and camelCase destination keys.
  // Unknown feed metadata must not smuggle source URLs into observations.
  // Apply the same destination rule to encoded, invisible or compatibility
  // variants of metadata keys; otherwise a relative URL can look like prose.
  const destinationKey=decodedKey.normalize('NFKC')
   .replace(/[\s\p{Cc}\p{Default_Ignorable_Code_Point}]/gu,'');
  // Plural URL aliases are destinations, not free-text metadata.
  // Restrict prefixes to common feed fields; do not treat unrelated metrics as links.
  const pluralDestinationKey=destinationKey.replace(/[_-]/gu,'');
  if(/^enclosures?$/iu.test(pluralDestinationKey)&&!isEditorialEnclosuresAllowed(entry))return false;
  if(/^(?:source|media|image|original|canonical|thumbnail|video|post|target|external|alternate|article|feed|audio|photo|attachment|enclosure)?(?:urls|hrefs|srcs|links|uris|permalinks)$/iu.test(pluralDestinationKey)&&
     !isEditorialFeedLinksAllowed(entry))return false;
  if(/(?:url|href|src|link|uri|permalink)$/iu.test(destinationKey)){
   if(typeof entry==='string')return isEditorialSourceUrlAllowed(entry);
   // Optional destinations can be absent, but a scalar URL field must not
   // bypass HTTPS validation by wrapping a relative path in an array or object.
   // Atom/RSS link objects are legitimate containers; their own href is screened.
   if(entry!==undefined&&entry!==null&&
      (!/^link$/iu.test(destinationKey)||!isEditorialFeedLinkObjectAllowed(entry)))return false;
  }
  const isRootLabel=depth===0&&/^(?:title|name|term|description|excerpt|summary|caption|content|subtitle|body|text)$/u.test(key);
  return isEditorialStructuredFeedFieldAllowed(entry,budget,depth+1,isRootLabel);
 });
}
/** Titles are labels, not documents. Fail closed on hidden or unfinished
 * markup before admitting an observation to any downstream raw-store adapter.
 * Keep ordinary comparisons such as "5 < 10" and complete inline formatting. */
function hasUnusableTitleMarkup(value:string):boolean {
 const decoded=decodeEditorialText(value);
 if(decoded===null)return true;
 if(/<\s*\/?\s*(?:style|template|noscript|head|title|textarea|iframe)\b/iu.test(decoded))return true;
 // A hidden element is not a visible headline. Reject it rather than
 // flattening its contents into a different label in the public archive.
 // Consume complete quoted values before examining attribute names.
 for(const match of decoded.replace(/<!--[\s\S]*?-->/gu,'').matchAll(/<[a-z](?:"[^"]*"|'[^']*'|[^<>"'])*>/giu)){
  const attributes=match[0].replace(/^<[a-z][^\s/>]*/iu,'');
  for(const attr of attributes.matchAll(/([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+)))?/gu)){
   const name=attr[1].toLowerCase();
   if(name==='hidden')return true;
   if(name==='style'){
    const style=decodeCssEscapes(attr[2]??attr[3]??attr[4]??'').replace(/\/\*[\s\S]*?\*\//gu,'');
    if(/(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*(?:hidden|collapse)|content-visibility\s*:\s*hidden)\s*(?:!\s*important\s*)?(?=;|$)/iu.test(style))return true;
   }
  }
 }
 const stripped=decoded.replace(/<!--[\s\S]*?-->|<\/?[a-z](?:"[^"]*"|'[^']*'|[^<>"'])*>/giu,'');
 return /<\s*(?:[a-z]|\/\s*[a-z]|!|\?)/iu.test(stripped);
}
/** Apply the same visible-title and markup admission rule to archive and draft inputs. */
export function isEditorialTitleAllowed(title:unknown):title is string {
 return isEditorialTrendAllowed(title)&&!hasUnusableTitleMarkup(title);
}
export function isEditorialObservationAllowed(item:EditorialObservation):boolean {
 if(!item||typeof item!=='object')return false;
 const title=item.title??item.name??item.term;
 if(!isEditorialTitleAllowed(title))return false;
 for(const field of ['title','name','term'] as const){
  const value=item[field];
  if(typeof value==='string'&&hasUnusableTitleMarkup(value))return false;
 }
 for(const field of ['title','name','term','source','artist','publisher','provider','channel','author','platform','byline'] as const){
  if(item[field]!==undefined&&!isEditorialTrendAllowed(item[field]))return false;
 }
 // Raw feeds often hide excluded source terms in captions, excerpts or bodies
 // while displaying a harmless title. Check them before any aggregation or
 // future raw persistence. Blank optional fields mean no supplied text.
 for(const field of ['description','excerpt','summary','caption','content','subtitle','body','text'] as const){
  const value=item[field];
  if(value!==undefined&&value!==null&&value!==''&&!isEditorialTrendAllowed(value))return false;
 }
 // Keep external media/source destinations distinct from the local detail URL,
 // but never admit an unsafe one simply because the headline was legitimate.
 // Common RSS/JSON feed aliases are screened as well: a clean title must not
 // allow an excluded source to pass through `permalink` or `thumbnail_url`.
 for(const field of ['url','sourceUrl','mediaUrl','imageUrl','originalUrl','link',
   'permalink','canonicalUrl','thumbnailUrl','videoUrl','postUrl',
   'source_url','media_url','image_url','original_url','video_url','thumbnail_url'] as const){
  const value=item[field];
  if(value!==undefined&&!isEditorialSourceUrlAllowed(value)&&
     !(field==='link'&&isEditorialFeedLinkObjectAllowed(value)))return false;
 }
 // Feed libraries expose media links as arrays/objects, not just flat URLs.
 // Unknown nested markup or source destinations must fail closed as well.
 const budget={nodes:0};
 for(const field of ['enclosure','enclosures','links','attachments','media',
   'media_content','media_thumbnail','image','thumbnail','media:content','media:thumbnail'] as const){
  if(!isEditorialStructuredFeedFieldAllowed(item[field],budget))return false;
 }
 // Fail closed for *every* extra provider field, not only known RSS aliases.
 // Shadow input may contain arbitrary nested JSON metadata. Validate the full
 // bounded envelope before a caller can persist an original observation;
 // this does not itself connect the live WordPress collector.
 if(!isEditorialStructuredFeedFieldAllowed(item,{nodes:0}))return false;
 return true;
}
export function filterTrendObservations<T extends EditorialObservation>(items:readonly T[]):T[] {
 return items.filter(isEditorialObservationAllowed);
}
