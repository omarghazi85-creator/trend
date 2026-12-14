// Development-only owner dashboard transport. Explicit calls only; no DOM,
// polling, storage, automatic retry, or enrollment email on construction.
const ORIGIN='https://arabiatrend.com';
const NS='/atn-community/v1/';
const actions={enrollment_request:'enrollment-request',enrollment_confirm:'enrollment-confirm',membership_renew:'membership-renew'};
const levels=new Set(['reader','participant','contributor','distinguished','honorary']);
const statuses=new Set(['active','expiring','expired','suspended']);
const nonce=value=>typeof value==='string'&&value.length>0&&value.length<=256&&!/[\x00-\x20\x7f]/.test(value);
import {validCountry as country} from './countries.mjs';
import {validMembershipNumber} from './membership-number.mjs';
const validDate=value=>{
 if(typeof value!=='string'||!/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value))return false;
 const date=new Date(value+'T00:00:00Z');
 return Number.isFinite(date.valueOf())&&date.toISOString().slice(0,10)===value;
};
// A renewal is at least one calendar year from the prior expiry. The
// authoritative server may use a later date when the membership has expired.
// Do not depend on the browser clock or timezone.
function minimumRenewalExpiry(previous){
 const [year,month,day]=previous.split('-').map(Number);
 const nextYear=year+1;
 if(nextYear>9999)return null;
 const leap=nextYear%4===0&&(nextYear%100!==0||nextYear%400===0);
 const nextDay=month===2&&day===29&&!leap?28:day;
 return [String(nextYear).padStart(4,'0'),String(month).padStart(2,'0'),String(nextDay).padStart(2,'0')].join('-');
}
function projectMember(m){
 if(!m||typeof m!=='object'||!validMembershipNumber(m.number)||!country(m.country)||
    !levels.has(m.level)||!statuses.has(m.status)||!validDate(m.joined_on)||!validDate(m.expires_on)||
    m.joined_on>=m.expires_on||typeof m.verification_token!=='string'||!/^[a-f0-9]{64}$/.test(m.verification_token)||
    !Number.isSafeInteger(m.revision)||m.revision<1||m.can_renew!==['expired','expiring'].includes(m.status)){
   throw new Error('invalid_member_response');
 }
 // An issued membership starts as an unsuspended reader for exactly one
 // calendar year. Later administrative decisions may change level/status,
 // but no valid renewal can shorten the original term.
 const firstExpiry=minimumRenewalExpiry(m.joined_on);
 if(!firstExpiry||m.expires_on<firstExpiry||
    (m.revision===1&&(m.expires_on!==firstExpiry||m.level!=='reader'||m.status==='suspended'))){
   throw new Error('invalid_member_response');
 }
 const {number,country:region,level,status,joined_on,expires_on,verification_token,revision,can_renew}=m;
 return Object.freeze({number,country:region,level,status,joined_on,expires_on,verification_token,revision,can_renew});
}
export function createOwnerClient({origin,restNonce,plainPermalinks=false,send=globalThis.fetch}={}){
 if(origin!==ORIGIN||!nonce(restNonce)||typeof plainPermalinks!=='boolean'||typeof send!=='function'){
   throw new TypeError('invalid_owner_client');
 }
 let member=null,nonces=null,busy=false,disposed=false,readController=null;
 const requireOpen=()=>{if(disposed)throw new Error('owner_session_closed');};
 function dispose(){
   disposed=true;member=null;nonces=null;restNonce='';
   // Abort abandoned read-only lookups. Never cancel or retry a mutation:
   // a renewal or email request may already have been committed by the server.
   const controller=readController;readController=null;controller?.abort();
 }
 const endpoint=path=>ORIGIN+(plainPermalinks?'/?rest_route='+NS+path:'/wp-json'+NS+path);
 async function exclusive(fn){
   requireOpen();
   if(busy)throw new Error('request_in_progress');
   busy=true;
   try{return await fn();}finally{busy=false;}
 }
 async function request(path,body,signal){
   const options={method:body===undefined?'GET':'POST',credentials:'same-origin',cache:'no-store',
      redirect:'error',referrerPolicy:'no-referrer',headers:{Accept:'application/json','X-WP-Nonce':restNonce}};
   if(signal!==undefined)options.signal=signal;
   if(body!==undefined){
     options.headers['Content-Type']='application/json';
     options.body=JSON.stringify(body);
   }
   let response;
   try{response=await send(endpoint(path),options);}catch{requireOpen();throw new Error('community_unavailable');}
   requireOpen();
   if(!response.ok){
     // WordPress also returns 403 for expired REST nonces and denied
     // permissions. Both invalidate this local authorization context.
     if(response.status===401||response.status===403){dispose();throw new Error('authentication_required');}
     // Only accept the exact, documented error code; never relay a server
     // message, proof, or arbitrary response content to the UI.
     if(response.status===400 && path==='enrollment-confirm'){
       let error;
       try{error=(await response.json())?.error;}catch{}
       requireOpen();
       if(error==='invalid_email_proof')throw new Error('invalid_proof');
     }
     const code={400:'invalid_payload',404:'membership_not_found',409:'refresh_required',429:'rate_limited'}[response.status];
     throw new Error(code??'community_unavailable');
   }
   try{return await response.json();}catch{requireOpen();throw new Error('invalid_member_response');}
 }
 async function view(){
   return exclusive(async()=>{
     member=null;nonces=null;
     const controller=new AbortController();readController=controller;
     try{
       const data=await request('membership',undefined,controller.signal);
       requireOpen();
       if(!data||!data.nonces||!Object.keys(actions).every(key=>nonce(data.nonces[key])))throw new Error('invalid_member_response');
       const next=data.member===null?null:projectMember(data.member);
       nonces=Object.fromEntries(Object.keys(actions).map(key=>[key,data.nonces[key]]));
       member=next;
       return member;
     }finally{if(readController===controller)readController=null;}
   });
 }
 async function mutate(action,payload,project){
   return exclusive(async()=>{
     const token=nonces?.[action];
     if(!token)throw new Error('refresh_required');
     // Consume the local action authorization before transmission. On an
     // uncertain response a fresh explicit read is required; never retry.
     delete nonces[action];
     try{
       const data=await request(actions[action],{nonce:token,...payload});
       requireOpen();
       return project(data);
     }
     catch(error){member=null;nonces=null;throw error;}
   });
 }
 return Object.freeze({
   view,dispose,
   async requestProof(region){
     requireOpen();
     if(!country(region))throw new TypeError('invalid_country');
     if(member)throw new Error('already_member');
     return mutate('enrollment_request',{country:region},data=>{
       if(!data||!['verification_requested','already_member'].includes(data.status))throw new Error('invalid_member_response');
       if(data.status==='already_member'){member=null;nonces=null;}
       return data.status;
     });
   },
   async confirm(region,proof){
     requireOpen();
     if(!country(region))throw new TypeError('invalid_country');
     if(typeof proof!=='string'||!/^[1-9]\d{0,9}\.[a-f0-9]{32}\.[a-f0-9]{64}$/.test(proof))throw new TypeError('invalid_proof');
     if(member)throw new Error('already_member');
     return mutate('enrollment_confirm',{country:region,proof},data=>{
       const next=projectMember(data);
       // A racing enrollment can return an existing membership. Its renewal
       // requires a fresh owner lookup, never a nonce from the enrollment view.
       nonces=null;
       return member=next;
     });
   },
   async renew(expected){
     requireOpen();
     if(!member?.can_renew)throw new Error('renewal_not_available');
     // Bind consent to the complete displayed snapshot. A shared client may
     // have refreshed even at the same revision (e.g. a calendar status change
     // or inconsistent server evidence). Do not renew against a different term.
     const snapshotFields=['number','revision','country','level','status','joined_on','expires_on','verification_token','can_renew'];
     if(!expected||snapshotFields.some(key=>expected[key]!==member[key])){
       if(busy)throw new Error('request_in_progress');
       member=null;nonces=null;throw new Error('refresh_required');
     }
     const prior=member;
     return mutate('membership_renew',{revision:prior.revision},data=>{
       const next=projectMember(data);
       const minimum=minimumRenewalExpiry(prior.expires_on);
       if(next.number!==prior.number||next.verification_token!==prior.verification_token||
          next.joined_on!==prior.joined_on||next.country!==prior.country||next.level!==prior.level||
          next.revision!==prior.revision+1||next.status!=='active'||!minimum||next.expires_on<minimum){
         throw new Error('invalid_member_response');
       }
       return member=next;
     });
   }
 });
}
