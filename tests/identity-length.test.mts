import test from 'node:test';
import assert from 'node:assert/strict';
import {readBoundedJsonStream} from '../src/bounded-json.mts';
const payload=JSON.stringify({label:'السعودية مصر السودان الصومال جيبوتي جزر القمر'});
const bytes=new TextEncoder().encode(payload).length;
for(const delta of [-1,1]){
 test(`identity body rejects a declared length mismatch (${delta})`,async()=>{
  const r=new Response(payload,{headers:{'content-length':String(bytes+delta)}});
  await assert.rejects(readBoundedJsonStream(r.body,r.headers.get('content-length'),1024,undefined,true),{message:'invalid_json'});
  assert.equal(r.body?.locked,false);
 });
}
test('identity body accepts exact UTF-8 byte length or absent length',async()=>{
 for(const declared of [String(bytes),null]){
  const r=new Response(payload);
  assert.deepEqual(await readBoundedJsonStream(r.body,declared,1024,undefined,true),JSON.parse(payload));
  assert.equal(r.body?.locked,false);
 }
});
test('decoded compressed bodies retain the bounded non-exact behavior',async()=>{
 const r=new Response(payload);
 assert.deepEqual(await readBoundedJsonStream(r.body,'10',1024),JSON.parse(payload));
 assert.equal(r.body?.locked,false);
});
test('oversized identity body retains the byte-limit error and cancels',async()=>{
 let cancelled=0;
 const body=new ReadableStream<Uint8Array>({start(c){c.enqueue(new TextEncoder().encode(payload));},cancel(){cancelled++;}});
 await assert.rejects(readBoundedJsonStream(body,'1',8,undefined,true),{message:'payload_too_large'});
 assert.equal(cancelled,1);
 assert.equal(body.locked,false);
});
