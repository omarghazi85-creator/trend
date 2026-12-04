import test from 'node:test';
import assert from 'node:assert/strict';
import archive from '../netlify/functions/archive.mts';
const url='https://preview.example/.netlify/functions/archive';

test('already aborted archive requests never contact WordPress',async()=>{
 const original=globalThis.fetch;const controller=new AbortController();let calls=0;
 controller.abort();
 globalThis.fetch=async()=>{calls++;return Response.json({found:0,posts:[]});};
 try{
  const result=await archive(new Request(url,{signal:controller.signal}));
  assert.equal(calls,0);
  assert.equal(result.status,503);
  assert.equal(result.headers.get('cache-control'),'no-store');
 }finally{globalThis.fetch=original;}
});

test('client cancellation during archive body read aborts upstream and prevents caching',async()=>{
 const original=globalThis.fetch;const controller=new AbortController();let cancellations=0,calls=0;
 let upstreamSignal:AbortSignal|null|undefined;
 const body=new ReadableStream<Uint8Array>({pull(c){
  c.enqueue(new TextEncoder().encode('{"found":0,"posts":[]}'));
  controller.abort();
 },cancel(){cancellations++;}},{highWaterMark:0});
 globalThis.fetch=async(_input,init)=>{calls++;upstreamSignal=init?.signal;return new Response(body);};
 try{
  const result=await archive(new Request(url,{signal:controller.signal}));
  assert.equal(upstreamSignal?.aborted,true);
  assert.equal(result.status,503);
  assert.equal(result.headers.get('cache-control'),'no-store');
  assert.equal(calls,1);
  assert.equal(cancellations,1);
  assert.equal(body.locked,false);
 }finally{globalThis.fetch=original;}
});

test('non-success upstream body is cancelled without waiting for cleanup',async()=>{
 const original=globalThis.fetch;let cancellations=0,calls=0;
 const body=new ReadableStream<Uint8Array>({cancel(){cancellations++;return new Promise<void>(()=>{});}},{highWaterMark:0});
 globalThis.fetch=async()=>{calls++;return new Response(body,{status:502});};
 try{
  const result=await archive(new Request(url));
  assert.equal(result.status,503);
  assert.equal(result.headers.get('cache-control'),'no-store');
  assert.equal(cancellations,1);
  assert.equal(calls,1);
 }finally{globalThis.fetch=original;}
});

test('a normal archive request still uses one fetch and a cacheable response',async()=>{
 const original=globalThis.fetch;let calls=0;
 globalThis.fetch=async()=>{calls++;return Response.json({found:0,posts:[]});};
 try{
  const result=await archive(new Request(url));
  assert.equal(result.status,200);
  assert.equal(result.headers.get('cache-control'),'public, max-age=300, s-maxage=600');
  assert.deepEqual((await result.json()).items,[]);
  assert.equal(calls,1);
 }finally{globalThis.fetch=original;}
});
