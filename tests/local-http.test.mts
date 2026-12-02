import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {once} from 'node:events';
import {gzipSync} from 'node:zlib';
import {readBoundedJsonStream,readBoundedJson} from '../src/bounded-json.mts';
const label='السعودية مصر السودان الصومال جيبوتي جزر القمر';
const payload=Buffer.from(JSON.stringify({label}));
async function withServer(handler:http.RequestListener,run:(url:string)=>Promise<void>){
 const s=http.createServer(handler);s.listen(0,'127.0.0.1');await once(s,'listening');
 try{await run(`http://127.0.0.1:${(s.address() as any).port}`);}finally{s.closeAllConnections();await new Promise<void>(r=>s.close(()=>r()));}
}
test('real HTTP chunked response with split Arabic UTF-8, exact byte limit',async()=>{
 await withServer((_req,res)=>{res.writeHead(200,{'content-type':'application/json'});for(const byte of payload)res.write(Buffer.from([byte]));res.end();},async url=>{const r=await fetch(url);assert.equal(r.headers.get('content-length'),null);assert.deepEqual(await readBoundedJsonStream(r.body,r.headers.get('content-length'),payload.length),{label});assert.equal(r.body?.locked,false);});
});
test('real HTTP chunked response exceeding limit by one byte rejects',async()=>{
 await withServer((_req,res)=>{res.writeHead(200,{'content-type':'application/json'});res.write(payload);res.end(' ');},async url=>{const r=await fetch(url);await assert.rejects(readBoundedJsonStream(r.body,r.headers.get('content-length'),payload.length),{message:'payload_too_large'});assert.equal(r.body?.locked,false);});
});
test('real HTTP incomplete stream with valid-looking prefix cannot pass after abort',async()=>{
 await withServer((_req,res)=>{res.writeHead(200,{'content-type':'application/json'});res.write(payload);},async url=>{const c=new AbortController();const r=await fetch(url,{signal:c.signal});const p=readBoundedJsonStream(r.body,null,payload.length,c.signal);setTimeout(()=>c.abort(),25);await assert.rejects(p);assert.equal(r.body?.locked,false);});
});
test('real HTTP truncated declared body cannot pass as complete JSON',async()=>{
 await withServer((_req,res)=>{res.writeHead(200,{'content-type':'application/json','content-length':payload.length+10});res.write(payload,()=>res.socket?.destroy());},async url=>{await assert.rejects(async()=>{const r=await fetch(url);await readBoundedJsonStream(r.body,r.headers.get('content-length'),payload.length+10);});});
});
test('real Request preview parsing with multilingual text respects byte limit',async()=>{
 const mk=()=>new Request('http://localhost/preview',{method:'POST',body:payload});assert.deepEqual(await readBoundedJson(mk(),payload.length),{label});await assert.rejects(readBoundedJson(mk(),payload.length-1),{message:'payload_too_large'});
});

// Fetch exposes decoded bytes; a compressed Content-Length must not bypass the bound.
test('real gzip response enforces the decoded byte limit',async()=>{
 const data=Buffer.from(JSON.stringify({label:label.repeat(100)}));
 const compressed=gzipSync(data);
 assert.ok(compressed.length<data.length-1);
 await withServer((_req,res)=>{res.writeHead(200,{'content-type':'application/json','content-encoding':'gzip','content-length':compressed.length});res.end(compressed);},async url=>{
  const good=await fetch(url);assert.equal(good.headers.get('content-length'),String(compressed.length));
  assert.deepEqual(await readBoundedJsonStream(good.body,good.headers.get('content-length'),data.length),{label:label.repeat(100)});
  assert.equal(good.body?.locked,false);
  const bad=await fetch(url);await assert.rejects(readBoundedJsonStream(bad.body,bad.headers.get('content-length'),data.length-1),{message:'payload_too_large'});
  assert.equal(bad.body?.locked,false);
 });
});

// Node 22 Fetch may accept a missing gzip trailer when decoded JSON is complete.
// This test does not assert integrity of wire bytes hidden by automatic decompression.
test('real gzip response with corrupt checksum or incomplete compressed JSON rejects',async()=>{
 const compressed=gzipSync(payload);
 const corrupt=Buffer.from(compressed);corrupt[corrupt.length-8]^=1;
 for(const data of [corrupt,compressed.subarray(0,Math.floor(compressed.length/2))]){
  await withServer((_req,res)=>{res.writeHead(200,{'content-type':'application/json','content-encoding':'gzip','content-length':data.length});res.end(data);},async url=>{
   const r=await fetch(url);
   await assert.rejects(readBoundedJsonStream(r.body,r.headers.get('content-length'),1024));
   assert.equal(r.body?.locked,false);
  });
 }
});

test('real HTTP malformed UTF-8 is rejected rather than replaced in Arabic archive text',async()=>{
 const data=Buffer.concat([Buffer.from('{"label":"السودان '),Buffer.from([0xc3]),Buffer.from('"}')]);
 await withServer((_req,res)=>{res.writeHead(200,{'content-type':'application/json','content-length':data.length});res.end(data);},async url=>{
  const r=await fetch(url);
  await assert.rejects(readBoundedJsonStream(r.body,r.headers.get('content-length'),1024),{message:'invalid_json'});
  assert.equal(r.body?.locked,false);
 });
});

test('reader cancellation alone closes the unfinished real HTTP response', {timeout:2000},async()=>{
 let closed!:()=>void;
 const disconnected=new Promise<void>(resolve=>{closed=resolve;});
 await withServer((_req,res)=>{res.once('close',closed);res.writeHead(200,{'content-type':'application/json'});res.write(payload);},async url=>{
  const r=await fetch(url);const c=new AbortController();
  const reading=readBoundedJsonStream(r.body,null,1024,c.signal);
  c.abort();
  await assert.rejects(reading,{message:'invalid_json'});
  assert.equal(r.body?.locked,false);
  await disconnected;
 });
});

for(const encoding of ['br','deflate'] as const){
 test(`real ${encoding} response enforces the decoded byte limit without Content-Length`,async()=>{
  const {brotliCompressSync,deflateSync}=await import('node:zlib');
  const value={label:label.repeat(100)};
  const data=Buffer.from(JSON.stringify(value));
  const compressed=encoding==='br'?brotliCompressSync(data):deflateSync(data);
  assert.ok(compressed.length<data.length-1);
  await withServer((_req,res)=>{res.writeHead(200,{'content-type':'application/json','content-encoding':encoding});res.write(compressed.subarray(0,Math.floor(compressed.length/2)));res.end(compressed.subarray(Math.floor(compressed.length/2)));},async url=>{
   const good=await fetch(url);assert.equal(good.headers.get('content-length'),null);
   assert.deepEqual(await readBoundedJsonStream(good.body,null,data.length),value);
   assert.equal(good.body?.locked,false);
   const bad=await fetch(url);
   await assert.rejects(readBoundedJsonStream(bad.body,null,data.length-1),{message:'payload_too_large'});
   assert.equal(bad.body?.locked,false);
  });
 });
}

test('real Request preview abort rejects a complete-looking prefix before EOF', {timeout:2000},async()=>{
 const controller=new AbortController();let cancelled=0;
 const body=new ReadableStream<Uint8Array>({start(c){c.enqueue(payload);},cancel(){cancelled++;}},{highWaterMark:0});
 const request=new Request('http://localhost/preview',{method:'POST',body,duplex:'half',signal:controller.signal} as RequestInit);
 const reading=readBoundedJson(request,payload.length);
 controller.abort();
 await assert.rejects(reading,{message:'invalid_json'});
 assert.equal(cancelled,1);
 assert.equal(request.body?.locked,false);
});
