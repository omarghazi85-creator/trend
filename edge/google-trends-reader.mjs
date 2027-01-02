/** Read-only edge service: no network requests, origin fallback, cron or public writes.
 * Deploy only as isolated shadow; production route stays disabled by default.
 * A single external writer validates the full editorial policy and puts one complete
 * approved packet at the dedicated KV key. Shadow never reuses that key.
 */
const JSON_HEADERS={'Content-Type':'application/json; charset=utf-8','X-Content-Type-Options':'nosniff','X-Robots-Tag':'noindex, nofollow','Cache-Control':'no-store'};
const reply=(value,status=200,headers={})=>new Response(JSON.stringify(value),{status,headers:{...JSON_HEADERS,...headers}});
const LIVE_KEY='approved-current-v1.json';
const MAX_BYTES=128000;
const ageLimit=24*60*60*1000;
function validTime(ts) {
  if(typeof ts!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(ts))return NaN;
  const t=Date.parse(ts);
  return Number.isFinite(t)&&new Date(t).toISOString()===ts.replace(/Z$/,ts.includes('.')?'Z':'.000Z')?t:NaN;
}
export function visiblePacket(packet,now=Date.now()) {
 if(!packet||packet.version!==1||packet.mode!=='approved-live'||packet.attribution!=='Google Trends'||packet.sourceHome!=='https://trends.google.com/trending'||!Array.isArray(packet.countries)||packet.countries.length<1||packet.countries.length>22)throw Error('invalid_release');
 const seen=new Set();
 const countries=packet.countries.map(c=>{
  if(!c||!/^([a-z]{2})$/.test(c.country)||seen.has(c.country)||!['ok','stale','empty','unavailable','filtered_empty'].includes(c.status))throw Error('invalid_country');
  seen.add(c.country);
  const t=validTime(c.observedAt),age=now-t;
  if(!Number.isFinite(age)||age<0||age>=ageLimit||!['ok','stale'].includes(c.status)||!Array.isArray(c.terms)||!c.terms.length) {
   return {country:c.country,state:'hidden',label:'الرصد الحالي غير متاح',observedAt:Number.isFinite(t)?c.observedAt:null,terms:[]};
  }
  if(c.terms.length>50||c.terms.some(x=>!x||typeof x.term!=='string'||x.term.length>240||!(x.score===null||Number.isSafeInteger(x.score)&&x.score>=0)))throw Error('invalid_terms');
  const stale=c.status==='stale'||age>=6*60*60*1000;
  return {country:c.country,state:stale?'stale':'current',label:stale?'آخر رصد متاح':'آخر تحديث للرصد',observedAt:c.observedAt,terms:c.terms.map(x=>({term:x.term,score:x.score}))};
 });
 return {version:1,attribution:packet.attribution,sourceHome:packet.sourceHome,volumeMeaning:'الأرقام حدود تقديرية وليست أعدادًا دقيقة للبحث.',countries};
}
export default {
 async fetch(request,env) {
  const u=new URL(request.url);
  // Exact path only. Never expose raw candidate, secret, storage key listing or write.
  if(request.method!=='GET'&&request.method!=='HEAD')return reply({error:'method_not_allowed'},405,{'Allow':'GET, HEAD'});
  if(u.pathname==='/health'&&!u.search)return reply({status:'ok',originRequests:0,release:env.PUBLIC_RELEASE==='true'?'enabled':'disabled'});
  if(u.pathname!=='/current.json'||u.search||env.PUBLIC_RELEASE!=='true'||!env.TRENDS_KV)return reply({error:'not_available'},404);
  try {
   // Dedicated key; one bounded read, never fetch source on a visitor request.
   const raw=await env.TRENDS_KV.get(LIVE_KEY,{cacheTtl:300});
   if(!raw||typeof raw!=='string'||new TextEncoder().encode(raw).length>MAX_BYTES)return reply({error:'not_available'},503);
   const body=visiblePacket(JSON.parse(raw));
   const headers={'Cache-Control':'public, max-age=60, s-maxage=60'};
   return request.method==='HEAD'?new Response(null,{status:200,headers:{...JSON_HEADERS,...headers}}):reply(body,200,headers);
  }catch{return reply({error:'not_available'},503);}
 }
};
