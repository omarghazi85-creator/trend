import test from 'node:test';
import assert from 'node:assert/strict';
import {readBoundedJson} from '../src/bounded-json.mts';
const value={label:'السعودية مصر السودان الصومال جيبوتي جزر القمر'};
const payload=JSON.stringify(value);
const bytes=new TextEncoder().encode(payload).length;
for(const delta of [-1,1]){
 test(`preview identity request rejects a declared length mismatch (${delta})`,async()=>{
  for(const encoding of [undefined,'identity']){
   const headers:Record<string,string>={'content-length':String(bytes+delta)};
   if(encoding)headers['content-encoding']=encoding;
   const request=new Request('https://preview.example',{method:'POST',headers,body:payload});
   await assert.rejects(readBoundedJson(request,1024),{message:'invalid_json'});
   assert.equal(request.body?.locked,false);
  }
 });
}
test('preview identity request accepts matching UTF-8 byte length and missing length',async()=>{
 for(const encoding of [undefined,'identity'])for(const declared of [undefined,String(bytes)]){
  const headers:Record<string,string>={};
  if(encoding)headers['content-encoding']=encoding;
  if(declared)headers['content-length']=declared;
  const request=new Request('https://preview.example',{method:'POST',headers,body:payload});
  assert.deepEqual(await readBoundedJson(request,1024),value);
  assert.equal(request.body?.locked,false);
 }
});
test('preview request preserves payload limit error for an excessive declared length',async()=>{
 const request=new Request('https://preview.example',{method:'POST',headers:{'content-length':'2048'},body:payload});
 await assert.rejects(readBoundedJson(request,1024),{message:'payload_too_large'});
 assert.equal(request.body?.locked,false);
});
