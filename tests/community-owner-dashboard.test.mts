import test from 'node:test';
import assert from 'node:assert/strict';
import {mountOwnerDashboard} from '../community/owner-dashboard.mjs';
import {createOwnerClient} from '../community/owner-client.mjs';
const origin='https://arabiatrend.com';
const token='a'.repeat(64), proof='1796480000.'+'b'.repeat(32)+'.'+'c'.repeat(64);
const member={number:'AT-000123',country:'SD',level:'reader',status:'expiring',joined_on:'2025-12-10',expires_on:'2026-12-10',verification_token:token,revision:1,can_renew:true};
const nonces={enrollment_request:'request-nonce',enrollment_confirm:'confirm-nonce',membership_renew:'renew-nonce'};
const ok=data=>({ok:true,status:200,json:async()=>data});
function fixture(responses){
 const doc={createElement(tag){
   return {tag,textContent:'',children:[],attrs:{},handlers:{},hidden:false,disabled:false,value:'',
     setAttribute(k,v){this.attrs[k]=v},append(...nodes){this.children.push(...nodes)},
     addEventListener(k,fn){this.handlers[k]=fn},click(){return this.handlers.click?.()}};
 }};
 const root={ownerDocument:doc,children:[],replaceChildren(...nodes){this.children=nodes}};
 const calls=[];
 const client=createOwnerClient({origin,restNonce:'rest-nonce',send:async(url,options)=>{calls.push({url,options});return responses.shift();}});
 const section=mountOwnerDashboard(root,{client});
 const [,,message,refresh,registration,details,renew]=section.children;
 const [countryLabel,request,proofLabel,confirm]=registration.children;
 const country=countryLabel.children[0],code=proofLabel.children[0];
 return {root,section,client,calls,message,refresh,registration,details,renew,country,request,code,confirm};
}
test('owner view starts idle, registers through explicit actions and clears the proof without rendering private data',async()=>{
 const f=fixture([ok({member:null,nonces}),ok({status:'verification_requested'}),ok({...member,email:'private@example.com'})]);
 assert.equal(f.calls.length,0);assert.equal(f.registration.hidden,true);
 assert.equal(mountOwnerDashboard(f.root,{client:f.client}),f.section);
 await f.refresh.click();assert.equal(f.registration.hidden,false);
 f.country.value='SD';await f.request.click();
 assert.equal(f.country.disabled,true);assert.equal(f.request.disabled,true);
 await f.request.click();assert.equal(f.calls.length,2);
 f.code.value=proof;await f.confirm.click();
 assert.equal(f.code.value,'');assert.equal(f.details.hidden,false);assert.equal(f.registration.hidden,true);
 assert.equal(f.calls.length,3);
 assert.ok(f.details.children.some(n=>n.textContent==='AT-000123'));
 assert.ok(f.details.children.some(n=>n.textContent==='قارئ'));
 const rendered=JSON.stringify(f.section);
 for(const secret of [proof,token,'private@example.com','rest-nonce'])assert.ok(!rendered.includes(secret));
});
test('explicit renewal refreshes the visible dates and does not extend twice',async()=>{
 const renewed={...member,revision:2,expires_on:'2027-12-10',status:'active',can_renew:false};
 const f=fixture([ok({member,nonces}),ok(renewed)]);
 await f.refresh.click();assert.equal(f.renew.hidden,false);
 await f.renew.click();assert.equal(f.renew.hidden,true);
 assert.ok(f.details.children.some(n=>n.textContent==='2027-12-10'));
 await f.renew.click();assert.equal(f.calls.length,2);
});
test('failed renewal clears old dates and forces explicit refresh; no retry or error details leak',async()=>{
 const f=fixture([ok({member,nonces}),{ok:false,status:409}]);
 await f.refresh.click();await f.renew.click();
 assert.equal(f.details.hidden,true);assert.equal(f.renew.hidden,true);
 assert.ok(f.details.children.filter(n=>n.tag==='dd').every(n=>n.textContent===''));
 assert.match(f.message.textContent,/أعد الاستعلام/);
 await f.renew.click();assert.equal(f.calls.length,2);
});
test('already-existing membership requires a fresh lookup before any further enrollment action',async()=>{
 const f=fixture([ok({member:null,nonces}),ok({status:'already_member'})]);
 await f.refresh.click();f.country.value='SD';await f.request.click();
 assert.equal(f.registration.hidden,true);f.code.value=proof;await f.confirm.click();
 assert.equal(f.calls.length,2);
});


test('leaving enrollment clears a pasted proof on existing membership or failed request',async()=>{
 for(const response of [ok({status:'already_member'}),{ok:false,status:429}]){
  const f=fixture([ok({member:null,nonces}),response]);
  await f.refresh.click();f.country.value='SD';f.code.value=proof;
  await f.request.click();
  assert.equal(f.registration.hidden,true);assert.equal(f.code.value,'');
  assert.equal(f.calls.length,2);
 }
});

test('confirmation of an existing renewable member requires an explicit fresh lookup',async()=>{
 const f=fixture([ok({member:null,nonces}),ok(member),ok({member,nonces})]);
 await f.refresh.click();f.country.value='SD';f.code.value=proof;await f.confirm.click();
 assert.equal(f.renew.hidden,true);assert.match(f.message.textContent,/أعد الاستعلام قبل التجديد/);
 await f.renew.click();assert.equal(f.calls.length,2);
 await f.refresh.click();assert.equal(f.renew.hidden,false);
});
test('expired email proof clears the input and directs the member to request a fresh code without retrying',async()=>{
 const f=fixture([ok({member:null,nonces}),{ok:false,status:400,json:async()=>({error:'invalid_email_proof'})}]);
 await f.refresh.click();f.country.value='SD';f.code.value=proof;await f.confirm.click();
 assert.equal(f.code.value,'');assert.equal(f.registration.hidden,true);
 assert.match(f.message.textContent,/اطلب رمزًا جديدًا/);assert.equal(f.calls.length,2);
});
