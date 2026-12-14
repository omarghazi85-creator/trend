import test from 'node:test';
import assert from 'node:assert/strict';
import {consumeCardFragment,verifyCard,renderVerification} from '../community/card-verification.mjs';
const token='a'.repeat(64),origin='https://arabiatrend.com';
const endpoint='/wp-json/atn-community/v1/verify';
const ok=(data)=>({ok:true,status:200,json:async()=>data});

test('QR fragment is removed from history before it is returned, invalid fragments are cleared',()=>{
  const calls=[];
  const l={hash:'#token='+token,pathname:'/community/verify/',search:''};
  const h={replaceState:(...args)=>{calls.push(args);l.hash='';}};
  assert.equal(consumeCardFragment(l,h),token);
  assert.deepEqual(calls,[[null,'','/community/verify/']]);
  l.hash='#token=invalid';
  assert.equal(consumeCardFragment(l,h),null);
  assert.equal(calls.length,2);
  l.hash='#token='+token;
  assert.equal(consumeCardFragment(l,{replaceState(){throw Error('blocked')}}),null);
  assert.equal(consumeCardFragment(l,{replaceState(){}}),null);
  assert.equal(l.hash,'#token='+token);
  l.hash='#token='+token+'\n';
  assert.equal(consumeCardFragment(l,h),null);
});

test('verification transmits only JSON body to exact same-origin route, no cookies or redirects',async()=>{
  const calls=[];
  const result=await verifyCard(token,endpoint,origin,async(...args)=>{
    calls.push(args);return ok({level:'reader',status:'active',expires_on:'2027-12-05',email:'private',token});
  });
  assert.deepEqual(calls,[[origin+endpoint,{method:'POST',credentials:'omit',cache:'no-store',redirect:'error',referrerPolicy:'no-referrer',headers:{'Content-Type':'application/json','Accept':'application/json'},body:JSON.stringify({token})}]]);
  assert.deepEqual(result,{message:'العضوية لا تمثل اعتمادًا صحفيًا رسميًا',level:'قارئ',status:'سارية',expires_on:'2027-12-05'});
});

test('foreign endpoints, malformed tokens and URL parameters never initiate a request',async()=>{
  let count=0;const send=async()=>{count++;return ok({})};
  for(const path of ['https://evil.example'+endpoint,endpoint+'?token='+token,endpoint+'#x','/other','http://arabiatrend.com'+endpoint]) await verifyCard(token,path,origin,send);
  await verifyCard('bad',endpoint,origin,send);
  assert.equal(count,0);
});

test('expired and suspended are explicit; unexpected payloads and failures remain private',async()=>{
  for(const [status,label] of [['expired','منتهية'],['suspended','معلقة']]){
    const result=await verifyCard(token,endpoint,origin,async()=>ok({level:'honorary',status,expires_on:'2027-12-05'}));
    assert.equal(result.status,label);
  }
  for(const data of [{level:'constructor',status:'active',expires_on:'2027-12-05'},{level:'reader',status:'active',expires_on:'2027-02-30'}]){
    const result=await verifyCard(token,endpoint,origin,async()=>ok(data));
    assert.equal(result.level,'');
  }
  const result=await verifyCard(token,endpoint,origin,async()=>{throw Error(token)});
  assert.equal(JSON.stringify(result).includes(token),false);
  const nodes=Object.fromEntries(['message','level','status','expires_on'].map(k=>[k,{textContent:'previous'}]));
  renderVerification(nodes,result);
  assert.equal(nodes.status.textContent,'');
});

test('plain permalink is supported and rate limit is distinct from missing membership',async()=>{
  const route='/?rest_route=/atn-community/v1/verify';
  const limited=await verifyCard(token,route,origin,async url=>{assert.equal(url,origin+route);return {ok:false,status:429}});
  const missing=await verifyCard(token,route,origin,async()=>({ok:false,status:404}));
  assert.notEqual(limited.message,missing.message);
  assert.equal(limited.level,'');
  assert.equal(missing.level,'');
});


test('public verification rejects a caller-supplied foreign origin even with a valid relative endpoint',async()=>{
  let sent=0;
  const send=async()=>{sent++;return ok({level:'reader',status:'active',expires_on:'2027-12-05'})};
  for(const wrong of ['https://example.net','https://arabiatrend.com.evil.example','https://www.arabiatrend.com','http://arabiatrend.com','https://arabiatrend.com:8443']){
    const result=await verifyCard(token,endpoint,wrong,send);
    assert.equal(result.level,'');assert.equal(result.status,'');
  }
  assert.equal(sent,0);
  assert.equal((await verifyCard(token,endpoint,origin,send)).level,'قارئ');
  assert.equal(sent,1);
});

test('public verification rejects non-string level or status instead of coercing arrays',async()=>{
  const valid={level:'reader',status:'active',expires_on:'2027-12-05'};
  for(const fields of [{level:['reader']},{status:['active']},{level:['reader'],status:['active']},{level:null},{status:1}]){
    const result=await verifyCard(token,endpoint,origin,async()=>ok({...valid,...fields}));
    assert.equal(result.level,'');assert.equal(result.status,'');assert.equal(result.expires_on,'');
  }
  const result=await verifyCard(token,endpoint,origin,async()=>ok(valid));
  assert.equal(result.level,'قارئ');assert.equal(result.status,'سارية');
});

test('public verification only displays expiry dates representable by the membership database',async()=>{
 for(const expires_on of ['0000-01-01','0001-01-01','0999-12-31','1000-02-29']){
  const result=await verifyCard(token,endpoint,origin,async()=>ok({level:'reader',status:'active',expires_on}));
  assert.equal(result.expires_on,'');assert.equal(result.level,'');assert.equal(result.status,'');
 }
 for(const expires_on of ['1000-01-01','2000-02-29','9999-12-31']){
  const result=await verifyCard(token,endpoint,origin,async()=>ok({level:'reader',status:'active',expires_on}));
  assert.equal(result.expires_on,expires_on);assert.equal(result.level,'قارئ');
 }
});
