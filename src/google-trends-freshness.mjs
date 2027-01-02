/** Browser-safe freshness view. No network, timers, or origin fallback. */
export const THREE_HOURS_MS=3*60*60*1000;
export const HIDE_AFTER_MS=24*60*60*1000;
export function observationTime(value){
 if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value))return NaN;
 const time=Date.parse(value);
 if(!Number.isFinite(time)||new Date(time).toISOString()!==value.replace(/Z$/,value.includes('.')?'Z':'.000Z'))return NaN;
 return time;
}
/** Render this on page load and recompute while the view is open. Never refresh providers from a public visit. */
export function trendFreshness(countryRecord, now=Date.now(), cadenceMs=THREE_HOURS_MS){
 const t=observationTime(countryRecord?.observedAt), age=now-t;
 const hasTerms=Array.isArray(countryRecord?.snapshot?.terms)&&countryRecord.snapshot.terms.length>0;
 if(!Number.isFinite(age)||age<0||age>=HIDE_AFTER_MS||!hasTerms||!['ok','stale'].includes(countryRecord?.status)){
  return {state:'hidden',label:'الرصد الحالي غير متاح',observedAt:Number.isFinite(t)?countryRecord.observedAt:null,terms:[]};
 }
 if(!Number.isFinite(cadenceMs)||cadenceMs<=0)throw Error('invalid_cadence');
 const stale=countryRecord.status==='stale'||age>=2*cadenceMs;
 return {state:stale?'stale':'current',label:stale?'آخر رصد متاح':'آخر تحديث للرصد',observedAt:countryRecord.observedAt,terms:countryRecord.snapshot.terms};
}
