import test from 'node:test';
import assert from 'node:assert/strict';
import {mountAdminDashboard,unmountAdminDashboard} from '../community/admin-dashboard.mjs';
import {createAdminClient} from '../community/admin-client.mjs';
const m={number:'AT-000001',country:'SA',level:'reader',status:'active',joined_on:'2026-12-06',expires_on:'2027-12-06',suspended:false,revision:1,email:'hidden@example.invalid',verification_token:'hidden-token'};
const listing={items:[m],next:null,decision_nonce:'private-nonce'};
const found={member:m,decision_nonce:'private-nonce'};
function fixture(responses:any[],failDispose=false){
 const page=new EventTarget();let reloads=0;
 Object.defineProperty(page,'location',{value:{reload(){reloads++;}}});
 const doc={defaultView:page,createElement(tag:string){return {tag,textContent:'',children:[] as any[],attrs:{} as any,handlers:{} as any,hidden:false,disabled:false,value:'',
 setAttribute(k:string,v:string){this.attrs[k]=v;},append(...nodes:any[]){this.children.push(...nodes);},replaceChildren(...nodes:any[]){this.children=nodes;},addEventListener(k:string,fn:any){this.handlers[k]=fn;},click(){return this.handlers.click?.();}};}};
 const root={ownerDocument:doc,children:[] as any[],replaceChildren(...nodes:any[]){this.children=nodes;}};
 const calls:any[]=[];
 const transport=createAdminClient({siteOrigin:'https://arabiatrend.com',restNonce:'rest',send:async(url:any,opts:any)=>{calls.push({url,opts});const r=await responses.shift();if(!r)throw Error('unexpected');return {ok:!r.status,status:r.status??200,json:async()=>r.data??r};}});
 const client=failDispose?{...transport,dispose(){transport.dispose();throw new Error('dispose_failed');}}:transport;
 const section=mountAdminDashboard(root,{client});
 const [,message,first,next,list,label,find,details,decision,history,more,audit]=section.children;
 const [actionLabel,levelLabel,prepare,confirmation,apply]=decision.children;
 return {root,client,section,calls,message,first,next,list,query:label.children[0],find,details,decision,action:actionLabel.children[0],level:levelLabel.children[0],prepare,confirmation,apply,history,more,audit,page,reloads:()=>reloads};
}
test('admin view mounts without requests, lists and selects explicitly and never renders secrets',async()=>{
 const f=fixture([listing,found]);
 assert.equal(f.calls.length,0);assert.equal(f.details.hidden,true);
 await f.first.click();assert.equal(f.calls.length,1);assert.equal(f.next.disabled,true);
 await f.list.children[0].children[0].click();assert.equal(f.calls.length,2);assert.equal(f.details.hidden,false);
 assert.ok(f.details.children.some((n:any)=>n.textContent==='AT-000001'));
 assert.ok(!JSON.stringify(f.section).includes('hidden@example.invalid'));
 assert.ok(!JSON.stringify(f.section).includes('private-nonce'));
});
test('exact lookup and two-step confirmation use one revision-safe decision and no retry',async()=>{
 const f=fixture([found,{number:m.number,level:'participant',suspended:false,revision:2,changed:true}]);
 f.query.value=m.number;await f.find.click();assert.equal(f.calls.length,1);
 f.action.value='level';f.level.value='participant';await f.apply.click();assert.equal(f.calls.length,1);
 await f.prepare.click();assert.equal(f.apply.hidden,false);
 await f.apply.click();assert.equal(f.calls.length,2);assert.equal(f.details.hidden,true);
 assert.deepEqual(JSON.parse(f.calls[1].opts.body),{nonce:'private-nonce',number:m.number,revision:1,action:'level',level:'participant'});
 await f.apply.click();assert.equal(f.calls.length,2);
});
test('changed choice invalidates confirmation and stale revision clears view without retry',async()=>{
 const f=fixture([listing,found,{status:409}]);await f.first.click();f.query.value=m.number;await f.find.click();
 f.action.value='suspend';await f.prepare.click();f.action.value='reactivate';f.action.handlers.change();await f.apply.click();
 assert.equal(f.calls.length,2);assert.equal(f.apply.hidden,true);
 f.action.value='suspend';await f.prepare.click();await f.apply.click();assert.equal(f.calls.length,3);assert.equal(f.details.hidden,true);assert.match(f.message.textContent,/أعد الاستعلام/);
 await f.apply.click();assert.equal(f.calls.length,3);
});
test('history is bounded and explicit; leaving clears private view and disposes session',async()=>{
 const row={actor_user_id:2,revision:2,old_level:'reader',new_level:'participant',old_suspended:false,new_suspended:false,changed_at_utc:'2026-12-06 15:00:00'};
 const f=fixture([listing,found,{items:[row],next:null}]);
 await f.first.click();f.query.value=m.number;await f.find.click();await f.history.click();
 assert.match(f.audit.children[0].textContent,/مراجعة 2/);assert.equal(f.more.hidden,true);
 unmountAdminDashboard(f.root);assert.equal(f.root.children.length,0);assert.equal(f.audit.children.length,0);assert.equal(f.query.value,'');
 await f.first.click();assert.equal(f.calls.length,3);await assert.rejects(f.client.list(),/admin_session_closed/);
});


test('editing lookup invalidates the selected membership and any prepared decision',async()=>{
 const f=fixture([found,found]);f.query.value=m.number;await f.find.click();
 f.action.value='suspend';await f.prepare.click();assert.equal(f.apply.hidden,false);
 f.query.value='AT-000002';f.query.handlers.input();
 assert.equal(f.details.hidden,true);assert.equal(f.apply.hidden,true);
 await f.apply.click();await f.prepare.click();assert.equal(f.calls.length,1);
 f.query.value=m.number;f.query.handlers.input();await f.find.click();
 assert.equal(f.details.hidden,false);assert.equal(f.apply.hidden,true);assert.equal(f.calls.length,2);
});
test('invalid lookup and silent input changes cannot execute the old decision',async()=>{
 const f=fixture([found]);f.query.value=m.number;await f.find.click();
 f.action.value='suspend';await f.prepare.click();
 f.query.value='AT-000002';await f.apply.click();assert.equal(f.calls.length,1);
 f.query.value='invalid';await f.find.click();
 assert.equal(f.details.hidden,true);assert.equal(f.apply.hidden,true);
 await f.apply.click();assert.equal(f.calls.length,1);
});
test('mount with no administrator client fails explicitly',()=>{
 const f=fixture([]);unmountAdminDashboard(f.root);
 assert.throws(()=>mountAdminDashboard(f.root,{}),/invalid_admin_dashboard/);
});

test('in-flight history does not reveal a previous membership after a lookup edit',async()=>{
 let release!:(value:any)=>void;
 const waiting=new Promise(resolve=>{release=resolve;});
 const row={actor_user_id:2,revision:2,old_level:'reader',new_level:'participant',old_suspended:false,new_suspended:false,changed_at_utc:'2026-12-06 15:00:00'};
 const f=fixture([found,waiting,found]);
 f.query.value=m.number;await f.find.click();
 const request=f.history.click();
 assert.equal(f.calls.length,2);
 f.query.value='AT-000002';f.query.handlers.input();
 // A non-null cursor is valid only for a complete page of 20 ascending revisions.
 release({items:Array.from({length:20},(_,i)=>({...row,revision:i+2})),next:21});await request;
 assert.equal(f.audit.children.length,0);
 assert.equal(f.details.hidden,true);
 assert.equal(f.more.hidden,true);
 f.query.value=m.number;await f.find.click();
 assert.equal(f.calls.length,3);
 assert.equal(f.details.hidden,false);
 assert.equal(f.audit.children.length,0);
 assert.equal(f.more.hidden,true);
});
test('silent lookup changes also discard in-flight history and clear the selected member',async()=>{
 let release!:(value:any)=>void;
 const waiting=new Promise(resolve=>{release=resolve;});
 const f=fixture([found,waiting]);
 f.query.value=m.number;await f.find.click();
 const request=f.history.click();
 f.query.value='AT-000002';
 release({items:[],next:null});await request;
 assert.equal(f.details.hidden,true);
 assert.equal(f.audit.children.length,0);
 assert.equal(f.more.hidden,true);
 assert.match(f.message.textContent,/أعد الاستعلام/);
});

 test('a separate lookup on the same client cannot redirect an already prepared dashboard decision',async()=>{
 for(const replacement of [{...m,number:'AT-000002'},{...m,revision:2}]){
  const f=fixture([found,{member:replacement,decision_nonce:'private-nonce'}]);f.query.value=m.number;await f.find.click();
  f.action.value='suspend';await f.prepare.click();assert.equal(f.apply.hidden,false);
  await f.client.find(replacement.number);await f.apply.click();
  assert.equal(f.calls.length,2);assert.ok(f.calls.every(x=>x.opts.method==='GET'));
  assert.equal(f.details.hidden,true);assert.equal(f.apply.hidden,true);assert.match(f.message.textContent,/أعد الاستعلام/);
 }
});

test('pagehide clears admin records, audit and prepared decisions without a network request',async()=>{
 const row={actor_user_id:2,revision:2,old_level:'reader',new_level:'participant',old_suspended:false,new_suspended:false,changed_at_utc:'2026-12-06 15:00:00'};
 const f=fixture([listing,{...found,member:{...m,level:'participant',revision:2}},{items:[row],next:null}]);
 await f.first.click();await f.list.children[0].children[0].click();await f.history.click();
 f.action.value='suspend';await f.prepare.click();assert.equal(f.apply.hidden,false);
 f.page.dispatchEvent(new Event('pagehide'));
 assert.equal(f.query.value,'');assert.equal(f.list.children.length,0);assert.equal(f.audit.children.length,0);
 assert.equal(f.apply.hidden,true);assert.equal(f.confirmation.textContent,'');
 assert.ok(f.details.children.filter((x:any)=>x.tag==='dd').every((x:any)=>x.textContent===''));
 assert.equal(f.root.children.length,2);assert.match(f.root.children[0].textContent,/أعد تحميل الصفحة/);
 await f.apply.click();await f.first.click();assert.equal(f.calls.length,3);
 await assert.rejects(f.client.list(),/admin_session_closed/);
 assert.equal(f.reloads(),0);await f.root.children[1].click();assert.equal(f.reloads(),1);
});
test('pagehide ignores late history responses and detached dashboards cannot replace the active view',async()=>{
 let release!:(value:any)=>void;
 const waiting=new Promise(resolve=>{release=resolve;});
 const f=fixture([found,waiting]);f.query.value=m.number;await f.find.click();
 const request=f.history.click();assert.equal(f.calls.length,2);
 f.page.dispatchEvent(new Event('pagehide'));const notice=f.root.children[0];
 release({items:[],next:null});await request;
 assert.equal(f.root.children[0],notice);assert.equal(f.audit.children.length,0);assert.equal(f.details.hidden,true);
 const g=fixture([]);unmountAdminDashboard(g.root);g.page.dispatchEvent(new Event('pagehide'));
 assert.equal(g.root.children.length,0);assert.equal(g.calls.length,0);
});

test('invalid replacement admin context clears records, audit and prepared decisions',async()=>{
 for(const invalid of [null,{}, {client:null},{client:{list(){}}}]){
  const row={actor_user_id:2,revision:2,old_level:'reader',new_level:'participant',old_suspended:false,new_suspended:false,changed_at_utc:'2026-12-06 15:00:00'};
  const f=fixture([listing,{...found,member:{...m,level:'participant',revision:2}},{items:[row],next:null}]);
  await f.first.click();await f.list.children[0].children[0].click();await f.history.click();
  f.action.value='suspend';await f.prepare.click();assert.equal(f.apply.hidden,false);
  assert.throws(()=>mountAdminDashboard(f.root,invalid as any),/invalid_admin_dashboard/);
  assert.equal(f.root.children.length,0);assert.equal(f.query.value,'');
  assert.equal(f.list.children.length,0);assert.equal(f.audit.children.length,0);
  assert.equal(f.apply.hidden,true);assert.equal(f.confirmation.textContent,'');
  assert.ok(f.details.children.filter((x:any)=>x.tag==='dd').every((x:any)=>x.textContent===''));
  await f.apply.click();await f.first.click();assert.equal(f.calls.length,3);
  await assert.rejects(f.client.list(),/admin_session_closed/);
 }
});
test('invalid replacement admin context discards late history response',async()=>{
 let release!:(value:any)=>void;
 const waiting=new Promise(resolve=>{release=resolve;});
 const f=fixture([found,waiting]);f.query.value=m.number;await f.find.click();
 const request=f.history.click();assert.equal(f.calls.length,2);
 assert.throws(()=>mountAdminDashboard(f.root,null as any),/invalid_admin_dashboard/);
 release({items:[],next:null});await request;
 assert.equal(f.root.children.length,0);assert.equal(f.audit.children.length,0);
 assert.equal(f.details.hidden,true);assert.equal(f.calls.length,2);
 await assert.rejects(f.client.list(),/admin_session_closed/);
});

test('administrator records and prepared decisions are cleared even when transport disposal throws',async()=>{
 const row={actor_user_id:2,revision:2,old_level:'reader',new_level:'participant',old_suspended:false,new_suspended:false,changed_at_utc:'2026-12-06 15:00:00'};
 const f=fixture([listing,{...found,member:{...m,level:'participant',revision:2}},{items:[row],next:null}],true);
 await f.first.click();await f.list.children[0].children[0].click();await f.history.click();
 f.action.value='suspend';await f.prepare.click();assert.equal(f.apply.hidden,false);
 assert.throws(()=>unmountAdminDashboard(f.root),/dispose_failed/);
 assert.equal(f.root.children.length,0);assert.equal(f.query.value,'');
 assert.equal(f.list.children.length,0);assert.equal(f.audit.children.length,0);
 assert.equal(f.apply.hidden,true);assert.equal(f.confirmation.textContent,'');
 assert.ok(f.details.children.filter((x:any)=>x.tag==='dd').every((x:any)=>x.textContent===''));
 await f.apply.click();await f.first.click();assert.equal(f.calls.length,3);
 await assert.rejects(f.client.list(),/admin_session_closed/);
});

test('pagehide offers explicit admin recovery even if transport disposal throws',async()=>{
 const f=fixture([listing,found],true);
 await f.first.click();await f.list.children[0].children[0].click();
 f.action.value='suspend';await f.prepare.click();assert.equal(f.apply.hidden,false);
 f.page.dispatchEvent(new Event('pagehide'));
 assert.equal(f.query.value,'');assert.equal(f.list.children.length,0);
 assert.equal(f.apply.hidden,true);assert.equal(f.confirmation.textContent,'');
 assert.ok(f.details.children.filter((x:any)=>x.tag==='dd').every((x:any)=>x.textContent===''));
 assert.equal(f.root.children.length,2);assert.match(f.root.children[0].textContent,/أعد تحميل الصفحة/);
 await assert.rejects(f.client.list(),/admin_session_closed/);
 await f.apply.click();await f.first.click();assert.equal(f.calls.length,2);
 assert.equal(f.reloads(),0);await f.root.children[1].click();assert.equal(f.reloads(),1);
});
test('admin pagehide does not overwrite a replacement context mounted during cleanup',()=>{
 const f=fixture([]),active=fixture([]),next=fixture([]);
 const client={...active.client,dispose(){
  active.client.dispose();
  mountAdminDashboard(f.root,{client:next.client});
 }};
 const old=mountAdminDashboard(f.root,{client});
 f.page.dispatchEvent(new Event('pagehide'));
 assert.notEqual(f.root.children[0],old);
 assert.equal(f.root.children.length,1);
 assert.equal(f.root.children[0],mountAdminDashboard(f.root,{client:next.client}));
 assert.equal(next.calls.length,0);assert.equal(f.reloads(),0);
 unmountAdminDashboard(f.root);
});


test('newer audit revision disables dashboard confirmation until a fresh exact lookup',async()=>{
 const current={...m,revision:2};
 const row={actor_user_id:2,revision:3,old_level:'reader',new_level:'participant',old_suspended:false,new_suspended:false,changed_at_utc:'2026-12-06 15:00:00'};
 const newer={...current,revision:3,level:'participant'};
 const f=fixture([{member:current,decision_nonce:'old'},{items:[row],next:null},{member:newer,decision_nonce:'fresh'},{number:m.number,level:'participant',suspended:true,revision:4,changed:true}]);
 f.query.value=m.number;await f.find.click();
 f.action.value='suspend';await f.prepare.click();assert.equal(f.apply.hidden,false);
 await f.history.click();
 assert.equal(f.prepare.disabled,true);assert.equal(f.apply.hidden,true);
 assert.match(f.message.textContent,/أعد الاستعلام/);assert.match(f.audit.children[0].textContent,/مراجعة 3/);
 await f.prepare.click();await f.apply.click();assert.equal(f.calls.length,2);
 await f.find.click();assert.equal(f.prepare.disabled,false);
 f.action.value='suspend';await f.prepare.click();await f.apply.click();
 assert.equal(f.calls.length,4);
 assert.deepEqual(JSON.parse(f.calls[3].opts.body),{nonce:'fresh',number:m.number,revision:3,action:'suspend'});
});
test('audit at the displayed revision does not unnecessarily revoke the dashboard decision',async()=>{
 const current={...m,level:'participant',revision:2};
 const row={actor_user_id:2,revision:2,old_level:'reader',new_level:'participant',old_suspended:false,new_suspended:false,changed_at_utc:'2026-12-06 15:00:00'};
 const f=fixture([{member:current,decision_nonce:'current'},{items:[row],next:null},{number:m.number,level:'participant',suspended:true,revision:3,changed:true}]);
 f.query.value=m.number;await f.find.click();await f.history.click();
 assert.equal(f.prepare.disabled,false);
 f.action.value='suspend';await f.prepare.click();await f.apply.click();
 assert.equal(f.calls.length,3);assert.equal(JSON.parse(f.calls[2].opts.body).nonce,'current');
});

test('editing away and back during an exact lookup requires a new lookup before an admin decision',async()=>{
 let release!:(value:any)=>void;
 const waiting=new Promise(resolve=>{release=resolve;});
 const f=fixture([waiting,{member:m,decision_nonce:'fresh'},{number:m.number,level:'reader',suspended:true,revision:2,changed:true}]);
 f.query.value=m.number;const request=f.find.click();
 f.query.value='AT-000002';f.query.handlers.input();
 f.query.value=m.number;f.query.handlers.input();
 release(found);await request;
 assert.equal(f.details.hidden,true);assert.equal(f.prepare.disabled,true);
 assert.match(f.message.textContent,/أعد الاستعلام/);
 f.action.value='suspend';await f.prepare.click();await f.apply.click();
 assert.equal(f.calls.length,1);
 await f.find.click();assert.equal(f.details.hidden,false);assert.equal(f.prepare.disabled,false);
 f.action.value='suspend';await f.prepare.click();await f.apply.click();
 assert.equal(f.calls.length,3);assert.equal(JSON.parse(f.calls[2].opts.body).nonce,'fresh');
});
test('whitespace-only edits do not invalidate an in-flight exact member lookup',async()=>{
 let release!:(value:any)=>void;
 const waiting=new Promise(resolve=>{release=resolve;});
 const f=fixture([waiting]);f.query.value=m.number;const request=f.find.click();
 f.query.value=' '+m.number+' ';f.query.handlers.input();
 release(found);await request;
 assert.equal(f.details.hidden,false);assert.equal(f.prepare.disabled,false);assert.equal(f.calls.length,1);
});

test('contradictory same-revision audit clears the dashboard and requires a fresh lookup',async()=>{
 const current={...m,level:'participant',revision:2};
 const row={actor_user_id:2,revision:2,old_level:'reader',new_level:'participant',old_suspended:false,new_suspended:false,changed_at_utc:'2026-12-06 15:00:00'};
 for(const mismatch of [{new_level:'contributor'},{new_suspended:true}]){
  const f=fixture([{member:current,decision_nonce:'old'},{items:[{...row,...mismatch}],next:null},
   {member:current,decision_nonce:'fresh'},{number:m.number,level:'participant',suspended:true,revision:3,changed:true}]);
  f.query.value=m.number;await f.find.click();
  f.action.value='suspend';await f.prepare.click();assert.equal(f.apply.hidden,false);
  await f.history.click();
  assert.equal(f.details.hidden,true);assert.equal(f.prepare.disabled,true);
  assert.equal(f.apply.hidden,true);assert.equal(f.audit.children.length,0);
  assert.match(f.message.textContent,/أعد الاستعلام/);
  await f.prepare.click();await f.apply.click();
  assert.equal(f.calls.length,2);assert.ok(f.calls.every(x=>x.opts.method==='GET'));
  await f.find.click();assert.equal(f.prepare.disabled,false);
  f.action.value='suspend';await f.prepare.click();await f.apply.click();
  assert.equal(f.calls.length,4);
  assert.deepEqual(JSON.parse(f.calls[3].opts.body),{nonce:'fresh',number:m.number,revision:2,action:'suspend'});
 }
});

test('silent target divergence at confirmation revokes consent until a new exact lookup',async()=>{
 const f=fixture([found,{member:m,decision_nonce:'fresh'},{number:m.number,level:'reader',suspended:true,revision:2,changed:true}]);
 f.query.value=m.number;await f.find.click();
 f.action.value='suspend';await f.prepare.click();
 f.query.value='AT-000002';await f.apply.click();
 assert.equal(f.details.hidden,true);assert.equal(f.apply.hidden,true);assert.equal(f.confirmation.textContent,'');
 f.query.value=m.number;await f.apply.click();await f.prepare.click();assert.equal(f.calls.length,1);
 await f.find.click();f.action.value='suspend';await f.prepare.click();await f.apply.click();
 assert.equal(f.calls.length,3);assert.equal(JSON.parse(f.calls[2].opts.body).nonce,'fresh');
});
test('silent choice divergence at confirmation requires a fresh review even after restoring the choice',async()=>{
 for(const [field,changed,original] of [['action','suspend','level'],['level','contributor','participant']] as const){
  const f=fixture([found,{number:m.number,level:'participant',suspended:false,revision:2,changed:true}]);
  f.query.value=m.number;await f.find.click();f.action.value='level';f.level.value='participant';await f.prepare.click();
  f[field].value=changed;await f.apply.click();
  assert.equal(f.apply.hidden,true);assert.equal(f.confirmation.textContent,'');assert.equal(f.details.hidden,false);
  f[field].value=original;await f.apply.click();assert.equal(f.calls.length,1);
  await f.prepare.click();await f.apply.click();assert.equal(f.calls.length,2);
  assert.equal(JSON.parse(f.calls[1].opts.body).level,'participant');
 }
});

test('silent target divergence before an audit request clears the selection without requesting the old member',async()=>{
 const current={...m,revision:30};
 const row={actor_user_id:2,revision:2,old_level:'reader',new_level:'participant',old_suspended:false,new_suspended:false,changed_at_utc:'2026-12-06 15:00:00'};
 const full={items:Array.from({length:20},(_,i)=>({...row,revision:i+2,
  old_level:i%2===0?'reader':'participant',new_level:i%2===0?'participant':'reader'})),next:21};
 for(const pagination of [false,true]){
  const f=fixture([{member:current,decision_nonce:'old'},...(pagination?[full]:[]),{member:current,decision_nonce:'fresh'},full]);
  f.query.value=m.number;await f.find.click();
  if(pagination){await f.history.click();assert.equal(f.more.hidden,false);assert.equal(f.audit.children.length,20);assert.equal(f.prepare.disabled,false);}
  f.action.value='suspend';await f.prepare.click();assert.equal(f.apply.hidden,false);
  f.query.value='AT-000002';const before=f.calls.length;
  await (pagination?f.more:f.history).click();
  assert.equal(f.calls.length,before);assert.equal(f.details.hidden,true);
  assert.equal(f.more.hidden,true);assert.equal(f.audit.children.length,0);
  assert.equal(f.apply.hidden,true);assert.equal(f.confirmation.textContent,'');
  f.query.value=m.number;await f.history.click();await f.apply.click();
  assert.equal(f.calls.length,before);
  await f.find.click();await f.history.click();
  assert.equal(f.calls.length,before+2);assert.equal(f.details.hidden,false);
  assert.equal(f.audit.children.length,20);
 }
});
test('whitespace-only silent edits preserve the explicit audit lookup',async()=>{
 const f=fixture([found,{items:[],next:null}]);
 f.query.value=m.number;await f.find.click();f.query.value=' '+m.number+' ';
 await f.history.click();assert.equal(f.calls.length,2);assert.equal(f.details.hidden,false);
});


test('silent target divergence at review revokes prior confirmation and requires a new lookup',async()=>{
 for(const changed of ['AT-000002','invalid']){
  const f=fixture([found,{member:m,decision_nonce:'fresh'},{number:m.number,level:'reader',suspended:true,revision:2,changed:true}]);
  f.query.value=m.number;await f.find.click();
  f.action.value='suspend';await f.prepare.click();assert.equal(f.apply.hidden,false);
  f.query.value=changed;await f.prepare.click();
  assert.equal(f.details.hidden,true);assert.equal(f.apply.hidden,true);
  assert.equal(f.confirmation.textContent,'');assert.equal(f.prepare.disabled,true);
  f.query.value=m.number;await f.apply.click();await f.prepare.click();
  assert.equal(f.calls.length,1);
  await f.find.click();f.action.value='suspend';await f.prepare.click();await f.apply.click();
  assert.equal(f.calls.length,3);assert.equal(JSON.parse(f.calls[2].opts.body).nonce,'fresh');
 }
});
test('whitespace-only silent edits preserve the explicit review and confirmation',async()=>{
 const f=fixture([found,{number:m.number,level:'reader',suspended:true,revision:2,changed:true}]);
 f.query.value=m.number;await f.find.click();f.action.value='suspend';await f.prepare.click();
 f.query.value=' '+m.number+' ';await f.prepare.click();assert.equal(f.apply.hidden,false);
 await f.apply.click();assert.equal(f.calls.length,2);assert.equal(JSON.parse(f.calls[1].opts.body).nonce,'private-nonce');
});
