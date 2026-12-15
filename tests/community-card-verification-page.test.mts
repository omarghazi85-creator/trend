import test from 'node:test';
import assert from 'node:assert/strict';
import {cardVerificationUrl,mountCardVerification,unmountCardVerification} from '../community/card-verification-page.mjs';

const token='b'.repeat(64);
const origin='https://arabiatrend.com';
const path='/community/verify/';
const endpoint='/wp-json/atn-community/v1/verify';
function fixture(hash='#token='+token, extra={}) {
  const events=[];
  const listeners=new Map();
  const page={
    addEventListener(name,listener){listeners.set(name,listener)},
    removeEventListener(name,listener){if(listeners.get(name)===listener)listeners.delete(name)},
    leave(persisted=false){listeners.get('pagehide')?.({persisted})},
    hasListener(){return listeners.has('pagehide')},
    changeHash(event?){listeners.get('hashchange')?.(event)},
    hasHashListener(){return listeners.has('hashchange')}
  };
  const doc={defaultView:page,createElement(tag){
    return {tag,textContent:'',children:[],attrs:{},hidden:false,
      setAttribute(k,v){this.attrs[k]=v},append(...nodes){this.children.push(...nodes)}};
  }};
  const root={ownerDocument:doc,children:[],replaceChildren(...nodes){events.push('render');this.children=nodes}};
  const location={origin,pathname:path,search:'',hash,...extra};
  const history={replaceState(...args){events.push('clear');assert.equal(args[2],location.pathname+location.search);location.hash='';}};
  return {root,location,history,endpoint,events,page};
}
const response=(data)=>({ok:true,status:200,json:async()=>data});
const member={level:'reader',status:'active',expires_on:'2027-12-05'};
test('card QR destination uses only the approved HTTPS origin and fragment',()=>{
  const url=new URL(cardVerificationUrl(token));
  assert.equal(url.origin,origin);assert.equal(url.pathname,path);
  assert.equal(url.search,'');assert.equal(url.hash,'#token='+token);
  for(const bad of ['','A'.repeat(64),token+'?x=1',token+'\n',null]) assert.throws(()=>cardVerificationUrl(bad),TypeError);
});
test('page clears fragment first and renders accessible Arabic status without the token',async()=>{
  const f=fixture();
  await mountCardVerification(f.root,{...f,send:async()=>{f.events.push('send');return response({...member,email:'private',token})}});
  assert.deepEqual(f.events,['clear','render','send']);
  const [section]=f.root.children;
  const [,message,list,notice]=section.children;
  assert.equal(section.attrs.dir,'rtl');assert.equal(message.attrs.role,'status');
  assert.equal(list.hidden,false);
  assert.deepEqual(list.children.filter(n=>n.tag==='dd').map(n=>n.textContent),['قارئ','سارية','2027-12-05']);
  assert.match(notice.textContent,/لا تمثل اعتمادًا صحفيًا/);
  assert.equal(JSON.stringify(section).includes(token),false);
  assert.equal(JSON.stringify(section).includes('private'),false);
});
test('invalid fragment, wrong page, and query parameters cause no verification request',async()=>{
  let sent=0;
  for(const f of [fixture('#bad'),fixture('#token='+token,{pathname:'/other/'}),fixture('#token='+token,{search:'?x=1'})]){
    await mountCardVerification(f.root,{...f,send:async()=>{sent++;return response(member)}});
    assert.equal(f.root.children[0].children[2].hidden,true);
  }
  assert.equal(sent,0);
});
test('double mounting does not consume additional verification quota',async()=>{
  const f=fixture();let sent=0;
  const options={...f,send:async()=>{sent++;return response(member)}};
  const first=mountCardVerification(f.root,options);
  const second=mountCardVerification(f.root,options);
  assert.equal(first,second);await first;assert.equal(sent,1);
});
test('failed verification keeps personal data absent and hides result fields',async()=>{
  const f=fixture();
  await mountCardVerification(f.root,{...f,send:async()=>({ok:false,status:429})});
  const [,message,list]=f.root.children[0].children;
  assert.match(message.textContent,/الحد المسموح/);assert.equal(list.hidden,true);
  assert.equal(JSON.stringify(f.root.children).includes(token),false);
});

test('unmount clears completed results and permits a new explicit verification',async()=>{
 const f=fixture(); let sent=0;
 const opts={...f,send:async()=>{sent++;return response(member)}};
 const first=mountCardVerification(f.root,opts);
 assert.equal(mountCardVerification(f.root,opts),first); await first;
 const old=f.root.children[0]; assert.equal(old.children[2].hidden,false);
 unmountCardVerification(f.root); unmountCardVerification(f.root);
 assert.equal(f.root.children.length,0); assert.equal(old.children[2].hidden,true);
 assert.deepEqual(old.children[2].children.filter(n=>n.tag==='dd').map(n=>n.textContent),['','','']);
 assert.equal(sent,1);
 f.location.hash='#token='+'c'.repeat(64);
 await mountCardVerification(f.root,{...opts});
 assert.equal(sent,2); assert.equal(f.root.children[0].children[2].hidden,false);
});
test('a late response from an unmounted verification cannot overwrite the new result',async()=>{
 const f=fixture(); let finish; let sent=0;
 const oldRun=mountCardVerification(f.root,{...f,send:()=>{sent++;return new Promise(resolve=>{finish=resolve})}});
 const old=f.root.children[0]; unmountCardVerification(f.root);
 f.location.hash='#token='+'c'.repeat(64);
 await mountCardVerification(f.root,{...f,send:async()=>{sent++;return response({...member,level:'honorary',status:'suspended'})}});
 finish(response(member)); await oldRun;
 assert.equal(sent,2); assert.equal(old.children[2].hidden,true);
 assert.deepEqual(old.children[2].children.filter(n=>n.tag==='dd').map(n=>n.textContent),['','','']);
 assert.deepEqual(f.root.children[0].children[2].children.filter(n=>n.tag==='dd').map(n=>n.textContent),['شرفي','معلقة','2027-12-05']);
});

test('pagehide clears cached verification fields, removes listener and requires a fresh scan',async()=>{
 const f=fixture(); let sent=0;
 await mountCardVerification(f.root,{...f,send:async()=>{sent++;return response(member)}});
 const old=f.root.children[0];
 assert.equal(f.page.hasListener(),true);
 f.page.leave();
 assert.equal(f.page.hasListener(),false);
 assert.equal(old.children[2].hidden,true);
 assert.deepEqual(old.children[2].children.filter(n=>n.tag==='dd').map(n=>n.textContent),['','','']);
 assert.match(f.root.children[0].textContent,/امسح رمز البطاقة مجددًا/);
 f.page.leave();
 assert.equal(sent,1);
 assert.equal(JSON.stringify(f.root.children).includes(token),false);
 f.location.hash='#token='+'c'.repeat(64);
 await mountCardVerification(f.root,{...f,send:async()=>{sent++;return response({...member,status:'expired'})}});
 assert.equal(sent,2);
 assert.equal(f.page.hasListener(),true);
 assert.equal(f.root.children[0].children[2].children.filter(n=>n.tag==='dd')[1].textContent,'منتهية');
 unmountCardVerification(f.root);
 assert.equal(f.page.hasListener(),false);
});
test('pagehide during verification prevents a late response restoring the abandoned result',async()=>{
 const f=fixture(); let finish; let sent=0;
 const pending=mountCardVerification(f.root,{...f,send:()=>{sent++;return new Promise(resolve=>{finish=resolve})}});
 const old=f.root.children[0]; f.page.leave();
 const notice=f.root.children[0];
 finish(response(member)); await pending;
 assert.equal(sent,1);
 assert.equal(f.root.children[0],notice);
 assert.equal(old.children[2].hidden,true);
 assert.deepEqual(old.children[2].children.filter(n=>n.tag==='dd').map(n=>n.textContent),['','','']);
 assert.equal(f.page.hasListener(),false);
});


test('a second scan in the same document replaces the first verification and rejects its late response',async()=>{
 const f=fixture(); let finish; const sent=[];
 const opts={...f,send:(_url,options)=>{
  const value=JSON.parse(options.body).token; sent.push(value);
  return value===token?new Promise(resolve=>{finish=resolve}):Promise.resolve(response({...member,status:'suspended'}));
 }};
 const first=mountCardVerification(f.root,opts);
 const old=f.root.children[0];
 f.location.hash='#token='+'c'.repeat(64);f.page.changeHash();
 await mountCardVerification(f.root,opts);
 assert.deepEqual(sent,[token,'c'.repeat(64)]);
 assert.equal(old.children[2].hidden,true);
 finish(response(member));await first;
 assert.equal(f.root.children[0].children[2].children.filter(n=>n.tag==='dd')[1].textContent,'معلقة');
 f.location.hash='#invalid';f.page.changeHash();await mountCardVerification(f.root,opts);
 assert.equal(f.root.children[0].children[2].hidden,true);assert.equal(sent.length,2);
 f.page.leave();assert.equal(f.page.hasHashListener(),false);
});

test('cached verification clears pending results but allows a fresh scan without resending on restore',async()=>{
 const f=fixture(); let finish; const sent=[];
 const opts={...f,send:(_url,options)=>{
   const value=JSON.parse(options.body).token; sent.push(value);
   return value===token?new Promise(resolve=>{finish=resolve}):Promise.resolve(response({...member,status:'expired'}));
 }};
 const pending=mountCardVerification(f.root,opts);
 const old=f.root.children[0];
 f.page.leave(true);
 const notice=f.root.children[0];
 assert.match(notice.textContent,/امسح رمز البطاقة مجددًا/);
 assert.equal(f.page.hasHashListener(),true);
 assert.equal(old.children[2].hidden,true);
 finish(response(member));await pending;
 await mountCardVerification(f.root,opts);
 assert.equal(f.root.children[0],notice);
 assert.deepEqual(sent,[token]);
 f.location.hash='#token='+'c'.repeat(64);f.page.changeHash();
 await mountCardVerification(f.root,opts);
 assert.deepEqual(sent,[token,'c'.repeat(64)]);
 assert.equal(f.root.children[0].children[2].children.filter(n=>n.tag==='dd')[1].textContent,'منتهية');
 unmountCardVerification(f.root);
 assert.equal(f.page.hasHashListener(),false);
});

test('cached completed verification clears fields and supports explicit teardown',async()=>{
 const f=fixture();let sent=0;
 await mountCardVerification(f.root,{...f,send:async()=>{sent++;return response(member)}});
 const old=f.root.children[0];
 f.page.leave(true);
 assert.deepEqual(old.children[2].children.filter(n=>n.tag==='dd').map(n=>n.textContent),['','','']);
 assert.equal(old.children[2].hidden,true);
 unmountCardVerification(f.root);
 assert.equal(f.page.hasHashListener(),false);
 assert.equal(f.page.hasListener(),false);
 f.page.changeHash();assert.equal(sent,1);
});

test('abandoned scans cancel client response work without automatic requests or cancelling a completed scan',async()=>{
 for(const exit of ['new scan','cache','unmount']){
  const f=fixture(),signals=[];
  const opts={...f,send:(_url,options)=>{
   const signal=options.signal;
   assert.ok(signal instanceof AbortSignal);
   signals.push(signal);
   if(signals.length>1)return Promise.resolve(response({...member,status:'expired'}));
   return new Promise((_resolve,reject)=>signal.addEventListener('abort',()=>reject(new Error('aborted')),{once:true}));
  }};
  const pending=mountCardVerification(f.root,opts);
  assert.equal(signals[0].aborted,false);
  if(exit==='new scan'){
   f.location.hash='#token='+'c'.repeat(64);f.page.changeHash();
   await mountCardVerification(f.root,opts);
  }else if(exit==='cache')f.page.leave(true);
  else unmountCardVerification(f.root);
  assert.equal(signals[0].aborted,true);
  await pending;
  assert.equal(signals.length,exit==='new scan'?2:1);
  if(exit==='new scan'){
   assert.equal(f.root.children[0].children[2].children.filter(n=>n.tag==='dd')[1].textContent,'منتهية');
   unmountCardVerification(f.root);
   assert.equal(signals[1].aborted,false);
  }else if(exit==='cache'){
   await mountCardVerification(f.root,opts);
   assert.equal(signals.length,1);
   assert.match(f.root.children[0].textContent,/امسح رمز البطاقة مجددًا/);
   unmountCardVerification(f.root);
  }
 }
});

test('queued hashchange events cannot abort the newest scan after its fragment is consumed',async()=>{
 const f=fixture(''), sent=[], signals=[];
 const second='c'.repeat(64), third='d'.repeat(64);
 Object.defineProperty(f.location,'href',{get(){return origin+path+f.location.hash}});
 f.history.replaceState=()=>{f.location.hash=''};
 let finish;
 const opts={...f,send:(_url,options)=>{
   sent.push(JSON.parse(options.body).token);signals.push(options.signal);
   return new Promise(resolve=>{finish=resolve});
 }};
 await mountCardVerification(f.root,opts);
 f.location.hash='#token='+third;
 // The earlier event arrives when the browser already points at the third scan.
 f.page.changeHash({newURL:origin+path+'#token='+second});
 assert.deepEqual(sent,[]);
 f.page.changeHash({newURL:origin+path+'#token='+third});
 assert.deepEqual(sent,[third]);
 assert.equal(f.location.hash,'');
 // The duplicate queued event must not clear or cancel the pending latest result.
 f.page.changeHash({newURL:origin+path+'#token='+third});
 assert.equal(signals[0].aborted,false);
 finish(response({...member,status:'suspended'}));
 await mountCardVerification(f.root,opts);
 assert.deepEqual(sent,[third]);
 assert.equal(f.root.children[0].children[2].children.filter(n=>n.tag==='dd')[1].textContent,'معلقة');
 unmountCardVerification(f.root);
});

test('a queued scan abandoned on pagehide never sends a request on cache restore',async()=>{
 for(const blocked of [false,true]){
  const f=fixture(''), sent=[];
  const nextToken='e'.repeat(64), fresh='f'.repeat(64);
  Object.defineProperty(f.location,'href',{get(){return origin+path+f.location.hash}});
  f.history.replaceState=()=>{if(blocked&&f.location.hash==='#token='+nextToken)throw Error('history blocked');f.location.hash=''};
  const opts={...f,send:async(_url,options)=>{sent.push(JSON.parse(options.body).token);return response(member)}};
  await mountCardVerification(f.root,opts);
  f.location.hash='#token='+nextToken;
  f.page.leave(true);
  const notice=f.root.children[0];
  f.page.changeHash({newURL:origin+path+'#token='+nextToken});
  await mountCardVerification(f.root,opts);
  assert.deepEqual(sent,[]);
  assert.equal(f.root.children[0],notice);
  f.location.hash='#token='+(blocked?fresh:nextToken);
  f.page.changeHash({newURL:f.location.href});
  await mountCardVerification(f.root,opts);
  assert.deepEqual(sent,[blocked?fresh:nextToken]);
  unmountCardVerification(f.root);
 }
});

test('a silently ignored history replacement prevents verification and leaves no result visible',async()=>{
 const f=fixture(); let sent=0;
 f.history.replaceState=()=>{};
 await mountCardVerification(f.root,{...f,send:async()=>{sent++;return response(member)}});
 assert.equal(sent,0);
 assert.equal(f.root.children[0].children[2].hidden,true);
 assert.equal(JSON.stringify(f.root.children).includes(token),false);
 unmountCardVerification(f.root);
});

test('a pending verification never renders under a new destination before hashchange is dispatched',async()=>{
 for(const change of ['scan','malformed','query','path']){
  const f=fixture(), sent=[];
  let finish;
  const nextToken='c'.repeat(64);
  const opts={...f,send:(_url,options)=>{
   const value=JSON.parse(options.body).token;sent.push(value);
   return value===token?new Promise(resolve=>{finish=resolve}):Promise.resolve(response({...member,status:'suspended'}));
  }};
  const pending=mountCardVerification(f.root,opts);
  const old=f.root.children[0];
  if(change==='scan')f.location.hash='#token='+nextToken;
  else if(change==='malformed')f.location.hash='#bad';
  else if(change==='query')f.location.search='?other=1';
  else f.location.pathname='/other/';
  finish(response(member));await pending;
  assert.equal(old.children[2].hidden,true,change);
  assert.deepEqual(old.children[2].children.filter(n=>n.tag==='dd').map(n=>n.textContent),['','',''],change);
  assert.deepEqual(sent,[token]);
  if(change==='scan'){
   f.page.changeHash();await mountCardVerification(f.root,opts);
   assert.deepEqual(sent,[token,nextToken]);
   assert.equal(f.root.children[0].children[2].children.filter(n=>n.tag==='dd')[1].textContent,'معلقة');
  }
  unmountCardVerification(f.root);
 }
});
