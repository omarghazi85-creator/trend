import test from 'node:test';
import assert from 'node:assert/strict';
import {mountOwnerDashboard,unmountOwnerDashboard} from '../community/owner-dashboard.mjs';
import {createOwnerClient} from '../community/owner-client.mjs';
const origin='https://arabiatrend.com';
const token='a'.repeat(64), proof='1796480000.'+'b'.repeat(32)+'.'+'c'.repeat(64);
const member={number:'AT-000123',country:'SD',level:'reader',status:'expiring',joined_on:'2025-12-10',expires_on:'2026-12-10',verification_token:token,revision:1,can_renew:true};
const nonces={enrollment_request:'request-nonce',enrollment_confirm:'confirm-nonce',membership_renew:'renew-nonce'};
const ok=data=>({ok:true,status:200,json:async()=>data});
function fixture(responses,card=null,failDispose=false){
 const page=new EventTarget();let reloads=0;
 Object.defineProperty(page,'location',{value:{reload(){reloads++;}}});
 const doc={defaultView:page,createElement(tag){
   return {tag,textContent:'',children:[],attrs:{},handlers:{},hidden:false,disabled:false,value:'',
     setAttribute(k,v){this.attrs[k]=v},removeAttribute(k){delete this.attrs[k]},append(...nodes){this.children.push(...nodes)},
     getContext(){return {fillStyle:'',font:'',direction:'',textAlign:'',fillRect(){},drawImage(){},measureText(s){return {width:s.length*10}},fillText(){},getImageData(x,y,w,h){return {data:new Uint8ClampedArray(w*h*4)}}}},
     toBlob(cb){cb(new Blob(['synthetic image'],{type:'image/png'}))},
     addEventListener(k,fn){this.handlers[k]=fn},click(){return this.handlers.click?.()}};
 }};
 const root={ownerDocument:doc,children:[],replaceChildren(...nodes){this.children=nodes}};
 const calls=[];
 const transport=createOwnerClient({origin,restNonce:'rest-nonce',send:async(url,options)=>{calls.push({url,options});return responses.shift();}});
 const client=failDispose?{...transport,dispose(){transport.dispose();throw new Error('dispose_failed');}}:transport;
 const section=mountOwnerDashboard(root,{client,card});
 const [,,message,refresh,registration,details,renew]=section.children;
 const [countryLabel,request,proofLabel,confirm]=registration.children;
 const country=countryLabel.children[0],code=proofLabel.children[0];
 const panel=section.children[8];
 return {root,section,client,calls,message,refresh,registration,details,renew,country,request,code,confirm,panel,page,reloads:()=>reloads};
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

const testCard={name_ar:'محمد أحمد',name_en:'Mohammed Ahmed',brand:{accent:'#123d3a',logo:{currentSrc:origin+'/test-logo.png',naturalWidth:600,naturalHeight:200,complete:true}}};
test('card controls require approved inputs and explicit owner actions; download is local and invalidated on renewal',async()=>{
 const without=fixture([ok({member,nonces})]);await without.refresh.click();assert.equal(without.panel,undefined);
 const renewed={...member,revision:2,expires_on:'2027-12-10',status:'active',can_renew:false};
 const f=fixture([ok({member,nonces}),ok(renewed)],testCard);
 const [png,pdf,link]=f.panel.children;
 assert.equal(f.panel.hidden,true);await png.click();assert.equal(f.calls.length,0);
 await f.refresh.click();assert.equal(f.panel.hidden,false);assert.equal(link.hidden,true);
 await png.click();const first=link.attrs.href;assert.match(first,/^blob:/);assert.equal(link.attrs.download,'arabiatrend-membership.png');
 assert.equal((await (await fetch(first)).blob()).type,'image/png');
 await pdf.click();const second=link.attrs.href;assert.notEqual(second,first);
 await assert.rejects(fetch(first));assert.equal((await (await fetch(second)).blob()).type,'application/pdf');
 assert.equal(f.calls.length,1);
 await f.renew.click();assert.equal(link.hidden,true);assert.equal(link.attrs.href,undefined);await assert.rejects(fetch(second));
 assert.equal(f.calls.length,2);assert.ok(f.details.children.some(n=>n.textContent==='2027-12-10'));
});
test('failed card creation neither exposes a partial download nor discards the current owner view',async()=>{
 const f=fixture([ok({member,nonces})],{...testCard,brand:{...testCard.brand,logo:{...testCard.brand.logo,currentSrc:'https://elsewhere.example/logo.png'}}});
 await f.refresh.click();const [png,,link]=f.panel.children;await png.click();
 assert.equal(link.hidden,true);assert.equal(link.attrs.href,undefined);assert.equal(f.details.hidden,false);
 assert.match(f.message.textContent,/تعذر إعداد البطاقة/);assert.equal(f.calls.length,1);
});


test('changing the authenticated owner context revokes the old card and clears detached member data',async()=>{
 const f=fixture([ok({member,nonces})],testCard);
 await f.refresh.click();const [png,,link]=f.panel.children;await png.click();const url=link.attrs.href;
 assert.match(url,/^blob:/);
 const next=fixture([]);
 const replacement=mountOwnerDashboard(f.root,{client:next.client});
 assert.notEqual(replacement,f.section);assert.equal(f.root.children[0],replacement);
 assert.equal(link.attrs.href,undefined);await assert.rejects(fetch(url));
 assert.ok(f.details.children.filter(n=>n.tag==='dd').every(n=>n.textContent===''));
 await f.refresh.click();assert.equal(f.calls.length,1);
 unmountOwnerDashboard(f.root);assert.equal(f.root.children.length,0);
});
test('unmount clears enrollment proof and ignores an outstanding membership response',async()=>{
 const f=fixture([ok({member:null,nonces})]);await f.refresh.click();f.code.value=proof;
 unmountOwnerDashboard(f.root);assert.equal(f.code.value,'');assert.equal(f.root.children.length,0);
 let finish;const delayed={ok:true,status:200,json:()=>new Promise(resolve=>{finish=resolve;})};
 const g=fixture([delayed]);const pending=g.refresh.click();
 while(!finish)await Promise.resolve();
 unmountOwnerDashboard(g.root);finish({member,nonces});await pending;
 assert.equal(g.root.children.length,0);assert.equal(g.details.hidden,true);
 assert.ok(g.details.children.filter(n=>n.tag==='dd').every(n=>n.textContent===''));
});


test('closing owner dashboard disables old transport while a brand-only remount preserves the active client',async()=>{
 const f=fixture([ok({member,nonces}),ok({member,nonces})]);
 await f.refresh.click();
 const replacement=mountOwnerDashboard(f.root,{client:f.client,card:{}});
 assert.notEqual(replacement,f.section);
 await replacement.children[3].click();assert.equal(f.calls.length,2);
 unmountOwnerDashboard(f.root);
 await assert.rejects(f.client.view(),/owner_session_closed/);
 await assert.rejects(f.client.renew(member),/owner_session_closed/);
 assert.equal(f.calls.length,2);
});


test('a shared-client refresh cannot redirect an already displayed renewal',async()=>{
 for(const replacement of [{...member,number:'AT-000124'},{...member,revision:2},{...member,country:'SO'},{...member,status:'expired'},{...member,verification_token:'b'.repeat(64)}]){
  const f=fixture([ok({member,nonces}),ok({member:replacement,nonces})]);
  await f.refresh.click();await f.client.view();await f.renew.click();
  assert.equal(f.calls.length,2);assert.ok(f.calls.every(c=>c.options.method==='GET'));
  assert.equal(f.details.hidden,true);assert.equal(f.renew.hidden,true);assert.match(f.message.textContent,/أعد الاستعلام/);
 }
});

test('pagehide clears cached membership data and local card, and only an explicit reload can reopen the dashboard',async()=>{
 const f=fixture([ok({member,nonces})],testCard);
 await f.refresh.click();const [png,,link]=f.panel.children;await png.click();
 const url=link.attrs.href;
 f.page.dispatchEvent(new Event('pagehide'));
 assert.ok(f.details.children.filter(n=>n.tag==='dd').every(n=>n.textContent===''));
 assert.equal(link.attrs.href,undefined);await assert.rejects(fetch(url));
 assert.equal(f.root.children.length,2);assert.match(f.root.children[0].textContent,/أعد تحميل الصفحة/);
 await assert.rejects(f.client.view(),/owner_session_closed/);
 await f.refresh.click();assert.equal(f.calls.length,1);assert.equal(f.reloads(),0);
 await f.root.children[1].click();assert.equal(f.reloads(),1);
});
test('pagehide clears unsubmitted email proof and ignores an outstanding read; detached mounts do not overwrite replacements',async()=>{
 const f=fixture([ok({member:null,nonces})]);await f.refresh.click();f.code.value=proof;
 f.page.dispatchEvent(new Event('pagehide'));assert.equal(f.code.value,'');assert.equal(f.calls.length,1);
 let finish;const g=fixture([{ok:true,status:200,json:()=>new Promise(resolve=>{finish=resolve;})}]);
 const pending=g.refresh.click();while(!finish)await Promise.resolve();
 g.page.dispatchEvent(new Event('pagehide'));const restored=g.root.children[0];
 finish({member,nonces});await pending;
 assert.equal(g.root.children[0],restored);assert.ok(g.details.children.filter(n=>n.tag==='dd').every(n=>n.textContent===''));
 const h=fixture([]);unmountOwnerDashboard(h.root);h.page.dispatchEvent(new Event('pagehide'));
 assert.equal(h.root.children.length,0);
});

test('invalid replacement owner context closes the previous session and revokes its card',async()=>{
 for(const invalid of [null,{view(){}}]){
  const f=fixture([ok({member,nonces})],testCard);
  await f.refresh.click();const [png,,link]=f.panel.children;await png.click();
  const url=link.attrs.href;assert.match(url,/^blob:/);
  assert.throws(()=>mountOwnerDashboard(f.root,{client:invalid}),/invalid_owner_dashboard/);
  assert.equal(f.root.children.length,0);assert.equal(link.attrs.href,undefined);
  await assert.rejects(fetch(url));await assert.rejects(f.client.view(),/owner_session_closed/);
  assert.ok(f.details.children.filter(n=>n.tag==='dd').every(n=>n.textContent===''));
  await f.refresh.click();assert.equal(f.calls.length,1);
 }
});
test('invalid replacement owner context cannot expose an outstanding member response',async()=>{
 let finish;
 const f=fixture([{ok:true,status:200,json:()=>new Promise(resolve=>{finish=resolve;})}]);
 const pending=f.refresh.click();while(!finish)await Promise.resolve();
 assert.throws(()=>mountOwnerDashboard(f.root,{}),/invalid_owner_dashboard/);
 finish({member,nonces});await pending;
 assert.equal(f.root.children.length,0);
 assert.ok(f.details.children.filter(n=>n.tag==='dd').every(n=>n.textContent===''));
 await assert.rejects(f.client.view(),/owner_session_closed/);
 assert.equal(f.calls.length,1);
});

test('null owner context fails closed and revokes the existing card',async()=>{
 const f=fixture([ok({member,nonces})],testCard);
 await f.refresh.click();const [png,,link]=f.panel.children;await png.click();
 const url=link.attrs.href;assert.match(url,/^blob:/);
 assert.throws(()=>mountOwnerDashboard(f.root,null as any),/invalid_owner_dashboard/);
 assert.equal(f.root.children.length,0);assert.equal(link.attrs.href,undefined);
 await assert.rejects(fetch(url));await assert.rejects(f.client.view(),/owner_session_closed/);
 assert.ok(f.details.children.filter(n=>n.tag==='dd').every(n=>n.textContent===''));
});

test('owner dashboard requires a disposable authentication context',async()=>{
 const f=fixture([ok({member,nonces})],testCard);
 await f.refresh.click();const [png,,link]=f.panel.children;await png.click();
 const url=link.attrs.href;
 const {dispose,...incomplete}=f.client;
 assert.throws(()=>mountOwnerDashboard(f.root,{client:incomplete}),/invalid_owner_dashboard/);
 assert.equal(f.root.children.length,0);assert.equal(link.attrs.href,undefined);
 await assert.rejects(fetch(url));await assert.rejects(f.client.view(),/owner_session_closed/);
});
test('owner view and card are cleared even when transport disposal throws',async()=>{
 const f=fixture([ok({member,nonces})],testCard,true);
 await f.refresh.click();const [png,,link]=f.panel.children;await png.click();
 const url=link.attrs.href;
 assert.throws(()=>unmountOwnerDashboard(f.root),/dispose_failed/);
 assert.equal(f.root.children.length,0);assert.equal(link.attrs.href,undefined);
 assert.ok(f.details.children.filter(n=>n.tag==='dd').every(n=>n.textContent===''));
 await assert.rejects(fetch(url));await assert.rejects(f.client.view(),/owner_session_closed/);
 await f.refresh.click();assert.equal(f.calls.length,1);
});

test('pagehide offers explicit recovery even if transport disposal throws',async()=>{
 const f=fixture([ok({member,nonces})],testCard,true);
 await f.refresh.click();const [png,,link]=f.panel.children;await png.click();
 const url=link.attrs.href;
 f.page.dispatchEvent(new Event('pagehide'));
 assert.ok(f.details.children.filter(n=>n.tag==='dd').every(n=>n.textContent===''));
 assert.equal(link.attrs.href,undefined);await assert.rejects(fetch(url));
 assert.equal(f.root.children.length,2);assert.match(f.root.children[0].textContent,/أعد تحميل الصفحة/);
 await assert.rejects(f.client.view(),/owner_session_closed/);
 assert.equal(f.calls.length,1);assert.equal(f.reloads(),0);
 await f.root.children[1].click();assert.equal(f.reloads(),1);
});
test('pagehide does not overwrite a replacement context mounted by host cleanup',()=>{
 const f=fixture([]),active=fixture([]),next=fixture([]);
 const client={...active.client,dispose(){
  active.client.dispose();
  mountOwnerDashboard(f.root,{client:next.client});
 }};
 const old=mountOwnerDashboard(f.root,{client});
 f.page.dispatchEvent(new Event('pagehide'));
 assert.notEqual(f.root.children[0],old);
 assert.equal(f.root.children.length,1);
 assert.equal(f.root.children[0],mountOwnerDashboard(f.root,{client:next.client}));
 assert.equal(next.calls.length,0);assert.equal(f.reloads(),0);
 unmountOwnerDashboard(f.root);
});
