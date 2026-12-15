// Development-only, explicit administrator requests. No automatic mounting,
// polling, persistent storage, automatic retries, or capability changes.
import {validCountry} from './countries.mjs';
import {validMembershipNumber as number} from './membership-number.mjs';
const origin='https://arabiatrend.com', ns='/atn-community/v1/admin/';
const levels=new Set(['reader','participant','contributor','distinguished','honorary']);
const statuses=new Set(['active','expiring','expired','suspended']);
const id=n=>BigInt(n.slice(3));
const integer=(n,min=1)=>Number.isSafeInteger(n)&&n>=min;
const nonce=n=>typeof n==='string'&&n.length>0&&n.length<=256&&!/[\x00-\x20\x7f]/.test(n);
const date=d=>typeof d==='string'&&/^[1-9]\d{3}-\d{2}-\d{2}$/.test(d)&&Number.isFinite(Date.parse(d+'T00:00:00Z'))&&new Date(d+'T00:00:00Z').toISOString().slice(0,10)===d;
const bad=()=>{throw new Error('invalid_admin_response');};
function member(m){
 if(!m||!number(m.number)||!validCountry(m.country)||!levels.has(m.level)||!statuses.has(m.status)||
    !date(m.joined_on)||!date(m.expires_on)||m.joined_on>=m.expires_on||
    typeof m.suspended!=='boolean'||m.suspended!==(m.status==='suspended')||!integer(m.revision))bad();
 // Match the storage and owner-client annual-term invariants before
 // displaying a membership or retaining a decision authorization.
 const [year,month,day]=m.joined_on.split('-').map(Number);
 const nextYear=year+1;
 if(nextYear>9999)bad();
 const leap=nextYear%4===0&&(nextYear%100!==0||nextYear%400===0);
 const firstExpiry=[String(nextYear),String(month).padStart(2,'0'),
   String(month===2&&day===29&&!leap?28:day).padStart(2,'0')].join('-');
 if(m.expires_on<firstExpiry||
    (m.revision===1&&(m.expires_on!==firstExpiry||m.level!=='reader'||m.suspended)))bad();
 const {number:n,country,level,status,joined_on,expires_on,suspended,revision}=m;
 return Object.freeze({number:n,country,level,status,joined_on,expires_on,suspended,revision});
}
function event(e){
 if(!e||!integer(e.actor_user_id)||!integer(e.revision,2)||!levels.has(e.old_level)||!levels.has(e.new_level)||
    typeof e.old_suspended!=='boolean'||typeof e.new_suspended!=='boolean'||
    (e.old_level===e.new_level&&e.old_suspended===e.new_suspended)||
    typeof e.changed_at_utc!=='string'||!date(e.changed_at_utc.slice(0,10))||
    !/^\d{4}-\d{2}-\d{2} (?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(e.changed_at_utc))bad();
 const {actor_user_id,revision,old_level,new_level,old_suspended,new_suspended,changed_at_utc}=e;
 return Object.freeze({actor_user_id,revision,old_level,new_level,old_suspended,new_suspended,changed_at_utc});
}
function page(data,limit,project,key,after){
 if(!data||!Array.isArray(data.items)||data.items.length>limit)bad();
 const items=data.items.map(project);
 let last=after;
 for(const item of items){
   if(key(item)<=last)bad();
   last=key(item);
 }
 if(data.next!==null&&(items.length!==limit||data.next!== (typeof last==='bigint'?items.at(-1).number:last)))bad();
 return Object.freeze({items:Object.freeze(items),next:data.next});
}
// Administrative mutations record every level/suspension change. Renewal gaps
// may skip revision numbers but cannot change either administrative field.
function checkAuditChain(items,previous){
 if(previous&&!items.length)bad();
 for(const item of items){
  if(previous&&(previous.new_level!==item.old_level||previous.new_suspended!==item.old_suspended))bad();
  previous=item;
 }
}
export function createAdminClient({siteOrigin,restNonce,plainPermalinks=false,send=globalThis.fetch}={}){
 if(siteOrigin!==origin||!nonce(restNonce)||typeof plainPermalinks!=='boolean'||typeof send!=='function')throw new TypeError('invalid_admin_client');
 let selected=null,decisionNonce=null,busy=false,closed=false,readController=null,auditTail=null;
 const open=()=>{if(closed)throw new Error('admin_session_closed');};
 function dispose(){
   closed=true;selected=null;decisionNonce=null;auditTail=null;restNonce='';
   // Abandon only private read requests. A decision may already be committed;
   // never cancel or automatically retry it.
   const controller=readController;readController=null;controller?.abort();
 }
 function endpoint(path,params={}){
   const q=new URLSearchParams(params).toString();
   return origin+(plainPermalinks?'/?rest_route='+ns+path+(q?'&'+q:''):'/wp-json'+ns+path+(q?'?'+q:''));
 }
 async function exclusive(fn){
   open();if(busy)throw new Error('request_in_progress');busy=true;
   try{return await fn();}catch(e){selected=null;decisionNonce=null;auditTail=null;throw e;}finally{busy=false;}
 }
 async function request(path,params={},body){
   const options={method:body===undefined?'GET':'POST',credentials:'same-origin',cache:'no-store',redirect:'error',
     referrerPolicy:'no-referrer',headers:{Accept:'application/json','X-WP-Nonce':restNonce}};
   if(body!==undefined){options.headers['Content-Type']='application/json';options.body=JSON.stringify(body);}
   const controller=body===undefined?new AbortController():null;
   if(controller){readController=controller;options.signal=controller.signal;}
   try{
     let response;
     try{response=await send(endpoint(path,params),options);}catch{open();throw new Error('community_unavailable');}
     open();
     // Anonymous requests, expired REST nonces and revoked permissions must
     // discard the administrator session rather than reuse its authorization.
     if(response.status===401||response.status===403){dispose();throw new Error('administrator_required');}
     if(!response.ok)throw new Error(({400:'invalid_payload',404:'membership_not_found',409:'refresh_required',429:'rate_limited'})[response.status]??'community_unavailable');
     let data;try{data=await response.json();}catch{open();bad();}
     open();return data;
   }finally{if(controller&&readController===controller)readController=null;}
 }
 function limitValue(limit){if(!integer(limit)||limit>20)throw new TypeError('invalid_page_size');}
 return Object.freeze({
   dispose,
   async list(after=null,limit=20){
     return exclusive(async()=>{
       limitValue(limit);if(after!==null&&!number(after))throw new TypeError('invalid_membership_number');
       selected=null;decisionNonce=null;
       auditTail=null;
       const data=await request('members',after===null?{limit}:{after,limit});
       const result=page(data,limit,member,m=>id(m.number),after===null?0n:id(after));
       if(!nonce(data.decision_nonce))bad();
       // A list response never authorizes a decision for a selected member.
       return result;
     });
   },
   async find(n){
     return exclusive(async()=>{
       if(!number(n))throw new TypeError('invalid_membership_number');
       selected=null;decisionNonce=null;
       auditTail=null;
       const data=await request('members/'+n);
       const m=member(data?.member);
       if(m.number!==n||!nonce(data.decision_nonce))bad();
       decisionNonce=data.decision_nonce;return selected=m;
     });
   },
   async history(n,after=0,limit=20){
     return exclusive(async()=>{
       limitValue(limit);if(!number(n)||!integer(after,0))throw new TypeError('invalid_history_query');
       const result=page(await request('members/'+n+'/history',{after_revision:after,limit}),limit,event,e=>e.revision,after);
       // A promised continuation must be nonempty and preserve the preceding
       // resulting state. Keep at most one prior event, only for that cursor.
       const previous=auditTail?.number===n&&auditTail.next===after?auditTail.event:null;
       auditTail=null;
       checkAuditChain(result.items,previous);
       // Enrollment always begins as an unsuspended reader at revision one.
       // A complete history cannot start in another state, or be empty for
       // a member whose administrative state already differs from enrollment.
       if(after<=1){
         const first=result.items[0];
         if(first&&(first.old_level!=='reader'||first.old_suspended))bad();
         if(!first&&selected&&selected.number===n&&
            (selected.level!=='reader'||selected.suspended))bad();
       }
       if(result.next!==null)auditTail={number:n,next:result.next,event:result.items.at(-1)};
       // An audit event at the selected revision must describe the same
       // resulting administrative state. Never keep a decision authorized
       // when two successful reads disagree about that exact revision.
       if(selected&&selected.number===n&&result.items.some(e=>e.revision===selected.revision&&
          (e.new_level!==selected.level||e.new_suspended!==selected.suspended)))bad();
       // Renewals advance the revision but do not change level or suspension.
       // If this is the final nonempty audit page, its last resulting state
       // must also agree with a later selected revision. Intermediate pages
       // cannot establish that invariant because more decisions may follow.
       const tail=result.items.at(-1);
       if(selected&&selected.number===n&&result.next===null&&tail&&
          tail.revision<selected.revision&&
          (tail.new_level!==selected.level||tail.new_suspended!==selected.suspended))bad();
       // A different audit target or a newer revision invalidates a previously
       // confirmed selection. Require a fresh exact lookup before any write.
       if(selected&&(selected.number!==n||result.items.some(e=>e.revision>selected.revision))){
         selected=null;decisionNonce=null;
       }
       return result;
     });
   },
   async decide(action,level,expected){
     return exclusive(async()=>{
       if(!['level','suspend','reactivate'].includes(action)||(action==='level'?!levels.has(level):level!==undefined))throw new TypeError('invalid_admin_decision');
       // Bind the mutation to the membership and revision shown in the explicit
       // confirmation, not merely to the transport's latest selection. A shared
       // client can be queried by another view between preparation and apply.
       // A revision is not a complete display snapshot: status can change
       // with the calendar, and inconsistent reads must not silently authorize
       // an action against different member data at the same revision.
       const fields=['number','revision','country','level','status','joined_on','expires_on','suspended'];
       if(!selected||!decisionNonce||!expected||
          fields.some(key=>selected[key]!==expected[key]))throw new Error('refresh_required');
       auditTail=null;
       const prior=selected, token=decisionNonce;
       selected=null;decisionNonce=null;
       const expectedLevel=action==='level'?level:prior.level;
       const expectedSuspended=action==='suspend'?true:action==='reactivate'?false:prior.suspended;
       const changed=expectedLevel!==prior.level||expectedSuspended!==prior.suspended;
       const payload={nonce:token,number:prior.number,revision:prior.revision,action};
       if(action==='level')payload.level=level;
       const d=await request('decision',{},payload);
       if(!d||d.number!==prior.number||d.level!==expectedLevel||d.suspended!==expectedSuspended||
          d.changed!==changed||!integer(d.revision)||d.revision!==prior.revision+Number(changed))bad();
       // Require a fresh exact member lookup before any further decision.
       return Object.freeze({number:d.number,level:d.level,suspended:d.suspended,revision:d.revision,changed:d.changed});
     });
   }
 });
}
