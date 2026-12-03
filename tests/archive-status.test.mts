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

for(const headers of [
 {'content-range':'bytes 0-20/100'},
 {'content-encoding':'x-unknown'},
 {'content-encoding':'identity, identity'},
 {'content-encoding':''}
] as Record<string,string>[]){
 test('archive rejects misleading HTTP 200 '+JSON.stringify(headers),async()=>{
  const original=globalThis.fetch;let calls=0,cancellations=0,pulls=0;
  const bytes=new TextEncoder().encode(JSON.stringify({found:posts.length,posts}));
  globalThis.fetch=async()=>{
   calls++;
   return new Response(new ReadableStream<Uint8Array>({
    pull(c){pulls++;c.enqueue(bytes);c.close();},cancel(){cancellations++;}
   },{highWaterMark:0}),{status:200,headers});
  };
  try{
   const res=await archive(new Request('https://preview.example/.netlify/functions/archive'));
   assert.equal(calls,1);
   assert.equal(res.status,503);
   assert.equal(res.headers.get('cache-control'),'no-store');
   assert.equal(cancellations,1);
   assert.equal(pulls,0);
   assert.deepEqual((await res.json()).items,[]);
  }finally{globalThis.fetch=original;}
 });
}
for(const encoding of [null,'identity','gzip','x-gzip','deflate','br']){
 test('archive preserves six country links for supported coding '+encoding,async()=>{
  const original=globalThis.fetch;let calls=0;
  // A Fetch response already contains decoded bytes for supported compression.
  globalThis.fetch=async()=>{calls++;return Response.json({found:posts.length,posts},
   {headers:encoding===null?{}:{'content-encoding':encoding}});};
  try{
   const res=await archive(new Request('https://preview.example/.netlify/functions/archive'));
   assert.equal(calls,1);
   assert.equal(res.status,200);
   assert.deepEqual((await res.json()).items.map((x:{link:string})=>x.link),posts.map(p=>p.URL));
  }finally{globalThis.fetch=original;}
 });
}

for(const mediaType of ['text/html','text/plain','application/problem+json','application/json, text/html','',"application/json; charset=UTF-8, text/html","application/json; charset=UTF-8, application/json","application/json; charset=UTF-8, application/problem+json"]){
 test('archive rejects explicit non-JSON media type before reading '+mediaType,async()=>{
  const original=globalThis.fetch;let calls=0,cancellations=0,pulls=0;
  const bytes=new TextEncoder().encode(JSON.stringify({found:posts.length,posts}));
  globalThis.fetch=async()=>{
   calls++;
   return new Response(new ReadableStream<Uint8Array>({
    pull(c){pulls++;c.enqueue(bytes);c.close();},cancel(){cancellations++;}
   },{highWaterMark:0}),{status:200,headers:{'content-type':mediaType}});
  };
  try{
   const res=await archive(new Request('https://preview.example/.netlify/functions/archive'));
   assert.equal(calls,1);
   assert.equal(res.status,503);
   assert.equal(res.headers.get('cache-control'),'no-store');
   assert.equal(cancellations,1);
   assert.equal(pulls,0);
   assert.deepEqual((await res.json()).items,[]);
  }finally{globalThis.fetch=original;}
 });
}
for(const mediaType of [null,'application/json','Application/JSON; Charset=UTF-8']){
 test('archive retains six country links for compatible media type '+mediaType,async()=>{
  const original=globalThis.fetch;let calls=0;
  const bytes=new TextEncoder().encode(JSON.stringify({found:posts.length,posts}));
  globalThis.fetch=async()=>{calls++;return new Response(bytes,{headers:mediaType===null?{}:{'content-type':mediaType}});};
  try{
   const res=await archive(new Request('https://preview.example/.netlify/functions/archive'));
   assert.equal(calls,1);
   assert.equal(res.status,200);
   assert.deepEqual((await res.json()).items.map((x:{link:string})=>x.link),posts.map(p=>p.URL));
  }finally{globalThis.fetch=original;}
 });
}
