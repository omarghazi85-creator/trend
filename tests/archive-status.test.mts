import test from 'node:test';
import assert from 'node:assert/strict';
import archive from '../netlify/functions/archive.mts';
const entries=[['sa','السعودية'],['eg','مصر'],['sd','السودان'],['so','الصومال'],['dj','جيبوتي'],['km','جزر القمر']] as const;
const posts=entries.map(([code,name])=>({title:'حصيلة البحث في '+name,content:'حصيلة البحث المحلية والطقس والاقتصاد',slug:code+'-search-2026-11-21',URL:'https://arabiatrend.com/trend-archive/'+code+'-search-2026-11-21',date:'2026-11-21T10:00:00Z',parent:{ID:61269},status:'publish'}));
for(const status of [202,203,206,200]){
 test(`archive accepts only complete HTTP 200, upstream ${status}`,async()=>{
  const original=globalThis.fetch;let calls=0;
  globalThis.fetch=async()=>{calls++;return Response.json({found:posts.length,posts},{status});};
  try{
   const res=await archive(new Request('https://preview.example/.netlify/functions/archive'));
   assert.equal(calls,1);
   const result=await res.json();
   if(status===200){assert.equal(res.status,200);assert.deepEqual(result.items.map((x:{link:string})=>x.link),posts.map(p=>p.URL));}
   else{assert.equal(res.status,503);assert.equal(res.headers.get('cache-control'),'no-store');assert.deepEqual(result.items,[]);}
  }finally{globalThis.fetch=original;}
 });
}
