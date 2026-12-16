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
 lpar:'(',rpar:')',
 // HTML5 aliases for separators already screened by distinctive-brand matching.
 middot:'·',centerdot:'·',bullet:'•',underbar:'_',plus:'+'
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
// Leave newly exposed semicolon-terminated references intact for the next decode pass.
const LEGACY_LATIN_PATTERN=new RegExp('&('+Object.keys(LEGACY_LATIN_ENTITIES).join('|')+')(?!;)','g');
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
 }).replace(/&middot(?!;)/g,'·').replace(/&shy(?!;)/g,'\u00ad').replace(/&nbsp(?!;)/g,' ')
  // HTML text parsers recognize these legacy punctuation references without
  // a semicolon, including when immediately followed by a tag name. Resolve
  // them before the title and active-markup gates, not after admission.
  .replace(/&(?:lt|LT)(?!;)/g,'<').replace(/&(?:gt|GT)(?!;)/g,'>')
  .replace(/&(?:quot|QUOT)(?!;)/g,'"')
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
    /%[0-9a-f]{2}/i.test(decoded)||/\\(?:u\{|u[0-9a-f]{4}|x[0-9a-f]{2})/iu.test(decoded))return null;
 // Reject malformed UTF-16 and Unicode noncharacters before retaining feed text.
 // Valid supplementary characters remain intact.
 if(/[\uD800-\uDFFF]|\p{Noncharacter_Code_Point}/u.test(decoded))return null;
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
 // Distinct betting operator observed in Search Console archive queries.
 // Match the brand, not generic sports or unrelated numeric labels.
 'bet365','بيت 365','بت 365','بيت365','بت365',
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
const obfuscatedBrandPatterns=['onlyfans','pornhub','xvideos','xnxx','xhamster','redtube','youporn','bet365']
 // Some feeds separate every letter with whitespace rather than punctuation.
 // Keep this limited to distinctive source names to avoid broad false positives.
 .map(brand=>new RegExp('(?:^|[^\\p{L}\\p{N}])'+[...brand].join('[._·•/+\\s-]*')+'(?=$|[^\\p{L}\\p{N}])','u'));
/**
 * Reject executable URL schemes concealed in HTML link/media attributes.
 * WordPress archive titles, excerpts and draft bodies can contain raw or
 * entity-escaped markup; strip ASCII whitespace/control inside the scheme as
 * browsers may ignore it. This validates text without fetching any URL.
 */
/** CSS escapes, including quoted-string line continuations, must not conceal source schemes. */
function decodeCssEscapes(raw:string):string {
 return raw.replace(/\\([0-9a-f]{1,6})(?:\r\n|[\t\n\r\f ])?|\\(?:\r\n|[\r\n\f])|\\([^\r\n\f])/giu, (_match,hex:string|undefined,plain:string|undefined)=>{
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
 // Match localized Arabic-Indic and Eastern Arabic-Indic digits as their
 // ASCII equivalents only for editorial screening. Never rewrite display
 // text, ordinary numeric values, source destinations or stored raw rows.
 const probe=value.replace(/[\u0660-\u0669\u06f0-\u06f9]/gu,digit=>String(digit.charCodeAt(0)&0x0f));
 return patterns.some(p=>p.test(probe))||explicitArabicPattern.test(probe)||hasObfuscatedBrand(probe);
}
function hasExcludedIdnLabel(value:string):boolean {
 if(!value.includes('xn--'))return false;
 for(const match of value.matchAll(/(?:^|[^a-z0-9-])(xn--[a-z0-9-]{1,59})(?=$|[^a-z0-9-])/gu)){
  const label=domainToUnicode(match[1]);
  if(label&&hasExcludedLabel(normalizeTrendText(label)))return true;
 }
 return false;
}
const normalizeDestination=(value:string):string=>value.normalize('NFKC')
   .replace(/[\u0000-\u0020\u007f]|\p{Default_Ignorable_Code_Point}/gu,'')
   .toLowerCase();
 const unsafe=(value:string):boolean=>/^(?:javascript|vbscript|data|file|blob):/u.test(normalizeDestination(value));
// SVG presentation attributes can carry CSS functional IRIs, not just colors.
// Restrict this rule to real markup or explicitly identified markup metadata.
const isSvgPresentationAttribute=(name:string):boolean=>
 /^(?:fill|stroke|filter|clippath|mask|marker(?:start|mid|end)?|cursor)$/iu.test(name.replace(/[-_.]/gu,''));
function hasUnsafeCssDestination(value:string):boolean {
   // Lazy background values can be either bare URLs or CSS url() expressions.
   if(unsafe(value))return true;
   // Inline presentation values must not carry a stylesheet or at-rule.
   // XML/HTML adapters can collapse a style element into a style field.
   // Ignore complete quoted strings and comments: braces in a caption or
   // quoted asset URL are not CSS rule boundaries.
   const structural=value.replace(/\/\*[\s\S]*?\*\/|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'/gu,'');
   if(/[{}]|(?:^|;)\s*@/u.test(structural))return true;
   // CSS url() can carry an executable scheme hidden behind safe headlines.
   const css=normalizeDestination(value.replace(/\/\*[\s\S]*?\*\//gu,''));
   if(/url\((?:"|')?(?:javascript|vbscript|data|file|blob):/u.test(css))return true;
   // CSS image-set() also accepts quoted URLs without url(). Track function
   // nesting so unrelated content strings and nested type() labels stay inert.
   const imageSets:boolean[]=[];
   for(const token of css.matchAll(/"[^"]*"|'[^']*'|(?:[a-z_-][a-z0-9_-]*)?\(|\)/gu)){
    const part=token[0];
    if(part.endsWith('('))imageSets.push(/^(?:-webkit-)?image-set\($/u.test(part));
    else if(part===')')imageSets.pop();
    else if(imageSets.at(-1)&&unsafe(part.slice(1,-1)))return true;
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
 // Atom XHTML and SVG may retain qualified element names in XML payloads.
 // Active elements must not evade admission just by carrying a prefix.
 if(/<\s*\/?\s*(?:svg|xhtml|html):(?:script|object|embed|base|meta|style|link|iframe|frame|frameset|fencedframe|portal|animate(?:motion|transform|color)?|set|discard)(?=[\s/>])/iu.test(inspected))return true;
 // SVG SMIL can mutate or remove previously screened content after admission.
 // Block animation variants and discard, not static SVG paths or prose labels.
 if(/<\s*\/?\s*(?:animate(?:motion|transform|color)?|set|discard)(?=[\s/>])/iu.test(inspected))return true;
 // Stylesheet elements can fetch remote resources and change visible content
 // after admission; allow screened inline style attributes, not active stylesheets.
 if(/<\s*\/?\s*(?:style|link)(?=[\s/>])/iu.test(inspected))return true;
 // Embedded browsing contexts display an unscreened document even with HTTPS.
 // Retain ordinary links to the original source, not nested active documents.
 if(/<\s*\/?\s*(?:iframe|frame|frameset|fencedframe|portal)(?=[\s/>])/iu.test(inspected))return true;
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
  // XML Base changes how descendants resolve relative destinations. Apply
  // the same absolute HTTPS policy as structured XML metadata, including
  // inline SVG. Consume complete attribute values so a quoted editorial
  // label mentioning xml:base is not mistaken for a real attribute.
  const markupAttributes=tag[0].replace(/^<\s*[a-z][^\s/>]*/iu,'');
  for(const attr of markupAttributes.matchAll(/([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+)))?/gu)){
   const name=attr[1].toLowerCase();
   const value=attr[2]??attr[3]??attr[4];
   if(name==='xml:base'){
    if(typeof value!=='string'||/[<>]/u.test(value)||!isEditorialSourceUrlAllowed(value))return true;
   }else if(isSvgPresentationAttribute(name.replace(/^(?:svg|xhtml|html):/u,''))&&
      typeof value==='string'&&hasUnsafeCssDestination(value))return true;
  }
 }
 // A source can be embedded in responsive-image candidates, lazy-loading
 // attributes, a poster, or inline CSS without appearing in href/src.
 const attributes=/(?:^|[\s</])(href|src|srcset|data-srcset|imagesrcset|data-lazy-srcset|data-original-srcset|poster|data-poster|data-src|data-lazy-src|data-original|data-original-src|data-href|data-lazy-href|data-url|data-link|data-bg|data-background|data-background-image|data-lazy-background|ping|attributionsrc|xlink:href|action|formaction|background|cite|longdesc|style)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/giu;
 for(const match of inspected.matchAll(attributes)){
  const name=match[1].toLowerCase();
  const value=match[2]??match[3]??match[4]??'';
  if(name==='srcset'||name==='data-srcset'||name==='imagesrcset'||name==='data-lazy-srcset'||name==='data-original-srcset'){
   // Each candidate is a separate URL; checking only the start of the whole
   // attribute misses an unsafe second candidate after a legitimate first.
   if(value.split(',').some(unsafe))return true;
  }else if(name==='ping'||name==='attributionsrc'){
   // HTML URL lists can contain a second destination after a safe first one.
   if(value.split(/[\t\n\f\r ]+/u).some(unsafe))return true;
  }else if(name==='style'||name==='data-bg'||name==='data-background'||name==='data-background-image'||name==='data-lazy-background'){
   if(hasUnsafeCssDestination(value))return true;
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
 // Bidirectional controls can disguise the displayed source path or query.
 if(typeof value!=='string'||value.length>2048||/[\s\p{Cc}]|\p{Bidi_Control}/u.test(value))return false;
 // The URL parser repairs malformed schemes/backslashes and removes dot
 // segments. Screen the retained original before any such normalization.
 if(!/^https:\/\/[^/?#\\]/iu.test(value)||value.includes('\\')||
    !isEditorialTrendAllowed(value))return false;
 // The editorial decoder also resolves HTML entities; check controls there
 // before URL parsing, which only handles percent encoding.
 // Reject decoded backslashes too: downstream URL parsers can interpret
 // them as path separators even though the original link looks harmless.
 const editorialDecoded=decodeEditorialText(value);
 if(editorialDecoded===null||editorialDecoded.includes('\\')||/\p{Cc}|\p{Bidi_Control}/u.test(editorialDecoded))return false;
 // URL silently discards empty userinfo (`@` or `:@`). Reject any raw
 // authority credential delimiter, without touching @ in paths or queries.
 if(value.slice(8).split(/[/?#]/u,1)[0].includes('@'))return false;
 let url:URL;
 try {url=new URL(value);}catch{return false;}
 if(url.protocol!=='https:'||!url.hostname||url.username||url.password)return false;
 // An observation's original source must be an external named HTTPS site.
 // Reject loopback, private DNS zones, IP literals (including IPv6 and
 // alternate IPv4 spellings normalized by URL), and single-label intranet
 // names before aggregation. These links are never fetched here.
 // A single trailing DNS root dot is valid; repeated dots are empty labels.
 // Check before trimming, including dots normalized from percent/IDNA input.
 if(url.hostname.endsWith('..'))return false;
 const host=url.hostname.toLowerCase().replace(/\.+$/u,'');
 // Special-use names cannot be normal public media destinations. Check
 // label boundaries so legitimate names such as local-news.example.com
 // are not rejected. URL already converts international names to ASCII.
 const reserved=/(?:^|\.)(?:localhost|local|internal|test|invalid|example|onion|home\.arpa|alt)$/u;
 if(host.length>253||!host.includes('.')||reserved.test(host)||
    /^\d{1,3}(?:\.\d{1,3}){3}$/u.test(host)||host.startsWith('[')||
    host.split('.').some(label=>!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(label)))return false;
 // Retain the original URL too: URL parsing removes dot segments, which
 // could otherwise hide encoded controls from the bounded decoding checks.
 const raw=[url.hostname,url.pathname,url.search,url.hash,value].join(' ');
 let decoded=raw;
 for(let i=0;i<6;i++){
  if(!isEditorialTrendAllowed(decoded)||decoded.includes('\\')||/\p{Cc}|\p{Bidi_Control}/u.test(decoded))return false;
  const spaced=decoded.replace(/\+/g,' ');
  let next:string;
  // The original URL must decode cleanly. On later passes a literal percent
  // produced by %25 is valid data, not a new malformed URI escape.
  // Still inspect any remaining encoded layer or newly exposed plus separator.
  try{next=i===0||/%[0-9a-f]{2}/i.test(spaced)?decodeURIComponent(spaced):spaced;}catch{return false;}
  if(next===decoded)return true;
  decoded=next;
 }
 // Reject a remaining nested escape instead of accepting partially decoded input.
 return isEditorialTrendAllowed(decoded)&&!/%[0-9a-f]{2}/i.test(decoded)&&!decoded.includes('\\')&&!/\p{Cc}|\p{Bidi_Control}/u.test(decoded);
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
function isEditorialFeedDestinationObjectAllowed(value:unknown,allowSrc=false,allowMissingDestination=false):boolean {
 if(!value||typeof value!=='object'||Array.isArray(value))return false;
 const record=value as Record<string,unknown>;
 const fields=allowSrc?/^(?:@_?)?(?:href|url|src)$/iu:/^(?:@_?)?(?:href|url)$/iu;
 const groups=[record];
 for(const key of ['$','_attributes']){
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
   // RSS link text can be represented by #text, _text or xml2js's _ in XML-to-JSON.
   // Only direct link text is a destination; enclosure metadata is unchanged.
   // Apply the same decoded-key policy as the recursive metadata guard.
   // A valid href must not mask an encoded or invisible text destination.
   if(key.length>100)return false;
   const textKey=!allowSrc&&group===record
    ?decodeEditorialText(key)?.normalize('NFKC').replace(/[\s\p{Cc}\p{Default_Ignorable_Code_Point}]/gu,'')
    :undefined;
   const xmlLinkText=textKey==='#text'||textKey==='_text'||textKey==='_';
   if(!fields.test(key)&&!xmlLinkText)continue;
   destinations++;
   if(!isEditorialSourceUrlAllowed(group[key]))return false;
  }
 }
 return destinations>0||allowMissingDestination;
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
// Repeated unqualified XML link elements can arrive as a nonempty array.
// Keep singular null/empty values and malformed mixed arrays rejected.
function isEditorialSingularFeedLinkAllowed(value:unknown):boolean {
 return value!==undefined&&value!==null&&
  (!Array.isArray(value)||value.length>0)&&isEditorialFeedLinksAllowed(value);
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
// Media RSS content can use a direct media URL or a player subelement.
 // Metadata alone is not a media destination. Screen a player even when a
 // direct URL is present, including namespace-stripped XML representations.
function isEditorialMediaContentObjectAllowed(value:object):boolean {
 const record=value as Record<string,unknown>;
 let hasPlayer=false;
 for(const [key,entry] of Object.entries(record)){
  const decoded=decodeEditorialText(key);
  if(decoded===null)return false;
  const alias=decoded.normalize('NFKC').replace(/[\s\p{Cc}\p{Default_Ignorable_Code_Point}]/gu,'')
   .replace(/^@_?/u,'').replace(/[_.-]/gu,'');
  if(!/^(?:media:?)?player$/iu.test(alias))continue;
  if(entry===undefined||entry===null||(Array.isArray(entry)&&entry.length===0)||
     !isEditorialEnclosuresAllowed(entry))return false;
  hasPlayer=true;
 }
 // A valid player can replace a missing direct URL, but must never mask
 // malformed direct attributes or invalid XML attribute dictionaries.
 return isEditorialFeedDestinationObjectAllowed(value,true,hasPlayer);
}
// Responsive-image fields in JSON/XML are lists of destinations, not prose.
// Bound the candidate count and require a screened absolute HTTPS URL for
// every candidate, including those following a legitimate first image.
function isEditorialFeedSrcsetAllowed(value:unknown):boolean {
 if(value===undefined||value===null)return true;
 if(typeof value!=='string'||value.length>4096)return false;
 if(value.trim()==='')return true;
 const candidates=value.split(',');
 if(candidates.length>24)return false;
 return candidates.every(candidate=>{
  const match=/^(\S+)(?:[\t ]+([1-9]\d*w|(?:\d+(?:\.\d+)?|\.\d+)x))?$/u.exec(candidate.trim());
  if(!match||!isEditorialSourceUrlAllowed(match[1]))return false;
  const descriptor=match[2];
  return descriptor===undefined||(Number.isFinite(Number(descriptor.slice(0,-1)))&&Number(descriptor.slice(0,-1))>0);
 });
}
// Structured HTML-derived metadata can also carry space-separated external
// destinations. Validate each one before preserving the raw observation.
function isEditorialFeedUrlListAllowed(value:unknown):boolean {
 if(value===undefined||value===null)return true;
 if(typeof value!=='string'||value.length>4096)return false;
 const trimmed=value.replace(/^[\t\n\f\r ]+|[\t\n\f\r ]+$/gu,'');
 if(trimmed==='')return true;
 const destinations=trimmed.split(/[\t\n\f\r ]+/u);
 return destinations.length<=24&&destinations.every(isEditorialSourceUrlAllowed);
}
// RSS 2.0 GUID objects retain the isPermaLink attribute. With the
// attribute absent or true the text is a destination; false is an opaque ID.
// Keep bare unqualified GUIDs compatible with adapters that discard attributes.
function isEditorialRssGuidObjectAllowed(value:unknown):boolean {
 if(!value||typeof value!=='object'||Array.isArray(value))return false;
 const record=value as Record<string,unknown>;
 let identifier:string|undefined;
 let permalink:boolean|undefined;
 const read=(group:Record<string,unknown>,attributes:boolean):boolean=>{
  const entries=Object.entries(group);
  if(entries.length>8)return false;
  for(const [key,entry] of entries){
   if(key.length>100)return false;
   if(!attributes&&(key==='$'||key==='_attributes')){
    if(!entry||typeof entry!=='object'||Array.isArray(entry)||
       !read(entry as Record<string,unknown>,true))return false;
    continue;
   }
   const decoded=decodeEditorialText(key);
   if(decoded===null)return false;
   const name=decoded.normalize('NFKC').replace(/[\s\p{Cc}\p{Default_Ignorable_Code_Point}]/gu,'');
   if(/^(?:@_?)?isPermaLink$/iu.test(name)){
    const flag=entry===true||entry==='true'?true:entry===false||entry==='false'?false:undefined;
    if(flag===undefined||(permalink!==undefined&&permalink!==flag))return false;
    permalink=flag;
   }else if(!attributes&&/^(?:#text|_text|_|text)$/u.test(name)){
    if(typeof entry!=='string'||identifier!==undefined)return false;
    identifier=entry;
   }else return false;
  }
  return true;
 };
 if(!read(record,false)||identifier===undefined||identifier.length>4096)return false;
 if(permalink!==false)return isEditorialSourceUrlAllowed(identifier);
 // An opaque ID is not a link, but still screen excluded labels and any
 // explicit URL/scheme. Permit the standard tag and URN identifier forms.
 if(!isEditorialTrendAllowed(identifier))return false;
 const decoded=decodeEditorialText(identifier);
 if(decoded===null||/\p{Cc}|\p{Bidi_Control}/u.test(decoded))return false;
 const probe=decoded.normalize('NFKC').replace(/[\u0000-\u0020\u007f]|\p{Default_Ignorable_Code_Point}/gu,'');
 if(/^(?:tag:|urn:)/iu.test(probe))return /^(?:tag:|urn:)[^\s\p{Cc}]+$/iu.test(identifier);
 if(/^(?:[a-z][a-z0-9+.-]*:|\/\/)/iu.test(probe))return isEditorialSourceUrlAllowed(identifier);
 return true;
}
/** Media RSS audience signals; use a bounded, exact scalar/attribute representation. */
function isEditorialMediaRatingAllowed(value:unknown,legacy:boolean):boolean{
 if(value===undefined||value===null)return true;
 const values=Array.isArray(value)?value:[value];
 if(!values.length||values.length>24)return false;
 return values.every(item=>{
  let rating=item,scheme='urn:simple',hasScheme=false;
  if(item!==null&&typeof item==='object'&&!Array.isArray(item)){
   let hasText=false;
   const fields=Object.entries(item);
   if(fields.length>3)return false;
   for(const [key,entry] of fields){
    if(['_','#text','_text','text'].includes(key)){
     if(hasText)return false;
     hasText=true;rating=entry;
    }else if(['scheme','@scheme','@_scheme','$','_attributes'].includes(key)){
     if(legacy||hasScheme)return false;
     hasScheme=true;
     let candidate=entry;
     if(key==='$'||key==='_attributes'){
      if(!entry||typeof entry!=='object'||Array.isArray(entry))return false;
      const attrs=Object.entries(entry);
      if(attrs.length!==1||!['scheme','@scheme','@_scheme'].includes(attrs[0][0]))return false;
      candidate=attrs[0][1];
     }
     if(typeof candidate!=='string')return false;
     scheme=candidate.trim().toLowerCase();
    }else return false;
   }
   if(!hasText)return false;
  }
  if(legacy&&rating===false)return true;
  if(typeof rating!=='string')return false;
  const label=rating.trim().toLowerCase();
  if(legacy)return label==='false';
  if(scheme==='urn:simple')return label==='nonadult';
  if(scheme==='urn:mpaa')return ['g','pg','pg-13'].includes(label);
  if(scheme==='urn:v-chip')return ['tv-y','tv-y7','tv-y7-fv','tv-g','tv-pg','c','c8','g','pg'].includes(label);
  // Unknown or mature ratings require review; never assume they are clean.
  return false;
 });
}
function isEditorialStructuredFeedFieldAllowed(value:unknown, budget:{nodes:number}, depth=0, allowLabelPrefix=false, xmlAttributeGroup=false, itunesNamespace=false, mediaNamespace=false, podcastNamespace=false, feedNamespace=''):boolean {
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
  return value.length<=24 && value.every(entry=>isEditorialStructuredFeedFieldAllowed(entry,budget,depth+1,false,false,itunesNamespace,mediaNamespace,podcastNamespace,feedNamespace));
 }
 const entries=Object.entries(value);
 return entries.length<=32&&entries.every(([key,entry])=>{
  // Feed labels may put an excluded brand or disguised URL in a JSON key,
  // while giving that key an innocuous value. Scan property names as well as
  // values before the observation can enter a snapshot or future raw store.
  // Scan camelCase and punctuation-separated aliases; fused adjacent tokens
  // also catch "x_videos_channel" without stripping the trailing boundary.
  // Limit the window to four tokens and the key to 100 characters.
  // xml2js uses "_" as its default character-data key, not a label.
  // Only accept a scalar text node; recognized link objects additionally
  // validate its value as a destination before reaching this recursion.
  if(key==='_')return typeof entry==='string'&&
   isEditorialStructuredFeedFieldAllowed(entry,budget,depth+1);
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
  // XML Base controls how a downstream parser resolves relative destinations.
  // Treat it as an explicit source URL, not a free-text metadata label.
  // Require a screened absolute HTTPS base even inside XML attribute groups.
  // Some XML-to-JSON adapters flatten namespace separators or use camelCase.
  if(/^xml(?::|_|-|\.)?base$/iu.test(destinationKey.replace(/^@_?/u,''))||
     (feedNamespace==='xml'&&/^base$/iu.test(destinationKey.replace(/^@_?/u,'')))){
   return isEditorialSourceUrlAllowed(entry);
  }
  // Plural URL aliases are destinations, not free-text metadata.
  // Restrict prefixes to common feed fields; do not treat unrelated metrics as links.
  // XML parsers may prefix plural attributes with @ or @_. Apply the
  // same destination validation instead of treating their values as prose.
  // Recognize the standard Atom, RSS and Media RSS namespace prefixes as well.
  // Flattened XML/JSON adapters also use dot-separated namespace paths.
  const compactDestinationKey=destinationKey.replace(/^@_?/u,'').replace(/[_.-]/gu,'');
  // HTML-to-JSON adapters may preserve the namespace on the same attributes.
  // Apply the existing exact attribute rules after stripping that prefix too;
  // e.g. html:srcset, html:ping, html:poster and html:srcdoc are not prose.
  const qualifiedAttribute=/^(?:@_?)?(?:svg|xhtml)[:_.-]/iu.test(destinationKey);
  const pluralDestinationKey=qualifiedAttribute
   ?destinationKey.replace(/^(?:@_?)?(?:svg|xhtml)[:_.-]/iu,'').replace(/[_.-]/gu,'')
   :compactDestinationKey.replace(/^(?:atom|rss|media|html):?/iu,'');
  // HTML adapters may flatten a meta refresh into http-equiv and content.
  // The markup gate already excludes meta elements; reject the equivalent
  // redirect directive before it can enter raw storage or historical replay.
  if(/^httpequiv$/iu.test(pluralDestinationKey)){
   if(entry!==undefined&&entry!==null){
    if(typeof entry!=='string')return false;
    const directive=decodeEditorialText(entry);
    if(directive===null||/^refresh$/iu.test(directive.normalize('NFKC')
       .replace(/[\s\p{Cc}\p{Default_Ignorable_Code_Point}]/gu,'')))return false;
   }
  }
  // A structured GUID carries RSS permalink semantics, not generic prose.
  if(/^(?:rss:?)?guid$/iu.test(compactDestinationKey)){
   if(entry===undefined||entry===null)return true;
   if(typeof entry==='object')return isEditorialRssGuidObjectAllowed(entry);
   if(/^rss:?guid$/iu.test(compactDestinationKey)||(feedNamespace==='rss'&&/^guid$/iu.test(compactDestinationKey)))return isEditorialSourceUrlAllowed(entry);
   // Bare unqualified GUIDs may have lost isPermaLink during parsing.
  }
  // RSS 1.0/RDF adapters expose item identity and linked resources through
  // rdf:about and rdf:resource rather than href. Never retain a relative,
  // excluded or non-HTTPS destination as ordinary feed prose. Keep generic
  // about/resource labels and rdf:ID (an identifier, not a URL) unchanged.
  if(/^rdf:?(?:about|resource)$/iu.test(compactDestinationKey)||
     (feedNamespace==='rdf'&&/^(?:about|resource)$/iu.test(compactDestinationKey))){
   return entry===undefined||entry===null||isEditorialSourceUrlAllowed(entry);
  }
  // Parsed HTML can lose its tag wrapper while retaining executable event
  // attributes. Match explicit HTML namespace fields and common event
  // attributes in XML attribute representations, not ordinary feed labels
  // such as online, onboarding or a caption mentioning an event.
  const htmlEvent=/^(?:@_?)?(?:html|svg|xhtml)[:_.-]on[a-z][a-z0-9_-]*$/iu.test(destinationKey);
  const eventName=destinationKey.replace(/^@_?/u,'');
  // Explicit parsed HTML elements must not bypass the equivalent markup gate.
  // A null field represents absence; even an empty serialized element exists.
  const htmlElementName=eventName.replace(/^html[:_.-]/iu,'');
  // Explicit SVG/XHTML qualified elements are also active markup, even
  // when an XML adapter strips the tag wrapper or groups by namespace.
  const qualifiedMarkup=/^(?:svg|xhtml)[:_.-]/iu.test(eventName);
  const qualifiedElementName=eventName.replace(/^(?:svg|xhtml)[:_.-]/iu,'');
  if(!xmlAttributeGroup&&!/^@/u.test(destinationKey)&&qualifiedMarkup&&
     /^(?:script|object|embed|base|meta|style|link|iframe|frame|frameset|fencedframe|portal|animate(?:motion|transform|color)?|set|discard)$/iu.test(qualifiedElementName)){
   return entry===undefined||entry===null;
  }
  const explicitHtmlElement=!xmlAttributeGroup&&!/^@/u.test(destinationKey)&&
   (feedNamespace==='html'||/^html[:_.-]/iu.test(eventName));
  if(explicitHtmlElement&&/^(?:script|object|embed|base|meta|link|iframe|frame|frameset|fencedframe|portal|animate(?:motion|transform|color)?|set|discard)$/iu.test(htmlElementName)){
   return entry===undefined||entry===null;
  }
  const knownEvent=/^on(?:abort|animation(?:start|end|iteration|cancel)|beforeinput|beforeunload|blur|change|click|contextmenu|copy|cut|dblclick|drag(?:start|end|enter|leave|over)?|drop|error|focus(?:in|out)?|input|key(?:down|up|press)|load|message|mouse(?:down|up|move|over|out|enter|leave)|paste|pointer(?:down|up|move|over|out|enter|leave|cancel)|reset|resize|scroll|submit|touch(?:start|end|move|cancel)|transition(?:start|end|run|cancel)|unload|wheel)$/iu.test(eventName);
  // Explicit HTML groups follow the same open-ended on* rule as markup and
  // namespaced attributes. The finite known-event list is only for ambiguous
  // XML attributes, where ordinary labels must not be mistaken for handlers.
  const groupedHtmlEvent=feedNamespace==='html'&&/^on[a-z][a-z0-9_-]*$/iu.test(eventName);
  if(htmlEvent||groupedHtmlEvent||((xmlAttributeGroup||/^@/u.test(destinationKey))&&knownEvent)){
   return entry===undefined||entry===null;
  }
  // Flattened HTML adapters may preserve embedded documents and per-button
  // submission destinations outside markup. The markup guard cannot see those
  // attributes once parsed into JSON. Never admit an embedded document;
  // require a screened absolute URL for an explicit formaction destination.
  if(/^srcdoc$/iu.test(pluralDestinationKey)){
   return entry===undefined||entry===null||entry==='';
  }
  if(/^formaction$/iu.test(pluralDestinationKey)){
   return entry===undefined||entry===null||isEditorialSourceUrlAllowed(entry);
  }
  // XML-to-JSON can preserve inline CSS without its original style= wrapper.
  // Use the same executable-destination scanner as HTML markup. Do not
  // reinterpret an ordinary editorial field named style as CSS.
  const explicitStyle=/^(?:@_?(?:html[:_.-]?)?|html[:_.-]?)style$/iu.test(destinationKey);
  const explicitPresentation=(qualifiedAttribute&&isSvgPresentationAttribute(pluralDestinationKey))||
   (feedNamespace==='html'&&isSvgPresentationAttribute(eventName));
  if(explicitStyle||explicitPresentation||(qualifiedAttribute&&/^style$/iu.test(pluralDestinationKey))||((feedNamespace==='html'||xmlAttributeGroup)&&/^style$/iu.test(destinationKey))){
   if(entry===undefined||entry===null||entry==='')return true;
   if(typeof entry!=='string'||entry.length>4096)return false;
   const decodedStyle=decodeEditorialText(entry);
   return decodedStyle!==null&&!hasUnsafeCssDestination(decodeCssEscapes(decodedStyle))&&
     isEditorialTrendAllowed(entry);
  }
  // These HTML attributes are destinations in markup, but their bare names
  // can also be ordinary editorial metadata. Require a screened absolute URL
  // only when the adapter explicitly identifies an attribute or HTML field.
  const explicitHtmlDestination=/^(?:@_?(?:html[:_.-]?)?|html[:_.-]?)(?:action|cite|background)$/iu.test(destinationKey);
  if(explicitHtmlDestination||(qualifiedAttribute&&/^(?:action|cite|background)$/iu.test(pluralDestinationKey))||((feedNamespace==='html'||xmlAttributeGroup)&&/^(?:action|cite|background)$/iu.test(destinationKey))){
   return entry===undefined||entry===null||isEditorialSourceUrlAllowed(entry);
  }
  // HTML-derived feed adapters may preserve video poster or image longdesc
  // attributes as plain metadata instead of href/src. These are destinations,
  // never prose: require an individually screened absolute HTTPS URL.
  // Do not apply the rule to ambiguous generic fields such as background.
  if(/^(?:poster|dataposter|videoposter|longdesc|imagelongdesc)$/iu.test(pluralDestinationKey)){
   return entry===undefined||entry===null||isEditorialSourceUrlAllowed(entry);
  }
  // HTML adapters also flatten lazy image destinations into data-* keys.
  // Match the existing HTML attribute policy without treating generic
  // background or original editorial labels as URLs.
  if(/^(?:dataoriginal|databg|databackground|databackgroundimage|datalazybackground)$/iu.test(pluralDestinationKey)){
   return entry===undefined||entry===null||isEditorialSourceUrlAllowed(entry);
  }
  // RSS/Media RSS and JSON adapters also expose images or thumbnails as
  // bare URL strings. A relative path or plain hostname in these fields
  // must not be retained as prose; structured objects still undergo the
  // existing recursive checks (including RSS image captions and titles).
  // Repeated image/thumbnail elements and Media RSS content may be
  // represented as arrays of bare destinations instead of URL objects.
  // Validate every scalar candidate before recursion; keep ordinary
  // article content as prose and structured media captions unchanged.
  // Namespace-grouped XML adapters omit the repeated media prefix.
  // Apply the same destination contract to direct children of media/group/content,
  // without reinterpreting ordinary editorial fields or XML attribute labels.
  const groupedMedia=mediaNamespace&&!xmlAttributeGroup;
  const mediaContent=/^media:?content$/iu.test(compactDestinationKey)||
   (groupedMedia&&/^content$/iu.test(compactDestinationKey));
  if(/^(?:image|thumbnail)$/iu.test(pluralDestinationKey)||mediaContent){
   const candidates=Array.isArray(entry)?entry:[entry];
   if(candidates.length>24||candidates.some(candidate=>
    candidate!==undefined&&candidate!==null&&
    (typeof candidate==='string'
     ?candidate.trim()!==''&&!isEditorialSourceUrlAllowed(candidate)
     :typeof candidate!=='object'||Array.isArray(candidate)||
       (mediaContent&&!isEditorialMediaContentObjectAllowed(candidate)))))return false;
   // Structured media objects still pass through the bounded recursive gate.
  }
  // Media RSS audience ratings are distinct from ordinary editorial ratings.
  // Screen explicit provider classifications before any raw storage or replay.
  if(/^media:?(?:rating|adult)$/iu.test(compactDestinationKey)||
     (mediaNamespace&&/^(?:rating|adult)$/iu.test(compactDestinationKey))){
   return isEditorialMediaRatingAllowed(entry,/adult$/iu.test(compactDestinationKey));
  }
  // Apple Podcasts content ratings are provider-supplied moderation signals.
  // Reject explicit episodes before raw persistence, not only on display.
  // Scope this to the iTunes namespace; generic editorial labels stay intact.
  if(/^itunes:?explicit$/iu.test(compactDestinationKey)||(itunesNamespace&&/^explicit$/iu.test(compactDestinationKey))){
   if(entry===undefined||entry===null||entry===false)return true;
   // XML adapters may wrap a plain text element in the character-data key.
   // Admit only an unambiguous scalar wrapper: conflicting attributes,
   // extra fields and repeated ratings must remain fail-closed.
   let ratingValue:unknown=entry;
   if(typeof entry==='object'&&!Array.isArray(entry)){
    const keys=Object.keys(entry);
    if(keys.length!==1||keys[0]!=='_')return false;
    ratingValue=(entry as Record<string,unknown>)._;
   }
   if(typeof ratingValue!=='string')return false;
   const rating=ratingValue.trim().toLowerCase();
   return rating==='false'||rating==='no'||rating==='clean';
  }
  // Apple Podcasts RSS artwork is an explicit destination even when an XML
  // adapter flattens the itunes:image element into a scalar or attribute object.
  // Require a real screened HTTPS destination; never treat it as caption text.
  // Unqualified image labels and unrelated podcast metadata retain their rules.
  if(/^itunes:?image$/iu.test(compactDestinationKey)||
     (itunesNamespace&&!xmlAttributeGroup&&/^image$/iu.test(compactDestinationKey))){
   if(!(entry===undefined||entry===null||
    ((!Array.isArray(entry)||entry.length>0)&&isEditorialEnclosuresAllowed(entry))))return false;
   // A valid artwork destination does not exempt accompanying captions,
   // unknown properties or nested XML attributes from the editorial gate.
   // Continue through the same bounded recursion as other media objects.
  }
  // Podcasting 2.0 transcript and chapter documents are external destinations.
  // Require a real screened URL in flattened or structured representations;
  // an ordinary transcript or chapters field can still be editorial text.
  if(/^podcast:?(?:transcript|chapters)$/iu.test(compactDestinationKey)||
     (podcastNamespace&&!xmlAttributeGroup&&/^(?:transcript|chapters)$/iu.test(compactDestinationKey))){
   if(!(entry===undefined||entry===null||
    ((!Array.isArray(entry)||entry.length>0)&&isEditorialEnclosuresAllowed(entry))))return false;
   // Continue recursively: accompanying metadata is not exempt.
  }
  // JSON Feed uses banner_image for an item illustration. Unlike a caption,
  // this field must carry a screened absolute destination. Recognize explicit
  // JSON Feed icon/favicon/image aliases without changing generic icon labels.
  if(/^bannerimage$/iu.test(compactDestinationKey)||
     /^jsonfeed:?(?:bannerimage|image|icon|favicon)$/iu.test(compactDestinationKey)||
     (feedNamespace==='jsonfeed'&&/^(?:bannerimage|image|icon|favicon)$/iu.test(compactDestinationKey))){
   return entry===undefined||entry===null||isEditorialSourceUrlAllowed(entry);
  }
  // Atom feed icon and logo are IRI destinations. Explicitly namespaced
  // variants must not be retained as free-text relative paths or objects.
  // Leave generic logo/icon labels alone; only screen Atom feed metadata.
  if(/^atom:?(?:icon|logo)$/iu.test(compactDestinationKey)||
     (feedNamespace==='atom'&&/^(?:icon|logo)$/iu.test(compactDestinationKey))){
   return entry===undefined||entry===null||isEditorialSourceUrlAllowed(entry);
  }
  // RSS comments and the Well-Formed Web comment feed/API elements
  // carry destinations, not counts or prose. Require a screened absolute
  // URL for explicit namespace aliases; preserve generic comments and
  // slash:comments (a numeric count) without changing their semantics.
  if(/^(?:rss:?comments|wfw:?comment(?:rss)?)$/iu.test(compactDestinationKey)||
     (feedNamespace==='rss'&&/^comments$/iu.test(compactDestinationKey))||
     (feedNamespace==='wfw'&&/^comment(?:rss)?$/iu.test(compactDestinationKey))){
   return entry===undefined||entry===null||isEditorialSourceUrlAllowed(entry);
  }
  // Open Graph and Twitter Card adapters flatten media properties into
  // namespaced keys. Screen exact destination aliases without treating
  // descriptive properties (e.g. og:image:alt or twitter:card) as URLs.
  if(/^(?:(?:og|opengraph):?(?:image|video|audio)|twitter:?(?:image|player)(?::?stream)?)$/iu.test(compactDestinationKey)){
   return entry===undefined||entry===null||isEditorialSourceUrlAllowed(entry);
  }
  // Namespace-grouped social metadata can carry the same destinations as
  // flattened Open Graph and Twitter Card properties. Validate explicit
  // media/player values, including structured URL objects, without treating
  // generic video/audio/player labels outside these namespaces as links.
  const groupedSocialMedia=((feedNamespace==='og'||feedNamespace==='opengraph')&&
    /^(?:image|video|audio)$/iu.test(compactDestinationKey))||
   (feedNamespace==='twitter'&&/^(?:image|player|player:?stream)$/iu.test(compactDestinationKey));
  if(groupedSocialMedia&&entry!==undefined&&entry!==null&&
     ((Array.isArray(entry)&&entry.length===0)||!isEditorialEnclosuresAllowed(entry)))return false;
  if(feedNamespace==='twitterplayer'&&/^stream$/iu.test(compactDestinationKey)){
   return entry===undefined||entry===null||isEditorialSourceUrlAllowed(entry);
  }
  // Responsive-image aliases can contain multiple external URLs. Do not
  // let a relative or unsafe later candidate pass as generic text.
  if(/^(?:(?:data)?(?:lazy|original)?|image)srcset$/iu.test(pluralDestinationKey)){
   return isEditorialFeedSrcsetAllowed(entry);
  }
  if(/^(?:ping|attributionsrc)$/iu.test(pluralDestinationKey)){
   return isEditorialFeedUrlListAllowed(entry);
  }
  // Media RSS player elements point to an external player, not descriptive
  // prose. Screen scalar, repeated and XML attribute representations before
  // raw persistence. Do not reinterpret ordinary fields such as player names.
  if((/^media:?player$/iu.test(compactDestinationKey)||
     (groupedMedia&&/^player$/iu.test(compactDestinationKey)))&&!isEditorialEnclosuresAllowed(entry))return false;
  // An absent optional thumbnail can be represented by blank scalar text.
  // Nonempty thumbnail entries must have real destinations; metadata-only
  // objects and malformed mixed arrays still fail closed before storage.
  if((/^media:?thumbnail$/iu.test(compactDestinationKey)||
      (groupedMedia&&/^thumbnail$/iu.test(compactDestinationKey)))&&
     !(typeof entry==='string'&&entry.trim()==='')&&
     !isEditorialEnclosuresAllowed(entry))return false;
  // JSON Feed attachments (and the top-level observation attachment alias)
  // represent media destinations, not prose. Relative strings and objects
  // without a destination previously passed generic metadata validation.
  // Keep absent or empty attachment lists valid and recurse over metadata.
  if((/^jsonfeed:?attachments$/iu.test(compactDestinationKey)||
      ((depth===0||feedNamespace==='jsonfeed')&&/^attachments$/iu.test(compactDestinationKey)))&&
     !isEditorialEnclosuresAllowed(entry))return false;
  if(/^enclosures?$/iu.test(pluralDestinationKey)&&!isEditorialEnclosuresAllowed(entry))return false;
  if(/^(?:source|media|image|original|canonical|thumbnail|video|post|target|external|alternate|article|feed|audio|photo|attachment|enclosure)?(?:urls|hrefs|srcs|links|uris|permalinks)$/iu.test(pluralDestinationKey)&&
     !(/srcs$/iu.test(pluralDestinationKey)?isEditorialEnclosuresAllowed(entry):isEditorialFeedLinksAllowed(entry)))return false;
  // Repeated Atom/RSS link elements can be represented by the singular XML key.
  // Validate every destination, including structured attributes, before recursion.
  const namespacedLink=/^(?:atom|rss):?link$/iu.test(compactDestinationKey);
  if(namespacedLink&&((Array.isArray(entry)&&entry.length===0)||!isEditorialFeedLinksAllowed(entry)))return false;
  if(!namespacedLink&&/(?:url|href|src|link|uri|permalink)$/iu.test(destinationKey)){
   if(typeof entry==='string')return isEditorialSourceUrlAllowed(entry);
   // Optional destinations can be absent, but a scalar URL field must not
   // bypass HTTPS validation by wrapping a relative path in an array or object.
   // Atom/RSS link objects are legitimate containers; their own href is screened.
   if(entry!==undefined&&entry!==null&&
      (!/^link$/iu.test(destinationKey)||!isEditorialSingularFeedLinkAllowed(entry)))return false;
  }
  const isRootLabel=depth===0&&/^(?:title|name|term|description|excerpt|summary|caption|content|subtitle|body|text)$/u.test(key);
  // XML attribute dictionaries can add one scalar metadata leaf at depth five.
  // Do not extend object/array nesting or bypass the existing node budget.
  const nextDepth=xmlAttributeGroup&&depth===4&&(entry===null||typeof entry!=='object')?depth:depth+1;
  // Some adapters group XML fields by namespace rather than prefixing each key.
  // Carry iTunes context only through its direct children, repeated elements
  // and XML attribute dictionaries; ordinary explicit labels remain prose.
  const attributeGroup=key==='$'||key==='_attributes';
  const nextItunesNamespace=/^itunes$/iu.test(compactDestinationKey)||(itunesNamespace&&attributeGroup);
  // Namespace-grouped Media RSS fields have the same audience semantics as
  // prefixed keys. Do not propagate context into unrelated editorial objects.
  // Media RSS permits audience ratings on media:group and media:content.
  // Keep namespace context along these explicit structural elements, including
  // namespace-grouped adapters, but not arbitrary editorial descendants.
  const nextMediaNamespace=/^media(?::?(?:group|content))?$/iu.test(compactDestinationKey)||
   (mediaNamespace&&(attributeGroup||/^(?:group|content)$/iu.test(compactDestinationKey)));
  const nextPodcastNamespace=/^podcast$/iu.test(compactDestinationKey)||(podcastNamespace&&attributeGroup);
  // HTML adapters may retain a real element wrapper around its attributes
  // (html.img._attributes or html:img). Keep HTML context through those
  // explicit wrappers, not through arbitrary provider metadata.
  const htmlElement=/^(?:a|area|article|aside|audio|base|blockquote|body|button|canvas|details|dialog|div|embed|figcaption|figure|footer|form|g|head|header|iframe|img|input|ins|label|li|link|main|meta|nav|object|ol|p|picture|q|script|section|select|source|span|svg|table|tbody|td|textarea|th|thead|tr|track|ul|video)$/iu;
  const markupElementName=eventName.replace(/^(?:html|svg|xhtml)[:_.-]/iu,'');
  const markupContext=feedNamespace==='html'||/^(?:html|svg|xhtml)[:_.-]/iu.test(eventName);
  const staticSvgElement=/^(?:path|rect|circle|ellipse|line|polyline|polygon|text|tspan|defs|symbol|use|image|foreignObject)$/iu;
  const htmlElementWrapper=(htmlElement.test(markupElementName)||staticSvgElement.test(markupElementName))&&markupContext;
  // Preserve explicit feed namespace grouping only through direct children,
  // repeated elements and attribute dictionaries, not unrelated metadata.
  const nextFeedNamespace=(htmlElementWrapper||/^(?:svg|xhtml)$/iu.test(compactDestinationKey))?'html':/^(?:jsonfeed|atom|rdf|rss|wfw|og|opengraph|twitter|html|xml)$/iu.test(compactDestinationKey)
   ?compactDestinationKey.toLowerCase()
   :feedNamespace==='twitter'&&/^player$/iu.test(compactDestinationKey)?'twitterplayer'
   :attributeGroup?feedNamespace:'';
  return isEditorialStructuredFeedFieldAllowed(entry,budget,nextDepth,isRootLabel,attributeGroup,nextItunesNamespace,nextMediaNamespace,nextPodcastNamespace,nextFeedNamespace);
 });
}
/** Titles are labels, not documents. Fail closed on hidden or unfinished
 * markup before admitting an observation to any downstream raw-store adapter.
 * Keep ordinary comparisons such as "5 < 10" and complete inline formatting. */
function hasUnusableTitleMarkup(value:string):boolean {
 const decoded=decodeEditorialText(value);
 if(decoded===null)return true;
 // Interactive controls and disclosure widgets are not headline formatting:
 // their text may be hidden, selected, or rendered only on user interaction.
 if(/<\s*\/?\s*(?:style|template|noscript|head|title|textarea|iframe|details|summary|dialog|select|option|optgroup|datalist|audio|video|canvas|object|noembed|noframes)(?=[\s/>])/iu.test(decoded))return true;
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
    // CSS accepts scientific notation and clamps negative opacity to zero.
    // Keep nonzero opacity and custom properties distinct from hidden labels.
    const opacity=/(?:^|;)\s*opacity\s*:\s*([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)%?\s*(?:!\s*important\s*)?(?=;|$)/giu;
    if([...style.matchAll(opacity)].some(match=>Number(match[1])<=0))return true;
    // A zero font size suppresses headline text even though the element
    // remains in the document flow. Treat explicit zero lengths like opacity.
    const fontSize=/(?:^|;)\s*font-size\s*:\s*([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)(?:%|px|em|rem|ex|rex|ch|rch|cap|rcap|ic|ric|lh|rlh|vw|vh|vi|vb|vmin|vmax|svw|svh|svi|svb|svmin|svmax|lvw|lvh|lvi|lvb|lvmin|lvmax|dvw|dvh|dvi|dvb|dvmin|dvmax|cqw|cqh|cqi|cqb|cqmin|cqmax|cm|mm|q|in|pt|pc)?\s*(?:!\s*important\s*)?(?=;|$)/giu;
    if([...style.matchAll(fontSize)].some(match=>Number(match[1])===0))return true;
    // Fully transparent foreground text must not become a visible archive label.
    // Match only foreground declarations, not backgrounds, borders or custom properties.
    if(/(?:^|;)\s*(?:color|-webkit-text-fill-color)\s*:\s*(?:transparent|#[0-9a-f]{3}0|#[0-9a-f]{6}00)\s*(?:!\s*important\s*)?(?=;|$)/iu.test(style))return true;
    const textAlpha=/(?:^|;)\s*(?:color|-webkit-text-fill-color)\s*:\s*(?:(?:rgba?|hsla?)\(\s*[^();,\/]+,\s*[^();,\/]+,\s*[^();,\/]+,|(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\([^();\/]+\/)\s*([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)%?\s*\)\s*(?:!\s*important\s*)?(?=;|$)/giu;
    if([...style.matchAll(textAlpha)].some(match=>Number(match[1])<=0))return true;
   }
  }
 }
 const stripped=decoded.replace(/<!--[\s\S]*?-->|<\/?[a-z](?:"[^"]*"|'[^']*'|[^<>"'])*>/giu,'');
 // Display normalization can manufacture a tag after the original markup
 // was stripped (fullwidth brackets, invisible characters or controls).
 // Screen that exact residual display form before admitting a raw label.
 const displayProbe=stripped.normalize('NFKC')
  .replace(/\p{Default_Ignorable_Code_Point}/gu,'')
  .replace(/[\u0000-\u001f\u007f-\u009f]/gu,' ');
 return /<\s*(?:[a-z]|\/\s*[a-z]|!|\?)/iu.test(stripped)||
  /<\s*(?:[a-z]|\/\s*[a-z]|!|\?)/iu.test(displayProbe);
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
     !(field==='link'&&isEditorialSingularFeedLinkAllowed(value)))return false;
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
