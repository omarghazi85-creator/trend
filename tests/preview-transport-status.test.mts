import test from 'node:test';
import assert from 'node:assert/strict';
import preview from '../netlify/functions/preview-sync.mts';
const config:Record<string,string>={ATN_WORKER_SECRET:'test-secret-is-long-enough-to-be-valid',WP_WRITE_ENABLED:'true',WP_USERNAME:'editor',WP_APPLICATION_PASSWORD:'test-app-password'};
(globalThis as any).Netlify={env:{get:(name:string)=>config[name]}};
const candidate={title:'خبر تقني مؤكد ومراجع تحريرياً',slug:'trusted-technology-news-2026-11-21',content:'<p>'+'مادة عربية تحريرية مكتملة '.repeat(12)+'</p>'};
const request=()=>new Request('https://worker.example/.netlify/functions/preview-sync',{method:'POST',headers:{'content-type':'application/json','x-atn-worker-secret':config.ATN_WORKER_SECRET},body:JSON.stringify({candidates:[candidate],writeDrafts:true})});
const created={id:991,slug:candidate.slug,status:'draft'};
for(const method of ['GET','POST']){
 for(const variant of [{status:202},{status:203},{status:206},{status:200,headers:{'content-range':'bytes 0-1/100'}},{status:200,headers:{'content-encoding':'unknown'}},...['text/html','text/plain','application/problem+json','application/json, text/html','application/json; charset=utf-8, text/html',''].map(type=>({status:200,headers:{'content-type':type}}))] as ResponseInit[]){
  test(method+' rejects ambiguous upstream '+JSON.stringify(variant),async()=>{
   const old=globalThis.fetch;const calls:string[]=[];let pulls=0,cancellations=0;
   globalThis.fetch=async(_url,opts)=>{
    const verb=opts?.method??'GET';calls.push(verb);
    if(verb!==method)return Response.json(verb==='GET'?[]:created);
    const body=new ReadableStream<Uint8Array>({pull(c){pulls++;c.enqueue(new TextEncoder().encode(JSON.stringify(verb==='GET'?[]:created)));c.close();},cancel(){cancellations++;}},{highWaterMark:0});
    return new Response(body,variant);
   };
   try{
    const res=await preview(request());assert.equal(res.status,502);
    assert.equal((await res.json()).error,method==='GET'?'wordpress_lookup_failed':'wordpress_draft_failed');
    assert.deepEqual(calls,method==='GET'?['GET']:['GET','POST']);
    assert.equal(pulls,0);assert.equal(cancellations,1);
   }finally{globalThis.fetch=old;}
  });
 }
 test(method+' rejects a contradictory identity content length',async()=>{
  const old=globalThis.fetch;const calls:string[]=[];
  globalThis.fetch=async(_url,opts)=>{
   const verb=opts?.method??'GET';calls.push(verb);
   return Response.json(verb==='GET'?[]:created,{headers:verb===method?{'content-length':'1'}:{}});
  };
  try{
   const res=await preview(request());assert.equal(res.status,502);
   assert.equal((await res.json()).error,method==='GET'?'wordpress_lookup_not_confirmed':'wordpress_draft_not_confirmed');
   assert.deepEqual(calls,method==='GET'?['GET']:['GET','POST']);
  }finally{globalThis.fetch=old;}
 });
}
for(const status of [200,201])test('complete GET and draft HTTP '+status+' retain normal behavior',async()=>{
 const old=globalThis.fetch;const calls:string[]=[];
 globalThis.fetch=async(_url,opts)=>{const verb=opts?.method??'GET';calls.push(verb);return Response.json(verb==='GET'?[]:created,{status:verb==='GET'?200:status});};
 try{const res=await preview(request());assert.equal(res.status,200);assert.equal((await res.json()).results[0].action,'created_draft');assert.deepEqual(calls,['GET','POST']);}finally{globalThis.fetch=old;}
});

for(const type of [undefined,'application/json','Application/JSON; charset=UTF-8'])test('complete lookup and draft with compatible media type '+String(type),async()=>{
 const old=globalThis.fetch;const calls:string[]=[];
 globalThis.fetch=async(_url,opts)=>{const verb=opts?.method??'GET';calls.push(verb);return new Response(new TextEncoder().encode(JSON.stringify(verb==='GET'?[]:created)),{status:verb==='GET'?200:201,headers:type===undefined?{}:{'content-type':type}});};
 try{const res=await preview(request());assert.equal(res.status,200);assert.equal((await res.json()).results[0].action,'created_draft');assert.deepEqual(calls,['GET','POST']);}finally{globalThis.fetch=old;}
});

test('ambiguous draft intent is rejected before any WordPress request',async()=>{
 const old=globalThis.fetch;let calls=0;
 globalThis.fetch=async()=>{calls++;return Response.json([]);};
 const raw=JSON.stringify({candidates:[candidate],writeDrafts:true}).replace('"writeDrafts":true','"writeDrafts":false,"writeDrafts":true');
 try{
  const req=new Request(request().url,{method:'POST',headers:request().headers,body:raw});
  const res=await preview(req);assert.equal(res.status,400);assert.equal((await res.json()).error,'invalid_json');assert.equal(calls,0);
 }finally{globalThis.fetch=old;}
});
for(const method of ['GET','POST'])test(method+' rejects ambiguous WordPress identity instead of confirming a result',async()=>{
 const old=globalThis.fetch;const calls:string[]=[];
 globalThis.fetch=async(_url,opts)=>{
  const verb=opts?.method??'GET';calls.push(verb);
  if(verb!==method)return Response.json(verb==='GET'?[]:created);
  const raw=JSON.stringify(verb==='GET'?[created]:created).replace('"id":991','"id":990,"\\u0069d":991');
  return new Response(raw,{headers:{'content-type':'application/json'}});
 };
 try{
  const res=await preview(request());assert.equal(res.status,502);
  assert.equal((await res.json()).error,method==='GET'?'wordpress_lookup_not_confirmed':'wordpress_draft_not_confirmed');
  assert.deepEqual(calls,method==='GET'?['GET']:['GET','POST']);
 }finally{globalThis.fetch=old;}
});
