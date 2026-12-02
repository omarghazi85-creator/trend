import test from 'node:test';
import assert from 'node:assert/strict';
import {readBoundedJson} from '../src/bounded-json.mts';
const label='السعودية مصر السودان الصومال جيبوتي جزر القمر';
const payload=JSON.stringify({label});
for(const headers of [{'content-encoding':'unknown'},{'content-encoding':''},{'content-encoding':'gzip, br'},{'content-range':'bytes 0-5/100'}]){
 test('preview rejects ambiguous representation '+JSON.stringify(headers),{timeout:1000},async()=>{
  let pulls=0,cancellations=0;
  const body=new ReadableStream<Uint8Array>({pull(c){pulls++;c.enqueue(new TextEncoder().encode(payload));c.close();},cancel(){cancellations++;return new Promise<void>(()=>{});}},{highWaterMark:0});
  const request=new Request('https://preview.example',{method:'POST',headers:headers as Record<string,string>,body,duplex:'half'} as RequestInit);
  await assert.rejects(readBoundedJson(request,1024),{message:'invalid_json'});
  assert.equal(pulls,0);assert.equal(cancellations,1);assert.equal(body.locked,false);
 });
}
test('preview keeps complete identity and supported decoded representations',async()=>{
 for(const encoding of [undefined,'identity','gzip','x-gzip','deflate','br']){
  const headers:Record<string,string>={};if(encoding)headers['content-encoding']=encoding;
  assert.deepEqual(await readBoundedJson(new Request('https://preview.example',{method:'POST',headers,body:payload}),1024),{label});
 }
});
