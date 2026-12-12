// Development-only owner view. Explicit user actions only, no automatic mount,
// email, storage, retries, timers, or production route registration.
const mounted = new WeakMap();
const levels = Object.freeze({reader:'قارئ',participant:'مشارك',contributor:'مساهم',distinguished:'مساهم متميز',honorary:'شرفي'});
const statuses = Object.freeze({active:'سارية',expiring:'قاربت على الانتهاء',expired:'منتهية',suspended:'معلقة'});
import {countryCodes,validCountry} from './countries.mjs';
import {buildMembershipCard} from './card-layout.mjs';
const errors = Object.freeze({
  authentication_required:'سجّل الدخول مجددًا وأعد فتح صفحة العضوية.',
  owner_session_closed:'سجّل الدخول مجددًا وأعد فتح صفحة العضوية.',
  rate_limited:'بلغت الحد المسموح للطلبات. حاول لاحقًا.',
  invalid_payload:'تعذر قبول البيانات. تحقق منها وأعد الاستعلام.',
  invalid_proof:'رمز التأكيد غير صالح أو منتهي الصلاحية. أعد الاستعلام ثم اطلب رمزًا جديدًا.',
  refresh_required:'أعد الاستعلام عن العضوية قبل المتابعة.',
  renewal_not_available:'التجديد غير متاح حاليًا. أعد الاستعلام.'
});
export function mountOwnerDashboard(root, options = {}) {
  const previous=mounted.get(root);
  const {client,card=null}=options??{};
  if (!client || !['view','requestProof','confirm','renew','dispose'].every(k=>typeof client[k]==='function')) {
    // A failed authentication-context replacement must not leave the old
    // member's data, live nonces, or downloadable card on screen.
    previous?.dispose();
    throw new TypeError('invalid_owner_dashboard');
  }
  if(previous&&previous.client===client&&previous.card===card)return previous.section;
  if(previous)previous.dispose(previous.client!==client);
  const doc = root.ownerDocument;
  const page = doc.defaultView;
  const node = (tag, text='') => { const n=doc.createElement(tag); n.textContent=text; return n; };
  const button = text => {const b=node('button',text); b.setAttribute('type','button'); return b;};
  const section=node('section'); section.setAttribute('dir','rtl'); section.setAttribute('lang','ar');
  const heading=node('h1','مجتمع الترند العربي');
  const slogan=node('p','الجيل الجديد للصحافة الرقمية');
  const message=node('p','استعلم عن عضويتك للمتابعة.'); message.setAttribute('role','status'); message.setAttribute('aria-live','polite');
  const refresh=button('استعلام عن العضوية');
  const registration=node('div');
  const countryLabel=node('label','الدولة (إلزامية) ');
  const country=node('select');
  const empty=node('option','اختر الدولة'); empty.value=''; country.append(empty);
  const names = new Intl.DisplayNames(['ar'],{type:'region'});
  const choices=countryCodes.map(code=>[code,names.of(code)]).sort((a,b)=>a[1].localeCompare(b[1],'ar'));
  for(const [code,name] of choices){const opt=node('option',name);opt.value=code;country.append(opt);}
  country.value=''; countryLabel.append(country);
  const request=button('طلب رمز تأكيد البريد');
  const proofLabel=node('label','رمز تأكيد البريد ');
  const proof=node('input'); proof.setAttribute('type','password'); proof.setAttribute('autocomplete','off'); proof.setAttribute('maxlength','108'); proof.value=''; proofLabel.append(proof);
  const confirm=button('تأكيد العضوية');
  registration.append(countryLabel,request,proofLabel,confirm);
  const details=node('dl');
  const values={};
  for(const [key,label] of [['number','رقم العضوية'],['country','الدولة'],['level','المستوى'],['status','الحالة'],['joined_on','تاريخ الانضمام الأول'],['expires_on','تاريخ الانتهاء']]){
    const value=node('dd'); values[key]=value; details.append(node('dt',label),value);
  }
  const renew=button('تجديد العضوية');
  const notice=node('p','العضوية لا تمثل اعتمادًا صحفيًا رسميًا');
  section.append(heading,slogan,message,refresh,registration,details,renew,notice);
  // The approved, authenticated page supplies names and already loaded official
  // brand assets. No name is inferred from an email, ID, or membership number.
  // Until those inputs exist the card controls remain absent.
  const cardReady=typeof card?.name_ar==='string'&&card.name_ar.trim()!==''&&card.brand?.logo&&card.brand?.accent;
  const cardPanel=node('div'), png=button('إعداد بطاقة PNG'), pdf=button('إعداد بطاقة PDF');
  const download=node('a','تنزيل البطاقة'); download.hidden=true;
  download.setAttribute('referrerpolicy','no-referrer');
  if(cardReady){cardPanel.append(png,pdf,download);section.append(cardPanel);}
  let currentMember=null,cardUrl=null,disposed=false;
  function clearCard(){
    if(cardUrl!==null)URL.revokeObjectURL(cardUrl);
    cardUrl=null;download.hidden=true;download.removeAttribute('href');download.removeAttribute('download');
  }
  let phase='idle', busy=false, canRenew=false, proofRequested=false;
  function update(){
    refresh.disabled=busy;
    registration.hidden=phase!=='enroll'; details.hidden=phase!=='member'; renew.hidden=phase!=='member'||!canRenew;
    country.disabled=busy||proofRequested; request.disabled=busy||proofRequested;
    proof.disabled=busy; confirm.disabled=busy; renew.disabled=busy||!canRenew;
    // Hiding the registration panel is not sufficient: clear any pasted
    // proof when the flow exits or fails so it cannot remain in the DOM.
    if(phase!=='enroll')proof.value='';
    if(phase!=='member'){
      for(const value of Object.values(values)) value.textContent='';
      currentMember=null;clearCard();
    }
    cardPanel.hidden=phase!=='member';png.disabled=pdf.disabled=busy||!currentMember;
  }
  function show(member){
    if(disposed)return;
    if(member===null){phase='enroll';canRenew=false;message.textContent='لا توجد عضوية. اختر الدولة وأكّد بريدك.';return;}
    const {number,country:region,level,status,joined_on,expires_on,can_renew}=member;
    if(!validCountry(region)||!Object.hasOwn(levels,level)||!Object.hasOwn(statuses,status))throw new Error('invalid_member_response');
    const fields={number,country:names.of(region),level:levels[level],status:statuses[status],joined_on,expires_on};
    for(const [key,value] of Object.entries(fields))values[key].textContent=value;
    clearCard();currentMember=member;
    phase='member';canRenew=can_renew===true;message.textContent='تم استرجاع بيانات العضوية.';
  }
  async function run(action){
    if(busy||disposed)return;
    busy=true;update();
    try{await action();}
    catch(error){
      if(disposed)return;
      phase='idle';canRenew=false;proofRequested=false;
      message.textContent=Object.hasOwn(errors,error?.message)?errors[error.message]:'تعذر إكمال الطلب. أعد الاستعلام دون تكرار العملية.';
    }finally{busy=false;if(!disposed)update();}
  }
  refresh.addEventListener('click',()=>run(async()=>{
    phase='idle';canRenew=false;proofRequested=false;proof.value='';update();
    message.textContent='جارٍ الاستعلام…';show(await client.view());
  }));
  request.addEventListener('click',()=>{
    if(phase!=='enroll'||busy||proofRequested)return;
    const region=country.value;
    if(!validCountry(region)){message.textContent='اختر الدولة أولًا.';return;}
    return run(async()=>{
      const status=await client.requestProof(region);
      if(disposed)return;
      if(status==='already_member'){phase='idle';message.textContent='توجد عضوية بالفعل. أعد الاستعلام.';return;}
      if(status!=='verification_requested')throw new Error('invalid_member_response');
      proofRequested=true;message.textContent='تم طلب الرمز. أدخله من بريدك لتأكيد العضوية.';
    });
  });
  confirm.addEventListener('click',()=>{
    if(phase!=='enroll'||busy)return;
    const region=country.value, code=proof.value.trim();proof.value='';
    if(!validCountry(region)||!code){message.textContent='اختر الدولة وأدخل رمز التأكيد.';return;}
    return run(async()=>{
      show(await client.confirm(region,code));
      if(canRenew){canRenew=false;message.textContent='تم تأكيد العضوية. أعد الاستعلام قبل التجديد.';}
    });
  });
  renew.addEventListener('click',()=>{
    if(phase!=='member'||!canRenew||!currentMember||busy)return;
    const expected={number:currentMember.number,revision:currentMember.revision};
    return run(async()=>{phase='idle';canRenew=false;update();show(await client.renew(expected));});
  });
  function prepareCard(format){
    if(!cardReady||phase!=='member'||!currentMember||busy)return;
    return run(async()=>{
      clearCard();
      const canvas=doc.createElement('canvas');
      try{
        // The current membership (including QR and dates) takes precedence;
        // the authenticated page can supply names only, never status or ID.
        const payload={...currentMember,name_ar:card.name_ar,name_en:card.name_en};
        const blob=await buildMembershipCard(canvas,payload,card.brand,format);
        if(disposed)return;
        cardUrl=URL.createObjectURL(blob);
        download.setAttribute('href',cardUrl);
        download.setAttribute('download','arabiatrend-membership.'+format);
        download.hidden=false;message.textContent='البطاقة جاهزة للتنزيل.';
      }catch{
        if(disposed)return;
        clearCard();message.textContent='تعذر إعداد البطاقة. تحقق من بيانات الاسم والشعار ثم حاول مجددًا.';
      }finally{canvas.width=0;canvas.height=0;}
    });
  }
  png.addEventListener('click',()=>prepareCard('png'));
  pdf.addEventListener('click',()=>prepareCard('pdf'));
  function dispose(closeClient=true){
    if(disposed)return;
    disposed=true;phase='idle';canRenew=false;proofRequested=false;
    page?.removeEventListener('pagehide',onPageHide);
    // A replaced authentication context must not retain transport nonces or
    // accept a late response. A brand-only remount can reuse the same client.
    proof.value='';country.value='';message.textContent='';update();
    // Revoke local card URLs and clear the view before invoking host cleanup.
    // Even if the transport disposer throws, no previous member remains visible.
    if(mounted.get(root)?.section===section){mounted.delete(root);root.replaceChildren();}
    if(closeClient)client.dispose();
  }
  // A browser back/forward cache can preserve the DOM and live JS heap even
  // when the HTTP response is no-store. Discard credentials, proofs, member
  // fields and local card URLs before the page is frozen. A restored page
  // offers an explicit reload, never an automatic lookup or mutation.
  function onPageHide(){
    if(disposed||mounted.get(root)?.section!==section)return;
    try { dispose(); } catch { /* Local data was cleared before transport cleanup. */ }
    // A host cleanup may synchronously mount a replacement context.
    if(mounted.has(root))return;
    const notice=node('p','أعد تحميل الصفحة للاستعلام عن عضويتك مجددًا.');
    const reload=button('إعادة تحميل الصفحة');
    reload.addEventListener('click',()=>page.location.reload());
    root.replaceChildren(notice,reload);
  }
  update();root.replaceChildren(section);mounted.set(root,{section,client,card,dispose});
  page?.addEventListener('pagehide',onPageHide);
  return section;
}

// Called by the authenticated host when leaving the owner page or signing out.
// A changed client/brand context also disposes the previous mount automatically.
export function unmountOwnerDashboard(root){mounted.get(root)?.dispose();}
