import test from 'node:test';
import assert from 'node:assert/strict';
import archive from '../netlify/functions/archive.mts';

test('archive body reads share the upstream deadline and do not cache late payloads',async(t)=>{
 const original=globalThis.fetch;
 t.mock.timers.enable({apis:['setTimeout']});
 const encoder=new TextEncoder();
 let calls=0,cancellations=0,pulls=0;
 let signal:AbortSignal|undefined;
 const body=new ReadableStream<Uint8Array>({pull(c){
  pulls++;
  if(pulls===1){
   c.enqueue(encoder.encode('{"found":0,"posts":[] }'));
   t.mock.timers.tick(8500);
  }else c.close();
 },cancel(){cancellations++;}},{highWaterMark:0});
 globalThis.fetch=async(_input,init)=>{calls++;signal=init?.signal??undefined;return new Response(body);};
 try{
  const response=await archive(new Request('https://preview.example/.netlify/functions/archive'));
  assert.equal(signal?.aborted,true);
  assert.equal(response.status,503);
  assert.equal(response.headers.get('cache-control'),'no-store');
  assert.deepEqual(await response.json(),{error:'archive_temporarily_unavailable',items:[]});
  assert.equal(calls,1);
  assert.equal(cancellations,1);
  assert.equal(body.locked,false);
 }finally{globalThis.fetch=original;t.mock.timers.reset();}
});

test('archive still returns and caches a timely valid empty page',async()=>{
 const original=globalThis.fetch;let calls=0;
 globalThis.fetch=async()=>{calls++;return Response.json({found:0,posts:[]});};
 try{
  const response=await archive(new Request('https://preview.example/.netlify/functions/archive'));
  assert.equal(response.status,200);
  assert.equal(response.headers.get('cache-control'),'public, max-age=300, s-maxage=600');
  assert.deepEqual((await response.json()).items,[]);
  assert.equal(calls,1);
 }finally{globalThis.fetch=original;}
});
