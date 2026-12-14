import test from 'node:test';
import assert from 'node:assert/strict';
import {createOwnerClient} from '../community/owner-client.mjs';
const origin='https://arabiatrend.com',restNonce='rest-nonce';
const nonces={enrollment_request:'request-nonce',enrollment_confirm:'confirm-nonce',membership_renew:'renew-nonce'};
const member={number:'AT-000123',country:'SD',level:'reader',status:'expiring',joined_on:'2025-12-10',expires_on:'2026-12-10',
 verification_token:'a'.repeat(64),revision:1,can_renew:true};
const proof='1796480000.'+'b'.repeat(32)+'.'+'c'.repeat(64);
const ok=(value:any)=>({ok:true,status:200,json:async()=>value});
function fixture(responses:any[],plainPermalinks=false){
 const calls:any[]=[];
 const client=createOwnerClient({origin,restNonce,plainPermalinks,send:async(url:any,options:any)=>{
   calls.push({url,options});return responses.shift();
 }});
 return {client,calls};
}
test('owner client starts idle and performs explicit private enrollment using distinct action nonces',async()=>{
 const {client,calls}=fixture([ok({member:null,nonces}),ok({status:'verification_requested'}),ok({...member,email:'private@example.com',user_id:9})]);
 assert.equal(calls.length,0);
 assert.equal(await client.view(),null);
 assert.equal(await client.requestProof('SD'),'verification_requested');
 assert.deepEqual(await client.confirm('SD',proof),member);
 assert.equal(calls.length,3);
 assert.equal(calls[0].url,origin+'/wp-json/atn-community/v1/membership');
 assert.equal(calls[0].options.body,undefined);
 assert.deepEqual(JSON.parse(calls[1].options.body),{nonce:nonces.enrollment_request,country:'SD'});
 assert.deepEqual(JSON.parse(calls[2].options.body),{nonce:nonces.enrollment_confirm,country:'SD',proof});
 for(const {url,options} of calls){
   assert.equal(options.credentials,'same-origin');assert.equal(options.redirect,'error');
   assert.equal(options.cache,'no-store');assert.equal(options.referrerPolicy,'no-referrer');
   assert.equal(options.headers['X-WP-Nonce'],restNonce);
   assert.ok(!url.includes(proof));assert.ok(!url.includes(restNonce));
 }
});
test('plain permalink renewal derives the current revision and rejects duplicate extension',async()=>{
 const renewed={...member,expires_on:'2027-12-10',status:'active',can_renew:false,revision:2};
 const {client,calls}=fixture([ok({member,nonces}),ok(renewed)],true);
 assert.deepEqual(await client.view(),member);assert.deepEqual(await client.renew(member),renewed);
 await assert.rejects(client.renew(member),/renewal_not_available/);
 assert.equal(calls.length,2);
 assert.equal(calls[1].url,origin+'/?rest_route=/atn-community/v1/membership-renew');
 assert.deepEqual(JSON.parse(calls[1].options.body),{nonce:nonces.membership_renew,revision:1});
});
test('rejects unsafe origins, malformed inputs and missing action authorization without any network call',async()=>{
 const {client,calls}=fixture([]);
 for(const unsafe of ['http://arabiatrend.com','https://other.example','https://arabiatrend.com/']){
   assert.throws(()=>createOwnerClient({origin:unsafe,restNonce}));
 }
 await assert.rejects(client.requestProof('sd'),/invalid_country/);
 await assert.rejects(client.confirm('SD','bad'),/invalid_proof/);
 await assert.rejects(client.requestProof('SD'),/refresh_required/);
 await assert.rejects(client.renew(member),/renewal_not_available/);
 assert.equal(calls.length,0);
});
test('a pending mutation blocks concurrent requests and an uncertain response requires explicit refresh',async()=>{
 let resolve:any;
 let calls=0;
 const client=createOwnerClient({origin,restNonce,send:async()=>{
   calls++;if(calls===1)return ok({member,nonces});
   return new Promise(r=>{resolve=r;});
 }});
 await client.view();
 const pending=client.renew(member);
 await assert.rejects(client.renew(member),/request_in_progress/);
 await assert.rejects(client.view(),/request_in_progress/);
 resolve({ok:false,status:409});
 await assert.rejects(pending,/refresh_required/);
 await assert.rejects(client.renew(member),/renewal_not_available/);
 assert.equal(calls,2);
});
test('malformed member or changed permanent identity fails closed and does not retry',async()=>{
 const a=fixture([ok({member:{...member,expires_on:'2026-02-30'},nonces})]);
 await assert.rejects(a.client.view(),/invalid_member_response/);
 const b=fixture([ok({member,nonces}),ok({...member,number:'AT-000999',expires_on:'2027-12-10',revision:2,status:'active',can_renew:false})]);
 await b.client.view();await assert.rejects(b.client.renew(member),/invalid_member_response/);
 await assert.rejects(b.client.renew(member),/renewal_not_available/);
 assert.equal(b.calls.length,2);
});


test('unassigned locations are rejected before owner requests or card data admission',async()=>{
 for(const code of ['ZZ','EU','XK','AA','UK','SD\\n']){
  const f=fixture([ok({member:null,nonces})]);await f.client.view();
  await assert.rejects(f.client.requestProof(code),/invalid_country/);
  await assert.rejects(f.client.confirm(code,proof),/invalid_country/);
  assert.equal(f.calls.length,1);
  const g=fixture([ok({member:{...member,country:code},nonces})]);
  await assert.rejects(g.client.view(),/invalid_member_response/);
  await assert.rejects(g.client.renew(member),/renewal_not_available/);
  assert.equal(g.calls.length,1);
 }
 for(const code of ['SA','EG','SD','SO','DJ','KM']){
  const f=fixture([ok({member:{...member,country:code},nonces})]);
  assert.equal((await f.client.view())?.country,code);
 }
});

test('enrollment conflicts and confirmations invalidate stale action authorizations',async()=>{
 const conflict=fixture([ok({member:null,nonces}),ok({status:'already_member'})]);
 await conflict.client.view();await conflict.client.requestProof('SD');
 await assert.rejects(conflict.client.confirm('SD',proof),/refresh_required/);
 assert.equal(conflict.calls.length,2);
 const confirmed=fixture([ok({member:null,nonces}),ok(member),ok({member,nonces}),ok({...member,expires_on:'2027-12-10',status:'active',can_renew:false,revision:2})]);
 await confirmed.client.view();await confirmed.client.confirm('SD',proof);
 await assert.rejects(confirmed.client.renew(member),/refresh_required/);
 assert.equal(confirmed.calls.length,2);
 await confirmed.client.view();await confirmed.client.renew(member);
 assert.equal(confirmed.calls.length,4);
});
test('confirmation distinguishes an expired or invalid email proof without exposing arbitrary server errors',async()=>{
 for(const [error,expected] of [['invalid_email_proof','invalid_proof'],['private-proof-content','invalid_payload']]){
  const f=fixture([ok({member:null,nonces}),{ok:false,status:400,json:async()=>({error})}]);
  await f.client.view();
  await assert.rejects(f.client.confirm('SD',proof),new RegExp('^Error: '+expected+'$'));
  await assert.rejects(f.client.confirm('SD',proof),/refresh_required/);
  assert.equal(f.calls.length,2);
 }
 const f=fixture([ok({member:null,nonces})]);await f.client.view();
 await assert.rejects(f.client.confirm('SD','0.'+'b'.repeat(32)+'.'+'c'.repeat(64)),/invalid_proof/);
 assert.equal(f.calls.length,1);
});


test('disposed owner client rejects all later requests and cannot reuse an enrollment authorization',async()=>{
 const f=fixture([ok({member:null,nonces})]);await f.client.view();
 f.client.dispose();f.client.dispose();
 await assert.rejects(f.client.view(),/owner_session_closed/);
 await assert.rejects(f.client.requestProof('SD'),/owner_session_closed/);
 await assert.rejects(f.client.confirm('SD',proof),/owner_session_closed/);
 await assert.rejects(f.client.renew(member),/owner_session_closed/);
 assert.equal(f.calls.length,1);
});
test('disposing during response decoding prevents a delayed read or renewal restoring private owner state',async()=>{
 for(const action of ['view','renew'] as const){
  let finish:any,calls=0;
  const delayed={ok:true,status:200,json:()=>new Promise(resolve=>{finish=resolve;})};
  const client=createOwnerClient({origin,restNonce,send:async()=>{
   calls++;return action==='renew'&&calls===1?ok({member,nonces}):delayed;
  }});
  if(action==='renew')await client.view();
  const pending=(action==='renew'?client.renew(member):client.view());
  while(!finish)await Promise.resolve();
  client.dispose();
  finish(action==='view'?{member,nonces}:{...member,revision:2,expires_on:'2027-12-10',status:'active',can_renew:false});
  await assert.rejects(pending,/owner_session_closed/);
  await assert.rejects(client.view(),/owner_session_closed/);
  await assert.rejects(client.renew(member),/owner_session_closed/);
  assert.equal(calls,action==='view'?1:2);
 }
});


for(const status of [401,403]) test(`WordPress ${status} closes owner session without retrying a read or renewal`,async()=>{
 for(const action of ['view','renew'] as const){
  const denial={ok:false,status,json:async()=>{throw new Error('must_not_read_private_error');}};
  const f=fixture(action==='renew'?[ok({member,nonces}),denial]:[denial]);
  if(action==='renew')await f.client.view();
  await assert.rejects((action==='renew'?f.client.renew(member):f.client.view()),/^Error: authentication_required$/);
  await assert.rejects(f.client.view(),/owner_session_closed/);
  await assert.rejects(f.client.renew(member),/owner_session_closed/);
  await assert.rejects(f.client.requestProof('SD'),/owner_session_closed/);
  assert.equal(f.calls.length,action==='renew'?2:1);
 }
});

test('owner rejects noncanonical, zero and non-string membership identities before storing any authorization',async()=>{
 for(const number of ['AT-000000','AT-0000123','AT-0123456','AT-1234567890123456789','AT-000123\n',['AT-000123'],123,null]){
  const f=fixture([ok({member:{...member,number},nonces})]);
  await assert.rejects(f.client.view(),/invalid_member_response/);
  await assert.rejects(f.client.renew(member),/renewal_not_available/);
  await assert.rejects(f.client.requestProof('SD'),/refresh_required/);
  assert.equal(f.calls.length,1);
 }
 for(const number of ['AT-000001','AT-999999','AT-1000000','AT-999999999999999999']){
  const f=fixture([ok({member:{...member,number},nonces})]);
  assert.equal((await f.client.view())?.number,number);
 }
});

test('renewal rejects a shortened term or nonactive result and clears stale authorization',async()=>{
 const renewed={...member,expires_on:'2027-12-10',status:'active',can_renew:false,revision:2};
 for(const patch of [
  {expires_on:'2026-12-11'},{expires_on:'2027-12-09'},
  {status:'suspended'},{status:'expired',can_renew:true},{status:'expiring',can_renew:true}
 ]){
  const f=fixture([ok({member,nonces}),ok({...renewed,...patch})]);
  await f.client.view();
  await assert.rejects(f.client.renew(member),/invalid_member_response/);
  await assert.rejects(f.client.renew(member),/renewal_not_available/);
  assert.equal(f.calls.length,2);
 }
});
test('renewal accepts the server calendar anniversary including leap-day clamp and later expired renewal',async()=>{
 for(const [priorExpiry,nextExpiry,status] of [
  ['2028-02-29','2029-02-28','expiring'],
  ['2026-12-10','2028-01-15','expired'],
  ['2026-12-10','2027-12-11','expiring']
 ]){
  // These are subsequent terms, not newly issued memberships.
  const prior={...member,expires_on:priorExpiry,status,revision:2};
  const renewed={...prior,expires_on:nextExpiry,status:'active',can_renew:false,revision:3};
  const f=fixture([ok({member:prior,nonces}),ok(renewed)]);
  await f.client.view();
  assert.deepEqual(await f.client.renew(prior),renewed);
  await assert.rejects(f.client.renew(prior),/renewal_not_available/);
  assert.equal(f.calls.length,2);
 }
});


test('renewal is bound to the member identity and revision shown at explicit lookup',async()=>{
 for(const replacement of [{...member,number:'AT-000124'},{...member,revision:2}]){
  const f=fixture([ok({member,nonces}),ok({member:replacement,nonces})]);
  const displayed=await f.client.view();await f.client.view();
  await assert.rejects(f.client.renew(displayed),/refresh_required/);
  await assert.rejects(f.client.renew(replacement),/renewal_not_available/);
  assert.equal(f.calls.length,2);assert.ok(f.calls.every(c=>c.options.method==='GET'));
 }
 const f=fixture([ok({member,nonces})]);await f.client.view();
 await assert.rejects(f.client.renew(undefined),/refresh_required/);assert.equal(f.calls.length,1);
});

test('owner rejects database-incompatible dates before retaining membership or action authorization',async()=>{
 for(const patch of [{joined_on:'0000-01-01'},{joined_on:'0999-12-31'},{joined_on:'0001-01-01',expires_on:'0999-12-31'},{expires_on:'0000-12-31'}]){
  const f=fixture([ok({member:{...member,...patch},nonces})]);
  await assert.rejects(f.client.view(),/invalid_member_response/);
  await assert.rejects(f.client.renew(member),/renewal_not_available/);
  await assert.rejects(f.client.requestProof('SD'),/refresh_required/);
  assert.equal(f.calls.length,1);
 }
 for(const dates of [{joined_on:'1000-01-01',expires_on:'1001-01-01'},{joined_on:'9998-12-31',expires_on:'9999-12-31'}]){
  const valid={...member,...dates};const f=fixture([ok({member:valid,nonces})]);
  assert.deepEqual(await f.client.view(),valid);
 }
});

test('disposing an owner lookup aborts only the abandoned GET and never retries it',async()=>{
 for(const phase of ['headers','body']){
  let signal:AbortSignal|undefined,calls=0;
  const client=createOwnerClient({origin,restNonce,send:async(_url,options)=>{
   calls++;signal=options.signal;
   assert.ok(signal instanceof AbortSignal);
   const pending=()=>new Promise((_resolve,reject)=>signal!.addEventListener('abort',()=>reject(new Error('aborted')),{once:true}));
   if(phase==='headers')return pending();
   return {ok:true,status:200,json:pending};
  }});
  const lookup=client.view();
  await Promise.resolve();
  assert.equal(signal?.aborted,false);
  client.dispose();client.dispose();
  assert.equal(signal?.aborted,true);
  await assert.rejects(lookup,/owner_session_closed/);
  await assert.rejects(client.view(),/owner_session_closed/);
  assert.equal(calls,1);
 }
});
test('disposing after a completed lookup does not abort it or an in-flight renewal',async()=>{
 let readSignal:AbortSignal|undefined,finish:any,calls=0;
 const client=createOwnerClient({origin,restNonce,send:async(_url,options)=>{
  calls++;
  if(calls===1){readSignal=options.signal;return ok({member,nonces});}
  assert.equal(options.method,'POST');assert.equal(options.signal,undefined);
  return new Promise(resolve=>{finish=resolve;});
 }});
 await client.view();
 const pending=client.renew(member);
 client.dispose();
 assert.equal(readSignal?.aborted,false);
 finish(ok({...member,revision:2,status:'active',can_renew:false,expires_on:'2027-12-10'}));
 await assert.rejects(pending,/owner_session_closed/);
 await assert.rejects(client.view(),/owner_session_closed/);
 assert.equal(calls,2);
});

test('owner accepts only a valid first annual term and enrollment state, retaining later administrative changes',async()=>{
 const invalid=[
  {expires_on:'2026-12-09'},{expires_on:'2026-12-11'},
  {level:'participant'},{status:'suspended',can_renew:false},
  {revision:2,expires_on:'2026-12-09'}
 ];
 for(const patch of invalid){
  const bad={...member,...patch};
  const f=fixture([ok({member:bad,nonces})]);
  await assert.rejects(f.client.view(),/invalid_member_response/);
  await assert.rejects(f.client.renew(member),/renewal_not_available/);
  assert.equal(f.calls.length,1);
  const g=fixture([ok({member:null,nonces}),ok(bad)]);
  await g.client.view();
  await assert.rejects(g.client.confirm('SD',proof),/invalid_member_response/);
  await assert.rejects(g.client.confirm('SD',proof),/refresh_required/);
  assert.equal(g.calls.length,2);
 }
 for(const patch of [
  {},{joined_on:'2024-02-29',expires_on:'2025-02-28'},
  {revision:2,level:'participant'},
  {revision:2,status:'suspended',can_renew:false},
  {revision:2,expires_on:'2027-12-10',status:'active',can_renew:false}
 ]){
  const valid={...member,...patch};
  const f=fixture([ok({member:valid,nonces})]);
  assert.deepEqual(await f.client.view(),valid);
 }
});

 test('same-revision changes in the displayed renewal snapshot require a fresh explicit lookup',async()=>{
  const prior={...member,revision:3};
  for(const patch of [{country:'SO'},{level:'participant'},{status:'expired'},{joined_on:'2024-12-10'},{expires_on:'2027-12-10'},{verification_token:'b'.repeat(64)}]){
   const changed={...prior,...patch};
   const f=fixture([ok({member:prior,nonces}),ok({member:changed,nonces})]);
   const displayed=await f.client.view();await f.client.view();
   await assert.rejects(f.client.renew(displayed),/refresh_required/);
   await assert.rejects(f.client.renew(changed),/renewal_not_available/);
   assert.equal(f.calls.length,2);assert.ok(f.calls.every(c=>c.options.method==='GET'));
  }
  const renewed={...prior,revision:4,status:'active',can_renew:false,expires_on:'2027-12-10'};
  const valid=fixture([ok({member:prior,nonces}),ok({member:{...prior},nonces}),ok(renewed)]);
  const displayed=await valid.client.view();await valid.client.view();
  assert.deepEqual(await valid.client.renew(displayed),renewed);
  assert.deepEqual(JSON.parse(valid.calls[2].options.body),{nonce:nonces.membership_renew,revision:3});
 });
