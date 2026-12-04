import test from 'node:test';
import assert from 'node:assert/strict';
import preview from '../netlify/functions/preview-sync.mts';

const config:Record<string,string>={
 ATN_WORKER_SECRET:'test-secret-is-long-enough-to-be-valid',
 WP_WRITE_ENABLED:'true',WP_USERNAME:'editor',WP_APPLICATION_PASSWORD:'test-app-password'
};
(globalThis as any).Netlify={env:{get:(name:string)=>config[name]}};
const candidate={
 title:'خبر تقني مؤكد ومراجع تحريرياً',
 slug:'trusted-technology-news-2026-11-21',
 content:'<p>'+'مادة عربية تحريرية مكتملة '.repeat(12)+'</p>'
};
const endpoint='https://worker.example/.netlify/functions/preview-sync';
const request=(items:unknown[]= [candidate],writeDrafts=true)=>
 new Request(endpoint,{method:'POST',headers:{'content-type':'application/json',
 'x-atn-worker-secret':config.ATN_WORKER_SECRET},
 body:JSON.stringify({candidates:items,writeDrafts})});

test('an existing authorized WordPress draft is detected before a second write',async()=>{
 const prev=globalThis.fetch;const calls:string[]=[];
 globalThis.fetch=async(url,opts)=>{
  calls.push((opts?.method??'GET')+' '+String(url));
  assert.equal(opts?.method,'GET','must not create a duplicate');
  const params=new URL(String(url)).searchParams;
  assert.equal(params.get('status'),'any');
  assert.equal(params.get('slug'),candidate.slug);
  return Response.json([{id:998,slug:candidate.slug,status:'draft'}]);
 };
 try{
  const response=await preview(request());
  assert.equal(response.status,200);
  const data=await response.json();
  assert.equal(data.results[0].action,'skip_existing');
  assert.equal(calls.length,1);
 }finally{globalThis.fetch=prev;}
});
test('a new item can only be reported successful after WordPress confirms an exact draft',async()=>{
 const prev=globalThis.fetch;
 const calls:string[]=[];
 globalThis.fetch=async(url,opts)=>{
  calls.push(opts?.method??'GET');
  if(opts?.method==='GET')return Response.json([]);
  assert.equal(opts?.method,'POST');
  assert.equal(JSON.parse(String(opts?.body)).status,'draft');
  return Response.json({id:991,slug:candidate.slug,status:'draft'});
 };
 try{
  const response=await preview(request());
  assert.equal(response.status,200);
  const data=await response.json();
  assert.equal(data.results[0].action,'created_draft');
  assert.deepEqual(calls,['GET','POST']);
 }finally{globalThis.fetch=prev;}
});
test('unexpected WordPress publication or altered slug is never labeled created_draft',async()=>{
 const prev=globalThis.fetch;
 globalThis.fetch=async(_url,opts)=>opts?.method==='GET'?Response.json([]):Response.json({id:991,slug:candidate.slug,status:'publish'});
 try{
  const response=await preview(request());
  assert.equal(response.status,502);
  assert.equal((await response.json()).error,'wordpress_draft_not_confirmed');
 }finally{globalThis.fetch=prev;}
});
test('blocked editorial candidates cause zero WordPress network calls',async()=>{
 const prev=globalThis.fetch;let calls=0;
 globalThis.fetch=async()=>{calls++;throw Error('must not contact WordPress');};
 try{
  const response=await preview(request([{...candidate,title:'p&#111;rn news'}]));
  assert.equal(response.status,400);
  assert.equal(calls,0);
 }finally{globalThis.fetch=prev;}
});

test('oversized UTF-8 preview bodies are rejected before any WordPress request even without an accurate length header',async()=>{
 const old=globalThis.fetch;let calls=0;
 globalThis.fetch=async()=>{calls++;throw Error('unexpected WordPress request');};
 try{
  for(const declared of [null,'1']){
   const headers:Record<string,string>={'content-type':'application/json','x-atn-worker-secret':config.ATN_WORKER_SECRET};
   if(declared!==null)headers['content-length']=declared;
   const tooBig=new Request(endpoint,{method:'POST',headers,
    body:JSON.stringify({candidates:[{...candidate,content:'ا'.repeat(62000)}],writeDrafts:true})});
   const result=await preview(tooBig);
   assert.equal(result.status,413);
   assert.equal((await result.json()).error,'payload_too_large');
  }
  assert.equal(calls,0);
 }finally{globalThis.fetch=old;}
});

test('malformed or mismatched WordPress lookup rows never permit a draft write',async()=>{
 const original=globalThis.fetch;
 const cases=[null,{},[null],[{}],[{id:0,slug:candidate.slug,status:'draft'}],
  [{id:-1,slug:candidate.slug,status:'draft'}],
  [{id:1,slug:'different-slug',status:'publish'}],
  [{id:1,slug:candidate.slug,status:''}],
  [{id:1,slug:candidate.slug,status:9}],
  [{id:1,slug:candidate.slug,status:'draft'},{id:2,slug:candidate.slug,status:'publish'}]];
 try{
  for(const lookup of cases){
   const calls:string[]=[];
   globalThis.fetch=async(_url,opts)=>{
    calls.push(opts?.method??'GET');
    return Response.json(lookup);
   };
   const response=await preview(request());
   assert.equal(response.status,502);
   assert.equal((await response.json()).error,'wordpress_lookup_not_confirmed');
   assert.deepEqual(calls,['GET']);
  }
 }finally{globalThis.fetch=original;}
});
test('a nonpositive WordPress ID cannot confirm a newly created draft',async()=>{
 const original=globalThis.fetch;
 try{
  for(const id of [0,-1]){
   const calls:string[]=[];
   globalThis.fetch=async(_url,opts)=>{
    calls.push(opts?.method??'GET');
    return Response.json(opts?.method==='GET'?[]:{id,slug:candidate.slug,status:'draft'});
   };
   const response=await preview(request());
   assert.equal(response.status,502);
   assert.equal((await response.json()).error,'wordpress_draft_not_confirmed');
   assert.deepEqual(calls,['GET','POST']);
  }
 }finally{globalThis.fetch=original;}
});

test('oversized or malformed WordPress responses fail closed without additional requests',async()=>{
 const original=globalThis.fetch;
 const invalidResponses=[
  // Declare JSON so these fixtures exercise the bounded body reader rather
  // than failing the earlier media-type admission check.
  ()=>new Response('[]',{headers:{'content-type':'application/json','content-length':'65537'}}),
  ()=>new Response(JSON.stringify('ا'.repeat(33000)),{headers:{'content-type':'application/json'}}),
  ()=>new Response(JSON.stringify('ا'.repeat(33000)),{headers:{'content-type':'application/json','content-length':'1'}}),
  ()=>new Response(new Uint8Array([0xff,0xfe]),{headers:{'content-type':'application/json'}}),
  ()=>new Response('{unfinished',{headers:{'content-type':'application/json'}})
 ];
 try{
  for(const stage of ['GET','POST'])for(const invalid of invalidResponses){
   const calls:string[]=[];
   globalThis.fetch=async(_url,opts)=>{
    const method=opts?.method??'GET';calls.push(method);
    return method===stage?invalid():Response.json([]);
   };
   const response=await preview(request());
   assert.equal(response.status,502);
   assert.equal((await response.json()).error,stage==='GET'?'wordpress_lookup_not_confirmed':'wordpress_draft_not_confirmed');
   assert.deepEqual(calls,stage==='GET'?['GET']:['GET','POST']);
  }
 }finally{globalThis.fetch=original;}
});
test('draft creation requests only the fields needed to confirm the exact draft',async()=>{
 const original=globalThis.fetch;const calls:string[]=[];
 try{
  globalThis.fetch=async(url,opts)=>{
   const method=opts?.method??'GET';calls.push(method);
   assert.equal(new URL(String(url)).searchParams.get('_fields'),'id,slug,status');
   if(method==='GET')return Response.json([]);
   assert.equal(JSON.parse(String(opts?.body)).status,'draft');
   return Response.json({id:991,slug:candidate.slug,status:'draft'});
  };
  const response=await preview(request());
  assert.equal(response.status,200);
  assert.equal((await response.json()).results[0].action,'created_draft');
  assert.deepEqual(calls,['GET','POST']);
 }finally{globalThis.fetch=original;}
});

test('oversized declared preview requests cancel without reading or waiting for cancellation',{timeout:1000},async()=>{
 const old=globalThis.fetch;let calls=0;
 globalThis.fetch=async()=>{calls++;throw Error('unexpected WordPress request');};
 try{
  for(const declared of ['120001','99999999999999999999','1e6']){
   for(const cancel of [()=>undefined,()=>Promise.reject(new Error('cancel failed')),()=>new Promise<void>(()=>{})]){
    let reads=0,cancellations=0;
    const body=new ReadableStream<Uint8Array>({
     pull(c){reads++;c.enqueue(new Uint8Array(1));},
     cancel(){cancellations++;return cancel();}
    },{highWaterMark:0});
    const req=new Request(endpoint,{method:'POST',duplex:'half',headers:{'content-type':'application/json','x-atn-worker-secret':config.ATN_WORKER_SECRET,'content-length':declared},body} as RequestInit);
    const response=await preview(req);
    assert.equal(response.status,413);
    assert.deepEqual(await response.json(),{error:'payload_too_large'});
    assert.equal(reads,0);
    assert.equal(cancellations,1);
   }
  }
  assert.equal(calls,0);
 }finally{globalThis.fetch=old;}
});

test('empty WordPress lookup must agree with available collection totals before creating a draft',async()=>{
 const original=globalThis.fetch;
 const cases:Array<Record<string,string>>=[
  {'x-wp-total':'1','x-wp-totalpages':'1'},
  {'x-wp-total':'2'},
  {'x-wp-totalpages':'1'},
  {'x-wp-total':'invalid'},
  {'x-wp-total':'-1'},
  {'x-wp-total':'0, 1'},
  {'x-wp-totalpages':'00'}
 ];
 try{
  for(const headers of cases){
   const calls:string[]=[];
   globalThis.fetch=async(_url,opts)=>{
    calls.push(opts?.method??'GET');
    return Response.json([],{headers});
   };
   const response=await preview(request());
   assert.equal(response.status,502);
   assert.equal((await response.json()).error,'wordpress_lookup_not_confirmed');
   assert.deepEqual(calls,['GET']);
  }
  for(const headers of [{'x-wp-total':'0','x-wp-totalpages':'0'},{}] as Array<Record<string,string>>){
   const calls:string[]=[];
   globalThis.fetch=async(_url,opts)=>{
    const method=opts?.method??'GET';calls.push(method);
    return method==='GET'?Response.json([],{headers}):Response.json({id:991,slug:candidate.slug,status:'draft'});
   };
   const response=await preview(request());
   assert.equal(response.status,200);
   assert.equal((await response.json()).results[0].action,'created_draft');
   assert.deepEqual(calls,['GET','POST']);
  }
  const calls:string[]=[];
  globalThis.fetch=async(_url,opts)=>{
   calls.push(opts?.method??'GET');
   return Response.json([{id:998,slug:candidate.slug,status:'draft'}],{headers:{'x-wp-total':'1','x-wp-totalpages':'1'}});
  };
  const response=await preview(request());
  assert.equal(response.status,200);
  assert.equal((await response.json()).results[0].action,'skip_existing');
  assert.deepEqual(calls,['GET']);
 }finally{globalThis.fetch=original;}
});

for(const stage of ['GET','POST'])test('WordPress '+stage+' deadline also bounds body reading',{timeout:1000},async()=>{
 const original=globalThis.fetch, originalTimeout=AbortSignal.timeout;
 const calls:string[]=[];let cancelled=0;let current:AbortController;
 try{
  AbortSignal.timeout=()=>{current=new AbortController();return current.signal;};
  globalThis.fetch=async(_url,opts)=>{
   const method=opts?.method??'GET';calls.push(method);
   const payload=method==='GET'?[]:{id:991,slug:candidate.slug,status:'draft'};
   if(method!==stage)return Response.json(payload);
   const controller=current;assert.equal(opts?.signal,controller.signal);
   let timer:ReturnType<typeof setTimeout>;
   return new Response(new ReadableStream<Uint8Array>({
    start(c){c.enqueue(new TextEncoder().encode(JSON.stringify(payload)));timer=setTimeout(()=>c.close(),50);controller.abort();},
    cancel(){cancelled++;clearTimeout(timer);}
   }));
  };
  const response=await preview(request());
  assert.equal(response.status,502);
  assert.equal((await response.json()).error,stage==='GET'?'wordpress_lookup_not_confirmed':'wordpress_draft_not_confirmed');
  assert.deepEqual(calls,stage==='GET'?['GET']:['GET','POST']);
  assert.equal(cancelled,1);
 }finally{globalThis.fetch=original;AbortSignal.timeout=originalTimeout;}
});
for(const stage of ['GET','POST'])test('WordPress '+stage+' non-success response releases its body',{timeout:1000},async()=>{
 const original=globalThis.fetch;let cancelled=0;const calls:string[]=[];
 try{
  globalThis.fetch=async(_url,opts)=>{
   const method=opts?.method??'GET';calls.push(method);
   if(method!==stage)return Response.json([]);
   return new Response(new ReadableStream<Uint8Array>({cancel(){cancelled++;return new Promise<void>(()=>{});}}),{status:503});
  };
  const response=await preview(request());
  assert.equal(response.status,502);
  assert.equal((await response.json()).error,stage==='GET'?'wordpress_lookup_failed':'wordpress_draft_failed');
  assert.equal(cancelled,1);
  assert.deepEqual(calls,stage==='GET'?['GET']:['GET','POST']);
 }finally{globalThis.fetch=original;}
});
test('normal draft response still succeeds with one lookup and one confirmation',async()=>{
 const original=globalThis.fetch;const calls:string[]=[];
 try{
  globalThis.fetch=async(_url,opts)=>{const method=opts?.method??'GET';calls.push(method);return Response.json(method==='GET'?[]:{id:991,slug:candidate.slug,status:'draft'});};
  const response=await preview(request());assert.equal(response.status,200);assert.equal((await response.json()).results[0].action,'created_draft');assert.deepEqual(calls,['GET','POST']);
 }finally{globalThis.fetch=original;}
});
