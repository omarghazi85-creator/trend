'use strict';
const COUNTRY_CODES=new Map([['sa','السعودية'],['ae','الإمارات'],['eg','مصر'],['kw','الكويت'],['qa','قطر'],['bh','البحرين'],['om','عُمان'],['jo','الأردن'],['lb','لبنان'],['iq','العراق'],['sy','سوريا'],['sd','السودان'],['ps','فلسطين'],['ye','اليمن'],['ly','ليبيا'],['tn','تونس'],['dz','الجزائر'],['ma','المغرب'],['mr','موريتانيا'],['so','الصومال'],['dj','جيبوتي'],['km','جزر القمر']]);
const COUNTRY_NAMES=Array.from(COUNTRY_CODES.values());
const countryButtons=document.getElementById('countries');
const countrySelect=document.getElementById('countrySelect');
const queryInput=document.getElementById('query');
const resultBox=document.getElementById('results');
const statusBox=document.getElementById('status');
const typeSelect=document.getElementById('typeSelect');
let country='',allItems=[],loaded=false,currentPage=0,hasMore=false,busy=false,loadError='';
const loadMoreButton=document.getElementById('loadMore');
for(const name of COUNTRY_NAMES){
 const btn=document.createElement('button');btn.className='country';btn.textContent=name;btn.type='button';btn.setAttribute('aria-pressed','false');
 btn.addEventListener('click',()=>{country=country===name?'':name;countrySelect.value=country;updateSelection();render();});
 countryButtons.append(btn);
 const opt=document.createElement('option');opt.value=name;opt.textContent=name;countrySelect.append(opt);
}
function updateSelection(){for(const button of countryButtons.children)button.setAttribute('aria-pressed',String(button.textContent===country));}
countrySelect.addEventListener('change',()=>{country=countrySelect.value;updateSelection();render();});
typeSelect.addEventListener('change',render);
document.getElementById('searchBtn').addEventListener('click',render);
queryInput.addEventListener('keydown',event=>{if(event.key==='Enter')render();});
const kindLabels={search:'كلمات البحث',music:'الأغاني الأكثر تشغيلًا',weekly:'حصيلة أسبوعية',topic:'ملف موضوع'};
function itemNode(item){
 const card=document.createElement('a');card.className='result';card.href=item.link;card.target='_blank';card.rel='noopener noreferrer';
 const meta=document.createElement('div');meta.className='meta';meta.textContent=[item.country,kindLabels[item.kind]||'مادة منشورة'].filter(Boolean).join(' · ');
 const heading=document.createElement('h3');heading.textContent=item.title;
 const date=document.createElement('div');date.className='date';date.textContent=item.date||'';
 card.append(meta,heading,date);return card;
}
function normalizeArabic(value){
 return value.normalize('NFKC').toLowerCase()
  // Search-only folding: keep displayed headlines and original detail URLs.
  .replace(/\p{Default_Ignorable_Code_Point}/gu,'')
  // Fold extended Arabic-script combining marks as well as ordinary harakat.
  .replace(/\u0640|(?=\p{Script_Extensions=Arabic})\p{Mark}/gu,'')
  .replace(/[أإآٱ]/g,'ا').replace(/ى/g,'ي').replace(/ة/g,'ه').replace(/ؤ/g,'و').replace(/ئ/g,'ي')
  // Fold Latin accents (including decomposed French labels) without
  // removing combining marks from other scripts.
  .normalize('NFD').replace(/(\p{Script=Latin})\p{M}+/gu,'$1').normalize('NFC')
  .replace(/œ/g,'oe').replace(/æ/g,'ae')
  .replace(/[\u0660-\u0669\u06f0-\u06f9]/gu,digit=>String(digit.charCodeAt(0)&15));
}
// Match common alternate country labels in archive searches only. Never
// rewrite the original country label, archive permalink or selected filter.
const countryAliases=new Map([
 ["الإمارات",["UAE","Emirates","Émirats"]],
 ["الكويت",["Kuwait","Koweït"]],
 ["قطر",["Qatar"]],
 ["البحرين",["Bahrain","Bahreïn"]],
 ["عُمان",["Oman"]],
 ["الأردن",["Jordan","Jordanie"]],
 ["لبنان",["Lebanon","Liban"]],
 ["العراق",["Iraq","Irak"]],
 ["سوريا",["Syria","Syrie","سورية"]],
 ["فلسطين",["Palestine"]],
 ["اليمن",["Yemen","Yémen"]],
 ["ليبيا",["Libya","Libye"]],
 ["تونس",["Tunisia","Tunisie"]],
 ["الجزائر",["Algeria","Algérie"]],
 ["المغرب",["Morocco","Maroc"]],
 ["موريتانيا",["Mauritania","Mauritanie"]],
 ['السعودية',['saudi','saoudite']],
 ['مصر',['egypt','égypte']],
 ['السودان',['sudan','soudan']],
 ['الصومال',['somalia','somalie','soomaaliya','صوماليا','سوماليا']],
 ['جيبوتي',['djibouti','جیبوتی','دجيبوتي']],
 ['جزر القمر',['comoros','comores','komori','جزرالقمر']]
].map(([name,aliases])=>[name,new Set(aliases.map(normalizeArabic))]));
// Official names are recognized only as complete phrases, never as generic
// aliases such as "republic", "union" or "جمهورية". Search-only normalization.
function attachedForms(name){
 const prefixes=['ب'+name,'ل'+(name.startsWith('ال')?name.slice(1):name)];
 return ['و'+name,...prefixes,...prefixes.map(form=>'و'+form)];
}
function officialPhrase(alias){
 const name=normalizeArabic(alias);
 const forms=/^\p{Script=Arabic}/u.test(name)?[name,...attachedForms(name)]:[name];
 return forms.map(form=>form.split(/[\s\p{P}]+/u).join('[\\s\\p{P}]+')).join('|');
}
const officialCountryNames=[
 ["السعودية",["Kingdom of Saudi Arabia","Royaume d’Arabie saoudite","المملكة العربية السعودية","المملكة السعودية","Saudi Arabia","Arabie saoudite"]],
 ["مصر",["Arab Republic of Egypt","République arabe d’Égypte","جمهورية مصر العربية","جمهورية مصر","Republic of Egypt"]],
 ["السودان",["Republic of the Sudan","Republic of Sudan","République du Soudan","جمهورية السودان","the Sudan","le Soudan"]],
 ["الصومال",["Federal Republic of Somalia","République fédérale de Somalie","جمهورية الصومال الفيدرالية","جمهورية الصومال الاتحادية","جمهورية الصومال","Jamhuuriyadda Federaalka Soomaaliya","Republic of Somalia","la Somalie"]],
 ["جيبوتي",["Republic of Djibouti","République de Djibouti","جمهورية جيبوتي","جمهورية دجيبوتي"]],
 ["جزر القمر",["Union of the Comoros","Union of Comoros","Union des Comores","اتحاد جزر القمر","Udzima wa Komori","The Comoros","les Comores"]],
 ["الإمارات",["United Arab Emirates","Émirats arabes unis","الإمارات العربية المتحدة"]],
 ["الكويت",["دولة الكويت","State of Kuwait","État du Koweït"]],
 ["قطر",["دولة قطر","State of Qatar","État du Qatar"]],
 ["البحرين",["مملكة البحرين","Kingdom of Bahrain","Royaume de Bahreïn"]],
 ["عُمان",["سلطنة عمان","Sultanate of Oman","Sultanat d’Oman"]],
 ["الأردن",["المملكة الأردنية الهاشمية","Hashemite Kingdom of Jordan","Royaume hachémite de Jordanie"]],
 ["لبنان",["الجمهورية اللبنانية","Lebanese Republic","République libanaise"]],
 ["العراق",["جمهورية العراق","Republic of Iraq","République d’Irak"]],
 ["سوريا",["الجمهورية العربية السورية","Syrian Arab Republic","République arabe syrienne"]],
 ["فلسطين",["دولة فلسطين","State of Palestine","État de Palestine"]],
 ["اليمن",["الجمهورية اليمنية","Republic of Yemen","République du Yémen"]],
 ["ليبيا",["دولة ليبيا","State of Libya","État de Libye"]],
 ["تونس",["الجمهورية التونسية","Tunisian Republic","République tunisienne"]],
 ["الجزائر",["الجمهورية الجزائرية الديمقراطية الشعبية","People’s Democratic Republic of Algeria","République algérienne démocratique et populaire"]],
 ["المغرب",["المملكة المغربية","Kingdom of Morocco","Royaume du Maroc"]],
 ["موريتانيا",["الجمهورية الإسلامية الموريتانية","Islamic Republic of Mauritania","République islamique de Mauritanie"]]
].flatMap(([name,aliases])=>aliases.map(alias=>[
 new RegExp('(?<![\\p{L}\\p{N}])(?:'+officialPhrase(alias)+')(?![\\p{L}\\p{N}])','gu'),
 normalizeArabic(name)
]));
// Arabic attaches common prepositions to country names. Normalize only
// complete country phrases in the query, never titles or archive URLs.
const attachedCountryNames=COUNTRY_NAMES.map(countryName=>{
 const name=normalizeArabic(countryName);
 // Apply attached Arabic prefixes to alternate spellings as well as canonical names.
 const aliases=[...(countryAliases.get(countryName)||[])].filter(alias=>/^\p{Script=Arabic}/u.test(alias));
 const forms=[name,...aliases].flatMap(attachedForms);
 const phrase=forms.map(form=>form.split(/\s+/u).join('[\\s\\p{P}]+')).join('|');
 return [new RegExp('(?<![\\p{L}\\p{N}])(?:'+phrase+')(?![\\p{L}\\p{N}])','gu'),name];
});
// Gregorian month names in Arabic, French and English. Date conversion is
// query-only and requires a complete day/month/year expression.
const gregorianMonthNumbers=new Map([
 ['يناير','كانون الثاني','جانفي','January','janvier'],['فبراير','شباط','فيفري','February','février'],['مارس','اذار','March','mars'],
 ['ابريل','نيسان','افريل','April','avril'],['مايو','ايار','ماي','May','mai'],['يونيو','حزيران','جوان','June','juin'],
 ['يوليو','تموز','جويلية','يوليوز','July','juillet'],['اغسطس','اب','اوت','غشت','August','août'],
 ['سبتمبر','ايلول','شتنبر','September','septembre'],['اكتوبر','تشرين الاول','October','octobre'],
 ['نوفمبر','تشرين الثاني','نونبر','November','novembre'],['ديسمبر','كانون الاول','دجنبر','December','décembre']
].flatMap((aliases,i)=>aliases.map(alias=>[normalizeArabic(alias),String(i+1).padStart(2,'0')])));
const namedDatePattern=new RegExp('(?<![\\p{L}\\p{N}])(1er|\\d{1,2})[\\s,،]+(?:من[\\s,،]+(?:شهر[\\s,،]+)?)?('+[...gregorianMonthNumbers.keys()].map(name=>name.replace(/ /g,'\\s+')).join('|')+')[\\s,،]+(?:(?:من[\\s,،]+)?(?:عام|سنه)[\\s,،]+)?(\\d{4})(?![\\p{L}\\p{N}])','gu');
function ordinalSuffix(day){
 const n=Number(day);
 return n%100>=11&&n%100<=13?'th':({1:'st',2:'nd',3:'rd'}[n%10]||'th');
}
function normalizeNamedDates(query){
 return query.replace(namedDatePattern,(_,day,month,year)=>year+'-'+gregorianMonthNumbers.get(month.replace(/\s+/gu,' '))+'-'+day.replace(/er$/u,'').padStart(2,'0'))
  // English day-first ordinals also occur in British and international usage.
  .replace(/(?<![\p{L}\p{N}])(?:the\s+)?(\d{1,2})(st|nd|rd|th)[\s,،]+(?:of\s+)?(january|february|march|april|may|june|july|august|september|october|november|december)[\s,،]+(\d{4})(?![\p{L}\p{N}])/gu,
   (whole,day,suffix,month,year)=>suffix!==ordinalSuffix(day)?whole:year+'-'+gregorianMonthNumbers.get(month)+'-'+day.padStart(2,'0'))
  .replace(/(?<![\p{L}\p{N}])(january|february|march|april|may|june|july|august|september|october|november|december)[\s,،]+(\d{1,2})(st|nd|rd|th)?[\s,،]+(\d{4})(?![\p{L}\p{N}])/gu,
   (whole,month,day,suffix,year)=>{
    const expected=ordinalSuffix(day);
    return suffix&&suffix!==expected?whole:year+'-'+gregorianMonthNumbers.get(month)+'-'+day.padStart(2,'0');
   });
}
// Search-only aliases for the archive's exact category labels, including
// common plural and definite forms. Do not change headings or permalinks.
const categoryAliases=[
 ['topic',['ملفات الموضوعات','ملفات المواضيع','ملفات موضوعات','ملفات مواضيع','ملف الموضوع']],
 ['weekly',['حصائل أسبوعية','الحصائل الأسبوعية','الحصيلة الأسبوعية']],
 ['search',[]],['music',[]]
].flatMap(([kind,aliases])=>[...aliases,kindLabels[kind]].map(alias=>[
 // Canonical and alternate labels accept attached Arabic conjunctions and
 // prepositions only at whole-word boundaries, as with country names.
 new RegExp('(?<![\\p{L}\\p{N}])(?:'+officialPhrase(alias)+')(?![\\p{L}\\p{N}])','gu'),
 normalizeArabic(kindLabels[kind])
]));
function normalizeCategoryPhrases(value){
 return categoryAliases.reduce((text,[pattern,label])=>text.replace(pattern,label),value);
}
// Explicit multilingual category labels belong to query interpretation only.
// Do not rewrite literal English/French headline words for partial searches.
const localizedCategoryAliases=[
 ['search',['search trends','trending searches','tendances de recherche','recherches populaires']],
 ['music',['most played songs','most-played songs','chansons les plus jouées']],
 ['weekly',['weekly roundup','weekly roundups','weekly trends','bilan hebdomadaire','bilans hebdomadaires','tendances hebdomadaires']],
 ['topic',['topic file','topic files','dossier thématique','dossiers thématiques']]
].flatMap(([kind,aliases])=>aliases.map(alias=>[
 new RegExp('(?<![\\p{L}\\p{N}])(?:'+officialPhrase(alias)+')(?![\\p{L}\\p{N}])','gu'),
 normalizeArabic(kindLabels[kind])
]));
function normalizeQueryCategoryPhrases(value){
 return normalizeCategoryPhrases(localizedCategoryAliases.reduce((text,[pattern,label])=>text.replace(pattern,label),value));
}
// French elision precedes country names with an apostrophe, not a space.
// Remove it only before a recognized country phrase, never from ordinary titles.
const frenchCountryElisionPattern=new RegExp("(?<![\\p{L}\\p{N}])(?:d|l)['’](?=(?:"+COUNTRY_NAMES.flatMap(name=>[normalizeArabic(name),...(countryAliases.get(name)||[])])
 .map(alias=>alias.split(/\s+/u).join('\\s+')).join('|')+")(?![\\p{L}\\p{N}]))",'gu');
// An ampersand joins geography only between two complete country labels.
// Preserve literal ampersands in headline searches and keep original URLs.
const countryAmpersandLabels=COUNTRY_NAMES.flatMap(name=>[normalizeArabic(name),...(countryAliases.get(name)||[])])
 .sort((a,b)=>b.length-a.length).map(alias=>alias.replace(/[.*+?^$(){}|[\]\\]/g,'\\$&').replace(/\s+/gu,'\\s+')).join('|');
const countryAmpersandPattern=new RegExp('(?<![\\p{L}\\p{N}])('+countryAmpersandLabels+')\\s*&\\s*(?=(?:'+countryAmpersandLabels+')(?![\\p{L}\\p{N}]))','gu');
function render(){
 resultBox.replaceChildren();
 if(!loaded)return;
 if(currentPage===0&&loadError){statusBox.textContent=loadError;return;}
 const normalizedQuery=normalizeQueryCategoryPhrases([...officialCountryNames,...attachedCountryNames].reduce((query,[pattern,name])=>query.replace(pattern,name),normalizeNamedDates(normalizeArabic(queryInput.value))));
 // A full ISO-style date refers to the archive day, not arbitrary title fragments.
 // Accept year-first or unambiguous day-first dates in Arabic, Persian or Latin digits.
 // Slash, hyphen or dot separators are search-only; preserve original links.
 const datePattern=/(?<![\p{L}\p{N}])(?:(?:في[\s:،,]+(?:يوم|تاريخ)|بتاريخ|تاريخ|يوم|في|le|du|on|dated)[\s:،,]+)?(?:(\d{4})([-/.])(\d{1,2})\2(\d{1,2})|(\d{1,2})([-/.])(\d{1,2})\6(\d{4}))(?![\p{L}\p{N}])/gu;
 const dates=Array.from(normalizedQuery.matchAll(datePattern),m=>m[1]
  ?m[1]+'-'+m[3].padStart(2,'0')+'-'+m[4].padStart(2,'0')
  :m[8]+'-'+m[7].padStart(2,'0')+'-'+m[5].padStart(2,'0'));
 const terms=normalizedQuery.replace(datePattern,' ').replace(frenchCountryElisionPattern,'').replace(countryAmpersandPattern,'$1 and ').replace(/&/gu,' & ').trim().split(/(?:\s|(?!&)\p{P})+/u).filter(Boolean);
 // Preserve literal Arabic prepositions outside recognized geographic/date phrases.
 const searchTerms=dates.length&&terms.every(term=>term==='في')?[]:terms;
 // A complete country label is a geographical constraint, not just a
 // substring in a different country's headline (e.g. مصر in مصرف).
 // Preserve free-text searches spanning several countries and explicit topic searches.
 const phrase=' '+searchTerms.join(' ')+' ';
 const namedCountries=COUNTRY_NAMES.filter(name=>
  [normalizeArabic(name),...(countryAliases.get(name)||[])].some(alias=>phrase.includes(' '+alias+' ')));
 // A single complete category label is a type constraint, not merely headline text.
 // Keep the explicit selector authoritative and ambiguous multi-label queries as free text.
 const explicitKinds=Object.keys(kindLabels).filter(kind=>phrase.includes(' '+normalizeArabic(kindLabels[kind])+' '));
 const inferredKind=!typeSelect.value&&explicitKinds.length===1?explicitKinds[0]:'';
 // Topic files use headline geography only when that category is selected or unambiguously inferred.
 const topicQuery=typeSelect.value==='topic'||inferredKind==='topic';
 const queryCountry=namedCountries.length===1&&!topicQuery?namedCountries[0]:'';
 // Geography is checked against metadata or complete headline labels.
 // Remove only recognized whole country phrases from remaining free-text terms.
 // This permits Arabic queries against English/French titles and vice versa.
 const matchedLabels=namedCountries.flatMap(name=>[normalizeArabic(name),...(countryAliases.get(name)||[])])
  .sort((a,b)=>b.length-a.length);
 let residual=phrase;
 // A conjunction between complete country names joins geographic constraints,
 // not headline words. This also covers two aliases of the same country.
 // A repeated geographic preposition may follow the conjunction.
 // Keep conjunctions elsewhere as literal search terms.
 if(namedCountries.length>0){
  const labels=matchedLabels.map(alias=>alias.replace(/[.*+?^$(){}|[\]\\]/g,'\\$&')).join('|');
  residual=residual.replace(new RegExp('(?<= )('+labels+') +(?:(?:and|et|و|&) +|و(?=(?:من|عن|في) +))(?=(?:(?:in|from|en|au|aux|dans(?: +les)?|de|du|des|a|pour|من|عن|في) +)?(?:'+labels+')(?: |$))','gu'),'$1 ');
 }
 for(const alias of matchedLabels){
  const escaped=alias.replace(/[.*+?^$(){}|[\]\\]/g,'\\$&');
  // Treat Arabic/English/French geographical prepositions as connectors only
  // immediately before a recognized country, not as global stop words.
  residual=residual.replace(new RegExp('(^| )(?:(?:in|from|en|au|aux|dans(?: +les)?|de|du|des|a|pour|من|عن|في) +)?'+escaped+'(?= |$)','gu'),' ');
 }
 const residualTerms=residual.trim().split(/\s+/u).filter(Boolean);
 const selected=allItems.filter(item=>{
  if(topicQuery&&item.kind!=='topic')return false;
  if(inferredKind&&item.kind!==inferredKind)return false;
  if(queryCountry&&item.country!==queryCountry)return false;
  // Topic files and multi-country queries may mention countries in headlines.
  // Require complete country phrases there too, not substrings of other words.
  const headlineCountries=topicQuery&&country?[...new Set([...namedCountries,country])]:namedCountries;
  if(!queryCountry&&headlineCountries.length){
   const titlePhrase=' '+[...officialCountryNames,...attachedCountryNames].reduce((value,[pattern,name])=>value.replace(pattern,name),normalizeArabic(item.title))
    .replace(/[\s\p{P}]+/gu,' ').trim()+' ';
   if(headlineCountries.some(name=>item.country!==name&&
    ![normalizeArabic(name),...(countryAliases.get(name)||[])].some(alias=>titlePhrase.includes(' '+alias+' '))))return false;
  }
  if((country&&!topicQuery&&item.country!==country)||(typeSelect.value&&item.kind!==typeSelect.value)||dates.some(date=>date!==item.date))return false;
  const title=normalizeCategoryPhrases(normalizeArabic(item.title)),name=normalizeArabic(item.country);
  const kind=normalizeArabic(kindLabels[item.kind]||'');
  // Unconsumed geographical connectors remain literal words, not substrings of
  // unrelated headlines or metadata (e.g. من in منحة, in in winter).
  const literalConnectors=/^(?:and|et|in|from|en|au|aux|dans|de|du|des|a|pour|من|عن|في|و)$/u;
  const titleWords=residualTerms.some(term=>literalConnectors.test(term))?new Set(title.split(/[^\p{L}\p{N}]+/u)):null;
  return residualTerms.every(term=>literalConnectors.test(term)?titleWords?.has(term):title.includes(term)||name.includes(term)||kind.includes(term)||countryAliases.get(item.country)?.has(term));
 });
 for(const item of selected)resultBox.append(itemNode(item));
 const resultStatus=selected.length?'عدد الحصائل المطابقة ضمن أحدث البيانات المحمّلة: '+selected.length+'؛ افتح الأرشيف الأصلي لاستعراض المزيد.':'لا توجد نتائج مطابقة ضمن أحدث الحصائل المحمّلة. استخدم الأرشيف الأصلي للبحث الأوسع.';
 statusBox.textContent=loadError?loadError+' '+resultStatus:resultStatus;
}
// Match the proxy's route classification before deduplication. A mismatched
// country/kind must not reserve a valid permalink or appear under another tab.
function validArchiveItem(item){
 if(!item||typeof item.title!=='string'||!/[^ \s\p{Default_Ignorable_Code_Point}\p{Mark}\p{Cc}\u0640]/u.test(item.title)||typeof item.link!=='string'||typeof item.country!=='string'||typeof item.kind!=='string')return false;
 // The archive proxy caps display titles at 240 Unicode code points and
 // replaces C0/C1 controls and removes bidi controls. Reject malformed cached rows before deduplication.
 // Reject isolated UTF-16 surrogates, as the upstream editorial decoder does.
 // Keep legitimate supplementary characters and joining marks intact.
 if(item.title.length>480||Array.from(item.title).length>240||/[\u0000-\u001f\u007f-\u009f]|\p{Bidi_Control}|[\uD800-\uDFFF]/u.test(item.title))return false;
 const route=/^https:\/\/arabiatrend\.com\/trend-archive\/([a-z0-9]+(?:-[a-z0-9]+)*)\/?$(?![\s\S])/u.exec(item.link);
 if(!route)return false;
 const slug=route[1];
 // The proxy supplies a real calendar day, not an arbitrary display value.
 // For dated slugs, require the same archive day before reserving a link.
 if(typeof item.date!=='string'||!/^\d{4}-\d{2}-\d{2}$/u.test(item.date)||item.date.length!==10)return false;
 const day=new Date(item.date+'T00:00:00Z');
 if(!Number.isFinite(day.getTime())||day.toISOString().slice(0,10)!==item.date)return false;
 const archiveDay=/^[a-z]{2}-(?:search|music|week)-(\d{4}-\d{2}-\d{2})(?:-[a-z0-9]+)*$/u.exec(slug)?.[1];
 // A malformed complete date must not fall back to the publication day as a legacy slug.
 if(!archiveDay&&/^[a-z]{2}-(?:search|music|week)-\d{4}-\d+-\d+(?:-|$)/u.test(slug))return false;
 if(archiveDay&&archiveDay!==item.date)return false;
 // The proxy always supplies the original publication timestamp. Validate it
 // when present, but keep older cached responses without date_iso readable.
 // A dated slug may precede publication; a legacy or topic date must match it.
 if(item.date_iso!==undefined){
  const timestamp=/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$(?![\s\S])/u;
  if(typeof item.date_iso!=='string'||!timestamp.test(item.date_iso)||!Number.isFinite(Date.parse(item.date_iso)))return false;
  const publishedDay=item.date_iso.slice(0,10);
  const published=new Date(publishedDay+'T00:00:00Z');
  if(!Number.isFinite(published.getTime())||published.toISOString().slice(0,10)!==publishedDay||(!archiveDay&&publishedDay!==item.date))return false;
 }
 if(/^topic-[a-f0-9]+$/u.test(slug))return item.country===''&&item.kind==='topic';
 const match=/^([a-z]{2})-(search|music|week)-/u.exec(slug);
 return !!match&&COUNTRY_CODES.has(match[1])&&item.country===COUNTRY_CODES.get(match[1])&&item.kind===(match[2]==='week'?'weekly':match[2]);
}
// The proxy returns at most 100 short labels and internal links. Bound the
// decoded response in the browser too, including cached or malformed bodies,
// before JSON parsing. A rejected slice must remain retryable.
const MAX_ARCHIVE_RESPONSE_BYTES=1024*1024;
async function readArchiveResponse(response,signal){
 const declared=response.headers.get('content-length');
 if(declared!==null&&(!/^\d+$/u.test(declared)||Number(declared)>MAX_ARCHIVE_RESPONSE_BYTES)){
  void response.body?.cancel().catch(()=>{});
  throw new Error('archive_response_too_large');
 }
 // Older Fetch implementations without readable streams retain the existing
 // JSON path. Modern browsers enforce the decoded-byte limit while reading.
 if(!response.body||typeof response.body.getReader!=='function')return response.json();
 const reader=response.body.getReader();
 const decoder=new TextDecoder('utf-8',{fatal:true});
 // Abort an outstanding read even if a cache or intermediary leaves its
 // stream open. Never await cancellation of an uncooperative body.
 const onAbort=()=>{void reader.cancel().catch(()=>{});};
 signal.addEventListener('abort',onAbort,{once:true});
 let size=0,text='',reads=0;
 try{
  while(true){
   if(signal.aborted)throw new Error('archive_proxy_unavailable');
   // An endless stream of ready empty or tiny chunks can starve the
   // deadline timer without exceeding the byte cap. Yield periodically.
   if(++reads%1024===0){
    await new Promise(resolve=>setTimeout(resolve,0));
    if(signal.aborted)throw new Error('archive_proxy_unavailable');
   }
   const {done,value}=await reader.read();
   if(signal.aborted)throw new Error('archive_proxy_unavailable');
   if(done)break;
   size+=value.byteLength;
   if(size>MAX_ARCHIVE_RESPONSE_BYTES)throw new Error('archive_response_too_large');
   text+=decoder.decode(value,{stream:true});
  }
  return JSON.parse(text+decoder.decode());
 }catch(error){
  void reader.cancel().catch(()=>{});
  throw error;
 }finally{
  signal.removeEventListener('abort',onAbort);
  reader.releaseLock();
 }
}
async function loadMore(){
 if(busy||!hasMore && currentPage>0)return;
 busy=true;loadMoreButton.disabled=true;loadMoreButton.textContent='جارٍ تحميل الحصائل...';
 const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),8500);
 try{
  const nextPage=currentPage+1;
  const response=await fetch('/.netlify/functions/archive?page='+nextPage,{
    method:'GET',redirect:'error',signal:controller.signal,headers:{accept:'application/json'}
  });
  // The archive API is a fixed same-origin endpoint; never follow or accept a redirected representation.
  // The proxy returns JSON. Reject an explicit incompatible media type before reading the body.
  // Older cached responses without a Content-Type remain compatible.
  const rawMediaType=response.headers.get('content-type');
  // A repeated Content-Type can be joined by Fetch after a parameter.
  // Reject ambiguous combined values, not just the first media token.
  const mediaType=rawMediaType?.split(';',1)[0].trim().toLowerCase();
  if(controller.signal.aborted||response.redirected||response.status!==200||response.headers.has('content-range')||
     (mediaType!==undefined&&(mediaType!=='application/json'||rawMediaType?.includes(',')))){
   // Release unread error/late bodies without delaying the retry UI.
   void response.body?.cancel().catch(()=>{});
   throw new Error('archive_proxy_unavailable');
  }
  const payload=await readArchiveResponse(response,controller.signal);
  // A late response must not advance the archive page after its deadline.
  if(controller.signal.aborted)throw new Error('archive_proxy_unavailable');
  if(!payload||payload.scope!=='latest_archived_pages_only'||!Array.isArray(payload.items)||payload.items.length>100||payload.page!==nextPage||typeof payload.has_more!=='boolean')throw new Error('invalid_archive');
  // Validate count metadata when supplied by the proxy. A contradictory slice
  // must not advance the cursor or suppress the next page. Legacy responses
  // without these fields remain readable.
  if(payload.available_in_window!==undefined&&payload.available_in_window!==payload.items.length)throw new Error('invalid_archive_count');
  // Fixed offsets require the same page and window sizes on both sides.
  if((payload.per_page!==undefined&&payload.per_page!==100)||
     (payload.max_candidates!==undefined&&payload.max_candidates!==1000)||
     (payload.window_truncated!==undefined&&typeof payload.window_truncated!=='boolean'))throw new Error('invalid_archive_count');
  // Even legacy responses without a total must respect the fixed window.
  // A truncated window necessarily has more slices until the final page.
  if((nextPage===10&&payload.has_more)||
     (payload.window_truncated===true&&payload.has_more!==(nextPage<10)))throw new Error('invalid_archive_count');
  if(payload.total_public_pages!==undefined){
   const total=payload.total_public_pages;
   if(!Number.isSafeInteger(total)||total<0||payload.items.length>Math.min(100,Math.max(0,total-(nextPage-1)*100))||payload.has_more!==(nextPage<10&&nextPage*100<total)||
      (payload.window_truncated!==undefined&&payload.window_truncated!==(total>1000)))throw new Error('invalid_archive_count');
  }
  // The archive proxy returns at most 100 candidates per page. Reject oversized
  // responses before filtering/rendering, keeping the current page retryable.
  const valid=payload.items.filter(validArchiveItem);
  // The same WordPress detail can occur on consecutive pages with or without
  // its trailing slash. Preserve the first admitted permalink verbatim.
  const archiveKey=link=>link.replace(/\/$/u,'');
  const seen=new Set(allItems.map(item=>archiveKey(item.link)));
  for(const item of valid){const key=archiveKey(item.link);if(!seen.has(key)){seen.add(key);allItems.push(item);}}
  currentPage=nextPage;
  hasMore=payload.has_more&&currentPage<10;
  loadError='';loaded=true;render();
 }catch{
  loadError=currentPage===0?'تعذر تحميل أحدث بيانات الأرشيف. افتح الأرشيف الأصلي من الرابط أدناه.':'تعذر تحميل الدفعة التالية. يمكنك إعادة المحاولة أو تصفح الأرشيف الأصلي.';
  loaded=true;render();
 }finally{
  clearTimeout(timeout);busy=false;loadMoreButton.disabled=false;
  loadMoreButton.textContent='تحميل المزيد من الأرشيف';
  loadMoreButton.hidden=!hasMore&&currentPage>0;
 }
}
loadMoreButton.addEventListener('click',loadMore);
hasMore=true;
loadMore();
