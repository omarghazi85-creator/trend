import test from 'node:test';
import assert from 'node:assert/strict';
import {createAdminClient} from '../community/admin-client.mjs';
const m={number:'AT-000001',country:'SA',level:'reader',status:'active',joined_on:'2026-12-06',expires_on:'2027-12-06',suspended:false,revision:1,email:'private@example.invalid',verification_token:'private'};
const row={actor_user_id:2,revision:2,old_level:'reader',new_level:'participant',old_suspended:false,new_suspended:false,changed_at_utc:'2026-12-06 15:00:00'};
function fixture(responses:any[],plainPermalinks=false){
 const calls:any[]=[];
 const client=createAdminClient({siteOrigin:'https://arabiatrend.com',restNonce:'rest',plainPermalinks,send:async(url:any,options:any)=>{
   calls.push({url,options});const r=responses.shift();if(r===undefined)throw new Error('unexpected');
   return {ok:(r.status??200)===200,status:r.status??200,json:async()=>r.data};
 }});
 return {client,calls};
}
const listing={data:{items:[m],next:null,decision_nonce:'decision'}};
test('administrator transport requires trusted same origin and explicit requests; projects no private fields',async()=>{
 assert.throws(()=>createAdminClient({siteOrigin:'https://evil.example',restNonce:'rest'}));
 const {client,calls}=fixture([listing,{data:{member:m,decision_nonce:'decision'}}]);
 assert.equal(calls.length,0);
 const p=await client.list();assert.equal(p.items.length,1);assert.equal('email' in p.items[0],false);
 assert.equal('verification_token' in p.items[0],false);
 const selected=await client.find(m.number);assert.equal(selected.number,m.number);
 assert.equal(calls[0].url,'https://arabiatrend.com/wp-json/atn-community/v1/admin/members?limit=20');
 assert.equal(calls[0].options.credentials,'same-origin');assert.equal(calls[0].options.cache,'no-store');
 assert.equal(calls[0].options.redirect,'error');assert.equal(calls[0].options.headers['X-WP-Nonce'],'rest');
});
test('decisions require an exact lookup nonce, use selected revision once, and do not retry',async()=>{
 const {client,calls}=fixture([listing,{data:{member:m,decision_nonce:'decision'}},{data:{number:m.number,level:'participant',suspended:false,revision:2,changed:true}}]);
 await assert.rejects(client.decide('level','participant',m),/refresh_required/);assert.equal(calls.length,0);
 await client.list();await client.find(m.number);
 const result=await client.decide('level','participant',m);assert.equal(result.revision,2);
 assert.equal(calls[2].options.method,'POST');
 assert.deepEqual(JSON.parse(calls[2].options.body),{nonce:'decision',number:m.number,revision:1,action:'level',level:'participant'});
 assert.ok(!calls[2].url.includes('decision_nonce'));
 await assert.rejects(client.decide('suspend',undefined,m),/refresh_required/);assert.equal(calls.length,3);
});
test('stale administrator decision clears authorization without retry or leaking response',async()=>{
 const {client,calls}=fixture([listing,{data:{member:m,decision_nonce:'decision'}},{status:409,data:{error:'private details'}}]);
 await client.list();await client.find(m.number);
 await assert.rejects(client.decide('suspend',undefined,m),/refresh_required/);
 await assert.rejects(client.decide('suspend',undefined,m),/refresh_required/);assert.equal(calls.length,3);
});
test('bounded cursor pages reject wrong member, malformed cursor and unapproved request inputs',async()=>{
 const {client,calls}=fixture([{data:{items:[m],next:'AT-000002',decision_nonce:'d'}},{data:{member:{...m,number:'AT-000002'}}}]);
 await assert.rejects(client.list(null,1),/invalid_admin_response/);
 await assert.rejects(client.find(m.number),/invalid_admin_response/);
 await assert.rejects(client.list(null,21),/invalid_page_size/);
 await assert.rejects(client.find('AT-0000001'),/invalid_membership_number/);
 await assert.rejects(client.find('AT-000000'),/invalid_membership_number/);
 assert.equal(calls.length,2);
});
test('history uses bounded plain permalink query and explicit audit projection',async()=>{
 const {client,calls}=fixture([{data:{items:[{...row,extra:'private'}],next:2}}],true);
 const h=await client.history(m.number,1,1);
 assert.deepEqual(h.items,[row]);assert.equal(h.next,2);
 assert.equal(calls[0].url,'https://arabiatrend.com/?rest_route=/atn-community/v1/admin/members/AT-000001/history&after_revision=1&limit=1');
});
test('disposed session rejects a late response and never issues further requests',async()=>{
 let resolve:any;
 const c=createAdminClient({siteOrigin:'https://arabiatrend.com',restNonce:'rest',send:()=>new Promise(r=>{resolve=r;})});
 const pending=c.list();c.dispose();resolve({ok:true,json:async()=>listing.data});
 await assert.rejects(pending,/admin_session_closed/);
 await assert.rejects(c.find(m.number),/admin_session_closed/);
});
test('unexpected mutation result fails closed',async()=>{
 const {client,calls}=fixture([listing,{data:{member:m,decision_nonce:'decision'}},{data:{number:m.number,level:'honorary',suspended:false,revision:2,changed:true}}]);
 await client.list();await client.find(m.number);
 await assert.rejects(client.decide('level','participant',m),/invalid_admin_response/);
 await assert.rejects(client.decide('suspend',undefined,m),/refresh_required/);assert.equal(calls.length,3);
});


for(const status of [401,403]) test(`WordPress ${status} closes admin session and discards any decision authorization`,async()=>{
 for(const action of ['list','decide'] as const){
  const denial={status,data:{error:'private server message'}};
  const f=fixture(action==='decide'?[listing,{data:{member:m,decision_nonce:'decision'}},denial]:[denial]);
  if(action==='decide'){await f.client.list();await f.client.find(m.number);}
  if(action==='decide')await assert.rejects(f.client.decide('suspend',undefined,m),/^Error: administrator_required$/);
  else await assert.rejects(f.client.list(),/^Error: administrator_required$/);
  await assert.rejects(f.client.list(),/admin_session_closed/);
  await assert.rejects(f.client.find(m.number),/admin_session_closed/);
  await assert.rejects(f.client.decide('suspend',undefined,m),/admin_session_closed/);
  assert.equal(f.calls.length,action==='decide'?3:1);
 }
});

 test('administrator decision cannot use a changed transport selection or revision instead of the confirmed target',async()=>{
 const expected=m;
 for(const replacement of [{...m,number:'AT-000002'},{...m,revision:2}]){
  const f=fixture([listing,{data:{member:m,decision_nonce:'decision'}},{data:{member:replacement,decision_nonce:'decision'}}]);
  await f.client.list();await f.client.find(m.number);await f.client.find(replacement.number);
  await assert.rejects(f.client.decide('suspend',undefined,expected),/refresh_required/);
  await assert.rejects(f.client.decide('suspend',undefined,replacement),/refresh_required/);
  assert.equal(f.calls.length,3);
 }
 for(const invalid of [undefined,null,{number:m.number,revision:0},{number:m.number,revision:'1'}]){
  const f=fixture([listing,{data:{member:m,decision_nonce:'decision'}}]);await f.client.list();await f.client.find(m.number);
  await assert.rejects(f.client.decide('suspend',undefined,invalid as any),/refresh_required/);
  assert.equal(f.calls.length,2);
 }
});

test('admin member list, lookup and audit reject dates outside the database calendar range',async()=>{
 for(const patch of [{joined_on:'0000-01-01'},{joined_on:'0999-12-31'},{joined_on:'0001-01-01',expires_on:'0999-12-31'}]){
  const invalid={...m,...patch};
  const f=fixture([{data:{items:[invalid],next:null,decision_nonce:'d'}},{data:{member:invalid}}]);
  await assert.rejects(f.client.list(),/invalid_admin_response/);
  await assert.rejects(f.client.find(m.number),/invalid_admin_response/);
  await assert.rejects(f.client.decide('suspend',undefined,m),/refresh_required/);
  assert.equal(f.calls.length,2);
 }
 for(const changed_at_utc of ['0000-01-01 00:00:00','0999-12-31 23:59:59']){
  const f=fixture([{data:{items:[{...row,changed_at_utc}],next:null}}]);
  await assert.rejects(f.client.history(m.number),/invalid_admin_response/);
 }
 for(const dates of [{joined_on:'1000-01-01',expires_on:'1001-01-01'},{joined_on:'9998-12-31',expires_on:'9999-12-31'}]){
  const f=fixture([{data:{items:[{...m,...dates}],next:null,decision_nonce:'d'}}]);
  assert.equal((await f.client.list()).items[0].joined_on,dates.joined_on);
 }
});

test('closing admin session aborts abandoned list, lookup and history reads in either response phase',async()=>{
 for(const action of ['list','find','history'] as const){
  for(const phase of ['headers','body']){
   let signal:AbortSignal|undefined,calls=0;
   const client=createAdminClient({siteOrigin:'https://arabiatrend.com',restNonce:'rest',send:async(_url,options)=>{
    calls++;signal=options.signal;
    assert.ok(signal instanceof AbortSignal);
    const pending=()=>new Promise((_resolve,reject)=>signal!.addEventListener('abort',()=>reject(new Error('aborted')),{once:true}));
    return phase==='headers'?pending():{ok:true,status:200,json:pending};
   }});
   const read=action==='list'?client.list():action==='find'?client.find(m.number):client.history(m.number);
   await Promise.resolve();
   assert.equal(signal?.aborted,false);
   client.dispose();client.dispose();
   assert.equal(signal?.aborted,true);
   await assert.rejects(read,/admin_session_closed/);
   await assert.rejects(client.list(),/admin_session_closed/);
   assert.equal(calls,1);
  }
 }
});
test('closing admin session does not abort completed reads or an in-flight decision',async()=>{
 let finish:any,calls=0;
 const reads:AbortSignal[]=[];
 const client=createAdminClient({siteOrigin:'https://arabiatrend.com',restNonce:'rest',send:async(_url,options)=>{
  calls++;
  if(calls<=2){
   assert.ok(options.signal instanceof AbortSignal);reads.push(options.signal);
   return {ok:true,status:200,json:async()=>calls===1?listing.data:{member:m,decision_nonce:'decision'}};
  }
  assert.equal(options.method,'POST');assert.equal(options.signal,undefined);
  return new Promise(resolve=>{finish=resolve;});
 }});
 await client.list();await client.find(m.number);
 const pending=client.decide('suspend',undefined,m);
 client.dispose();assert.ok(reads.every(signal=>!signal.aborted));
 finish({ok:true,status:200,json:async()=>({number:m.number,level:m.level,suspended:true,revision:2,changed:true})});
 await assert.rejects(pending,/admin_session_closed/);
 await assert.rejects(client.list(),/admin_session_closed/);
 assert.equal(calls,3);
});

test('exact lookup authorizes one decision without listing, and missing or malformed lookup nonce invalidates prior authorization',async()=>{
 const expected=m;
 const f=fixture([{data:{member:m,decision_nonce:'fresh'}},{data:{number:m.number,level:'reader',suspended:true,revision:2,changed:true}}]);
 await f.client.find(m.number);await f.client.decide('suspend',undefined,expected);
 assert.equal(f.calls.length,2);assert.equal(f.calls[0].url,'https://arabiatrend.com/wp-json/atn-community/v1/admin/members/'+m.number);
 assert.equal(JSON.parse(f.calls[1].options.body).nonce,'fresh');
 for(const decision_nonce of [undefined,null,'','bad nonce']){
  const g=fixture([listing,{data:{member:m,decision_nonce:'prior'}},{data:{member:m,decision_nonce}}]);
  await g.client.list();await g.client.find(m.number);await assert.rejects(g.client.find(m.number),/invalid_admin_response/);
  await assert.rejects(g.client.decide('suspend',undefined,expected),/refresh_required/);assert.equal(g.calls.length,3);
 }
});

test('invalid administrator input clears previous decision authorization without issuing requests',async()=>{
 const expected=m;
 const invalid:[(c:ReturnType<typeof createAdminClient>)=>Promise<unknown>,RegExp][]=[
  [c=>c.find('AT-000000'),/invalid_membership_number/],
  [c=>c.list('bad'),/invalid_membership_number/],
  [c=>c.list(null,21),/invalid_page_size/],
  [c=>c.history('bad'),/invalid_history_query/],
  [c=>c.history(m.number,-1),/invalid_history_query/],
  [c=>c.history(m.number,0,21),/invalid_page_size/],
  [c=>c.decide('suspend','reader',expected),/invalid_admin_decision/],
  [c=>c.decide('level','invalid',expected),/invalid_admin_decision/],
 ];
 for(const [invoke,error] of invalid){
  const f=fixture([{data:{member:m,decision_nonce:'old'}},{data:{member:m,decision_nonce:'fresh'}},{data:{number:m.number,level:m.level,suspended:true,revision:2,changed:true}}]);
  await f.client.find(m.number);
  await assert.rejects(invoke(f.client),error);
  await assert.rejects(f.client.decide('suspend',undefined,expected),/refresh_required/);
  assert.equal(f.calls.length,1);
  await f.client.find(m.number);
  await f.client.decide('suspend',undefined,expected);
  assert.equal(f.calls.length,3);
  assert.equal(JSON.parse(f.calls[2].options.body).nonce,'fresh');
 }
});


test('audit navigation or a newer revision invalidates an earlier administrative confirmation',async()=>{
 const current={...m,level:'participant',revision:2};
 const expected=current;
 for(const [target,items] of [[current.number,[{...row,revision:3}]],['AT-000002',[]]] as const){
  const f=fixture([{data:{member:current,decision_nonce:'old'}},{data:{items,next:null}},{data:{member:current,decision_nonce:'fresh'}},{data:{number:current.number,level:current.level,suspended:true,revision:3,changed:true}}]);
  await f.client.find(current.number);await f.client.history(target);
  await assert.rejects(f.client.decide('suspend',undefined,expected),/refresh_required/);
  assert.equal(f.calls.length,2);
  await f.client.find(current.number);await f.client.decide('suspend',undefined,expected);
  assert.equal(f.calls.length,4);assert.equal(JSON.parse(f.calls[3].options.body).nonce,'fresh');
 }
 for(const items of [[row]]){
  const f=fixture([{data:{member:current,decision_nonce:'current'}},{data:{items,next:null}},{data:{number:current.number,level:current.level,suspended:true,revision:3,changed:true}}]);
  await f.client.find(current.number);await f.client.history(current.number);
  await f.client.decide('suspend',undefined,expected);assert.equal(f.calls.length,3);
 }
});

test('enrollment revision one is not an administrative audit event',async()=>{
 const f=fixture([{data:{items:[{...row,revision:1}],next:null}},{data:{items:[row],next:null}}]);
 await assert.rejects(f.client.history(m.number),/invalid_admin_response/);
 assert.deepEqual((await f.client.history(m.number)).items,[row]);
});

test('contradictory same-revision audit events invalidate decision authorization without additional requests',async()=>{
 const current={...m,level:'participant',revision:2};
 const expected=current;
 for(const mismatch of [{new_level:'contributor'},{new_suspended:true}]){
  const f=fixture([{data:{member:current,decision_nonce:'old'}},{data:{items:[{...row,...mismatch}],next:null}},
   {data:{member:current,decision_nonce:'fresh'}},{data:{number:current.number,level:current.level,suspended:true,revision:3,changed:true}}]);
  await f.client.find(current.number);
  await assert.rejects(f.client.history(current.number),/invalid_admin_response/);
  await assert.rejects(f.client.decide('suspend',undefined,expected),/refresh_required/);
  assert.equal(f.calls.length,2);
  await f.client.find(current.number);
  await f.client.decide('suspend',undefined,expected);
  assert.equal(f.calls.length,4);
  assert.equal(JSON.parse(f.calls[3].options.body).nonce,'fresh');
 }
});


test('terminal audit across renewal gaps validates state without additional requests',async()=>{
 const current={...m,level:'participant',revision:4};
 const expected=current;
 for(const mismatch of [{new_level:'contributor'},{new_suspended:true}]){
  const f=fixture([{data:{member:current,decision_nonce:'old'}},{data:{items:[{...row,...mismatch}],next:null}},
   {data:{member:current,decision_nonce:'fresh'}},{data:{number:m.number,level:'participant',suspended:true,revision:5,changed:true}}]);
  await f.client.find(current.number);
  await assert.rejects(f.client.history(current.number),/invalid_admin_response/);
  await assert.rejects(f.client.decide('suspend',undefined,expected),/refresh_required/);
  assert.equal(f.calls.length,2);
  await f.client.find(current.number);
  await f.client.decide('suspend',undefined,expected);
  assert.equal(f.calls.length,4);
  assert.equal(JSON.parse(f.calls[3].options.body).nonce,'fresh');
 }
 const good=fixture([{data:{member:current,decision_nonce:'current'}},{data:{items:[row],next:null}},
  {data:{number:m.number,level:'participant',suspended:true,revision:5,changed:true}}]);
 await good.client.find(current.number);
 await good.client.history(current.number);
 await good.client.decide('suspend',undefined,expected);
 assert.equal(good.calls.length,3);
 const partial=fixture([{data:{member:current,decision_nonce:'current'}},
  {data:{items:[{...row,new_level:'contributor'}],next:2}},
  {data:{items:[{...row,revision:3,old_level:'contributor'}],next:null}},
  {data:{number:m.number,level:'participant',suspended:true,revision:5,changed:true}}]);
 await partial.client.find(current.number);
 const first=await partial.client.history(current.number,0,1);
 assert.equal(first.next,2);
 await partial.client.history(current.number,first.next!,1);
 await partial.client.decide('suspend',undefined,expected);
 assert.equal(partial.calls.length,4);
});

test('audit continuity spans renewal gaps and rejects contradictory or missing promised pages',async()=>{
 const current={...m,level:'participant',suspended:true,status:'suspended',revision:5};
 const expected=current;
 const second={...row,revision:5,old_level:'participant',old_suspended:false,new_suspended:true};
 const lookup={data:{member:current,decision_nonce:'d'}};
 const changed={data:{number:m.number,level:'participant',suspended:false,revision:6,changed:true}};
 for(const patch of [{old_level:'reader'},{old_suspended:true,new_level:'contributor'}]){
  const invalid={...second,...patch};
  const f=fixture([lookup,{data:{items:[row,invalid],next:null}}]);
  await f.client.find(m.number);
  await assert.rejects(f.client.history(m.number),/invalid_admin_response/);
  await assert.rejects(f.client.decide('reactivate',undefined,expected),/refresh_required/);
  assert.equal(f.calls.length,2);
 }
 for(const items of [[],[{...second,old_level:'reader'}],[{...second,old_suspended:true,new_level:'contributor'}]]){
  const f=fixture([lookup,{data:{items:[row],next:2}},{data:{items,next:null}}]);
  await f.client.find(m.number);
  const first=await f.client.history(m.number,0,1);
  await assert.rejects(f.client.history(m.number,first.next!,1),/invalid_admin_response/);
  await assert.rejects(f.client.decide('reactivate',undefined,expected),/refresh_required/);
  assert.equal(f.calls.length,3);
 }
 const good=fixture([lookup,{data:{items:[row],next:2}},{data:{items:[second],next:null}},changed]);
 await good.client.find(m.number);
 await good.client.history(m.number,0,1);
 await good.client.history(m.number,2,1);
 await good.client.decide('reactivate',undefined,expected);
 assert.equal(good.calls.length,4);
 const direct=fixture([lookup,{data:{items:[second],next:null}},changed]);
 await direct.client.find(m.number);
 await direct.client.history(m.number,2,1);
 await direct.client.decide('reactivate',undefined,expected);
 assert.equal(direct.calls.length,3);
});

test('complete audit must originate at enrollment and cannot omit existing administrative changes',async()=>{
 for(const after of [0,1]){
  for(const patch of [{level:'participant',revision:4},{suspended:true,status:'suspended',revision:4}]){
   const current={...m,...patch};
   const f=fixture([{data:{member:current,decision_nonce:'d'}},{data:{items:[],next:null}}]);
   await f.client.find(m.number);
   await assert.rejects(f.client.history(m.number,after),/invalid_admin_response/);
   await assert.rejects(f.client.decide('suspend',undefined,current),/refresh_required/);
   assert.equal(f.calls.length,2);
  }
  for(const patch of [{old_level:'contributor'},{old_suspended:true}]){
   const f=fixture([{data:{items:[{...row,...patch}],next:null}}]);
   await assert.rejects(f.client.history(m.number,after),/invalid_admin_response/);
   assert.equal(f.calls.length,1);
  }
  const renewed={...m,revision:4};
  const g=fixture([{data:{member:renewed,decision_nonce:'d'}},{data:{items:[],next:null}},
   {data:{number:m.number,level:'reader',suspended:true,revision:5,changed:true}}]);
  await g.client.find(m.number);
  await g.client.history(m.number,after);
  await g.client.decide('suspend',undefined,renewed);
  assert.equal(g.calls.length,3);
 }
 const current={...m,level:'participant',revision:4};
 const partial=fixture([{data:{member:current,decision_nonce:'d'}},{data:{items:[],next:null}},
  {data:{number:m.number,level:'participant',suspended:true,revision:5,changed:true}}]);
 await partial.client.find(m.number);
 await partial.client.history(m.number,4);
 await partial.client.decide('suspend',undefined,current);
 assert.equal(partial.calls.length,3);
});

test('admin refuses invalid initial or shortened annual terms before retaining decision authorization',async()=>{
 for(const patch of [
  {expires_on:'2027-12-05'},{expires_on:'2027-12-07'},
  {level:'honorary'},{suspended:true,status:'suspended'},
  {revision:2,expires_on:'2027-12-05'},
  {joined_on:'9999-01-01',expires_on:'9999-12-31'}
 ]){
  const invalid={...m,...patch};
  const f=fixture([{data:{member:m,decision_nonce:'old'}},
   {data:{member:invalid,decision_nonce:'invalid'}},
   {data:{items:[invalid],next:null,decision_nonce:'invalid'}}]);
  await f.client.find(m.number);
  await assert.rejects(f.client.find(m.number),/invalid_admin_response/);
  await assert.rejects(f.client.decide('suspend',undefined,{number:m.number,revision:1}),/refresh_required/);
  await assert.rejects(f.client.list(),/invalid_admin_response/);
  assert.equal(f.calls.length,3);
  assert.ok(f.calls.every(c=>c.options.method==='GET'));
 }
});
test('admin accepts leap-day first terms and legitimate later changes',async()=>{
 for(const patch of [
  {},{joined_on:'2024-02-29',expires_on:'2025-02-28'},
  {revision:2,level:'contributor'},
  {revision:2,suspended:true,status:'suspended'},
  {revision:2,expires_on:'2028-12-06'}
 ]){
  const valid={...m,...patch};
  const f=fixture([{data:{items:[valid],next:null,decision_nonce:'d'}},
   {data:{member:valid,decision_nonce:'d'}}]);
  assert.equal((await f.client.list()).items[0].expires_on,valid.expires_on);
  assert.equal((await f.client.find(m.number)).level,valid.level);
  assert.equal(f.calls.length,2);
 }
});


test('administrator consent binds every displayed membership field even at the same revision',async()=>{
 const current={...m,revision:3,level:'participant'};
 const changes=[{country:'EG'},{level:'contributor'},{status:'expiring'},
  {joined_on:'2026-12-05'},{expires_on:'2028-12-06'},{status:'suspended',suspended:true}];
 for(const patch of changes){
  const replacement={...current,...patch};
  const f=fixture([{data:{member:current,decision_nonce:'old'}},{data:{member:replacement,decision_nonce:'new'}},
   {data:{member:replacement,decision_nonce:'fresh'}},{data:{number:m.number,level:replacement.level,suspended:!replacement.suspended,revision:4,changed:true}}]);
  const reviewed=await f.client.find(current.number);
  await f.client.find(current.number);
  const action=replacement.suspended?'reactivate':'suspend';
  await assert.rejects(f.client.decide(action,undefined,reviewed),/refresh_required/);
  await assert.rejects(f.client.decide(action,undefined,replacement),/refresh_required/);
  assert.equal(f.calls.length,2);
  const fresh=await f.client.find(current.number);
  await f.client.decide(action,undefined,fresh);
  assert.equal(f.calls.length,4);
  assert.equal(JSON.parse(f.calls[3].options.body).nonce,'fresh');
 }
 const f=fixture([{data:{member:current,decision_nonce:'old'}}]);
 await f.client.find(current.number);
 await assert.rejects(f.client.decide('suspend',undefined,{number:current.number,revision:current.revision}),/refresh_required/);
 assert.equal(f.calls.length,1);
});
