// Explicit, development-only administrator view. The approved host owns
// authentication and mounting. No automatic requests, timers or storage.
const mounted=new WeakMap();
const levels=Object.freeze({reader:'قارئ',participant:'مشارك',contributor:'مساهم',distinguished:'مساهم متميز',honorary:'شرفي'});
const statuses=Object.freeze({active:'سارية',expiring:'قاربت على الانتهاء',expired:'منتهية',suspended:'معلقة'});
const validNumber=n=>typeof n==='string'&&/^AT-(?:[0-9]{6}|[1-9][0-9]{6,17})$/.test(n)&&n!=='AT-000000';
const errors=Object.freeze({administrator_required:'لا توجد صلاحية إدارة. سجّل الدخول مجددًا وأعد فتح الصفحة.',admin_session_closed:'سجّل الدخول مجددًا وأعد فتح صفحة الإدارة.',membership_not_found:'لم توجد عضوية بهذا الرقم.',refresh_required:'تغيرت البيانات أو انتهت صلاحية الطلب. أعد الاستعلام.',rate_limited:'بلغت الحد المسموح. حاول لاحقًا.'});
export function mountAdminDashboard(root,options={}){
 const old=mounted.get(root);
 const {client}=options??{};
 if(!client||!['list','find','history','decide','dispose'].every(k=>typeof client[k]==='function')){
  // Fail closed if the host cannot supply a replacement authentication context.
  old?.dispose();
  throw new TypeError('invalid_admin_dashboard');
 }
 if(old&&old.client===client)return old.section;
 old?.dispose();
 const doc=root.ownerDocument;
 const page=doc.defaultView;
 const n=(tag,text='')=>{const el=doc.createElement(tag);el.textContent=text;return el;};
 const button=text=>{const el=n('button',text);el.setAttribute('type','button');return el;};
 const section=n('section');section.setAttribute('dir','rtl');section.setAttribute('lang','ar');
 const message=n('p','ابدأ باستعلام صريح عن العضويات.');message.setAttribute('role','status');message.setAttribute('aria-live','polite');
 const first=button('عرض العضويات'),next=button('الصفحة التالية'),list=n('ul');
 const label=n('label','رقم العضوية '),query=n('input');query.setAttribute('maxlength','21');query.setAttribute('autocomplete','off');label.append(query);
 const find=button('بحث بالرقم');
 const details=n('dl'),fields={};
 for(const [key,title] of [['number','الرقم'],['country','الدولة'],['level','المستوى'],['status','الحالة'],['joined_on','الانضمام'],['expires_on','الانتهاء'],['revision','المراجعة']]){
  fields[key]=n('dd');details.append(n('dt',title),fields[key]);
 }
 const decision=n('div'),actionLabel=n('label','القرار '),action=n('select'),levelLabel=n('label','المستوى الجديد '),level=n('select');
 for(const [value,title] of [['','اختر القرار'],['level','تغيير المستوى'],['suspend','تعليق'],['reactivate','إعادة التفعيل']]){const o=n('option',title);o.value=value;action.append(o);}
 for(const [value,title] of Object.entries(levels)){const o=n('option',title);o.value=value;level.append(o);}
 action.value='';level.value='reader';actionLabel.append(action);levelLabel.append(level);
 const prepare=button('مراجعة القرار'),confirmation=n('p'),apply=button('تأكيد تنفيذ القرار');
 decision.append(actionLabel,levelLabel,prepare,confirmation,apply);
 const history=button('عرض سجل القرارات'),more=button('السجل التالي'),audit=n('ul');
 section.append(n('h1','إدارة مجتمع الترند العربي'),message,first,next,list,label,find,details,decision,history,more,audit);
 let member=null,pending=null,cursor=null,historyCursor=null,busy=false,disposed=false,authorized=false;
 let lookupAttempt=null;
 const countries=new Intl.DisplayNames(['ar'],{type:'region'});
 function clearDecision(){pending=null;confirmation.textContent='';}
 function clearMember(){member=null;authorized=false;clearDecision();historyCursor=null;audit.replaceChildren();action.value='';for(const f of Object.values(fields))f.textContent='';}
 function update(){
  first.disabled=find.disabled=busy;next.disabled=busy||cursor===null;
  details.hidden=decision.hidden=history.hidden=!member;
  history.disabled=busy||!member;more.hidden=!member||historyCursor===null;more.disabled=busy;
  action.disabled=level.disabled=busy;prepare.disabled=busy||!member||!authorized;
  apply.hidden=!pending;apply.disabled=busy||!pending;
 }
 async function run(fn){
  if(busy||disposed)return;
  busy=true;update();
  try{await fn();}
  catch(e){if(!disposed){authorized=false;clearMember();cursor=null;list.replaceChildren();message.textContent=Object.hasOwn(errors,e?.message)?errors[e.message]:'تعذر إكمال الطلب. أعد الاستعلام دون تكرار القرار.';}}
  finally{busy=false;if(!disposed)update();}
 }
 function show(m){
  if(disposed)return;
  if(!validNumber(m.number)||!Object.hasOwn(levels,m.level)||!Object.hasOwn(statuses,m.status))throw new Error('invalid_admin_response');
  clearMember();member=m;
  const data={number:m.number,country:countries.of(m.country),level:levels[m.level],status:statuses[m.status],joined_on:m.joined_on,expires_on:m.expires_on,revision:String(m.revision)};
  for(const [k,v] of Object.entries(data))fields[k].textContent=v;
  level.value=m.level;message.textContent='تم استرجاع العضوية. راجع البيانات قبل اتخاذ القرار.';
 }
 async function load(after){
  clearMember();authorized=false;cursor=null;list.replaceChildren();
  const p=await client.list(after,20);if(disposed)return;
  cursor=p.next;
  for(const m of p.items){const item=n('li'),b=button(m.number+' — '+levels[m.level]);b.addEventListener('click',()=>{if(busy||disposed)return;query.value=m.number;return lookup(m.number);});item.append(b);list.append(item);}
  message.textContent=p.items.length?'تم استرجاع صفحة العضويات.':'لا توجد عضويات في هذه الصفحة.';
 }
 function lookup(number){
  if(busy||disposed)return;
  if(!validNumber(number)){clearMember();message.textContent='أدخل رقم عضوية صالحًا.';update();return;}
  return run(async()=>{
   clearMember();const attempt={number,invalidated:false};lookupAttempt=attempt;
   try{
    const m=await client.find(number);
    // An edit away from the requested number invalidates this lookup even
    // if the administrator returns to that number before the response arrives.
    if(!disposed&&!attempt.invalidated&&query.value.trim()===number){show(m);authorized=true;}
    else if(!disposed){clearMember();message.textContent='تغير رقم البحث. أعد الاستعلام.';}
   }finally{if(lookupAttempt===attempt)lookupAttempt=null;}
  });
 }
 first.addEventListener('click',()=>run(()=>load(null)));
 next.addEventListener('click',()=>{if(cursor!==null)return run(()=>load(cursor));});
 find.addEventListener('click',()=>lookup(query.value.trim()));
 // Editing the target invalidates the displayed selection and any prepared
 // decision. Never leave a confirmation for an older membership on screen.
 query.addEventListener('input',()=>{
  if(disposed)return;
  if(lookupAttempt&&query.value.trim()!==lookupAttempt.number)lookupAttempt.invalidated=true;
  if(member&&query.value.trim()!==member.number){clearMember();message.textContent='أعد البحث عن رقم العضوية قبل اتخاذ القرار.';update();}
 });
 for(const el of [action,level])el.addEventListener('change',()=>{clearDecision();update();});
 prepare.addEventListener('click',()=>{
  if(busy||disposed||!member)return;
  // A silent target edit detected during review also invalidates earlier consent.
  if(query.value.trim()!==member.number){clearMember();message.textContent='أعد البحث عن رقم العضوية قبل اتخاذ القرار.';update();return;}
  if(!authorized)return;
  const a=action.value,l=level.value;clearDecision();
  if(!['level','suspend','reactivate'].includes(a)||(a==='level'&&!Object.hasOwn(levels,l))){message.textContent='اختر قرارًا صالحًا.';update();return;}
  if((a==='level'&&l===member.level)||(a==='suspend'&&member.suspended)||(a==='reactivate'&&!member.suspended)){message.textContent='لا يوجد تغيير مطلوب.';update();return;}
  pending={member:Object.freeze({...member}),action:a,level:a==='level'?l:undefined};
  confirmation.textContent='تأكيد '+(a==='level'?'تغيير المستوى إلى '+levels[l]:a==='suspend'?'تعليق العضوية':'إعادة تفعيل العضوية')+' للرقم '+member.number+'؟';update();
 });
 apply.addEventListener('click',()=>{
  if(busy||disposed||!pending||!member)return;
  // Autofill or a host can change inputs without dispatching input/change.
  // Once an attempted confirmation detects divergence, revoke the old consent
  // rather than allowing it to become valid again when the values return.
  if(query.value.trim()!==member.number||['number','revision','country','level','status','joined_on','expires_on','suspended'].some(key=>pending.member[key]!==member[key])){
   clearMember();message.textContent='أعد البحث عن رقم العضوية قبل اتخاذ القرار.';update();return;
  }
  if(pending.action!==action.value||(pending.action==='level'&&pending.level!==level.value)){
   clearDecision();message.textContent='تغير القرار. راجع الاختيار قبل التأكيد.';update();return;
  }
  const p=pending;clearDecision();
  return run(async()=>{authorized=false;await client.decide(p.action,p.level,p.member);if(disposed)return;clearMember();cursor=null;list.replaceChildren();message.textContent='تم تسجيل القرار. أعد الاستعلام للتحقق من الحالة الجديدة.';});
 });
 async function loadHistory(after){
  // A silently changed lookup target must invalidate the private selection
  // before requesting either the first or a subsequent audit page.
  if(!member||query.value.trim()!==member.number){
   clearMember();message.textContent='تغير رقم البحث. أعد الاستعلام.';return;
  }
  clearDecision();historyCursor=null;audit.replaceChildren();
  const target=member;
  const p=await client.history(target.number,after,20);
  // A lookup edit can invalidate the selection while the history request is in flight.
  // Never reveal the previous member's audit trail after that invalidation.
  if(disposed||member!==target)return;
  if(query.value.trim()!==target.number){clearMember();message.textContent='تغير رقم البحث. أعد الاستعلام.';return;}
  // The transport has revoked the decision nonce when the audit proves the
  // displayed member is stale. Mirror that state before offering confirmation.
  if(p.items.some(e=>e.revision>target.revision)){
   authorized=false;
   message.textContent='تغيرت بيانات العضوية. أعد الاستعلام قبل اتخاذ القرار.';
  }
  historyCursor=p.next;
  for(const e of p.items){audit.append(n('li','مراجعة '+e.revision+' — '+e.changed_at_utc+' UTC — '+levels[e.old_level]+' ← '+levels[e.new_level]+' — '+(e.new_suspended?'معلقة':'غير معلقة')+' — المسؤول '+e.actor_user_id));}
  if(!p.items.length)audit.append(n('li','لا توجد قرارات في هذه الصفحة.'));
 }
 history.addEventListener('click',()=>{if(member)return run(()=>loadHistory(0));});
 more.addEventListener('click',()=>{if(member&&historyCursor!==null)return run(()=>loadHistory(historyCursor));});
 function dispose(){
  if(disposed)return;
  disposed=true;page?.removeEventListener('pagehide',onPageHide);
  clearMember();authorized=false;cursor=null;query.value='';list.replaceChildren();message.textContent='';update();
  // Remove sensitive UI state even if host transport cleanup fails.
  if(mounted.get(root)?.section===section){mounted.delete(root);root.replaceChildren();}
  client.dispose();
 }
 // A restored back/forward-cache entry must not retain administrator
 // credentials, membership records, audit data or a prepared decision.
 // Never perform a lookup or repeat a mutation automatically on restoration.
 function onPageHide(){
  if(disposed||mounted.get(root)?.section!==section)return;
  try { dispose(); } catch { /* Local records were cleared before transport cleanup. */ }
  // A host cleanup may synchronously mount a replacement context.
  if(mounted.has(root))return;
  const notice=n('p','أعد تحميل الصفحة لاستئناف إدارة العضويات.');
  const reload=button('إعادة تحميل الصفحة');
  reload.addEventListener('click',()=>page.location.reload());
  root.replaceChildren(notice,reload);
 }
 update();root.replaceChildren(section);mounted.set(root,{client,section,dispose});
 page?.addEventListener('pagehide',onPageHide);
 return section;
}
export function unmountAdminDashboard(root){mounted.get(root)?.dispose();}
