// Development-only owner view. Explicit user actions only, no automatic mount,
// email, storage, retries, timers, or production route registration.
const mounted = new WeakMap();
const levels = Object.freeze({reader:'قارئ',participant:'مشارك',contributor:'مساهم',distinguished:'مساهم متميز',honorary:'شرفي'});
const statuses = Object.freeze({active:'سارية',expiring:'قاربت على الانتهاء',expired:'منتهية',suspended:'معلقة'});
const countryCodes = 'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW'.split(' ');
const codes = new Set(countryCodes);
const errors = Object.freeze({
  authentication_required:'سجّل الدخول مجددًا ثم أعد الاستعلام.',
  rate_limited:'بلغت الحد المسموح للطلبات. حاول لاحقًا.',
  invalid_payload:'تعذر قبول البيانات. تحقق منها وأعد الاستعلام.',
  invalid_proof:'رمز التأكيد غير صالح. تحقق منه وأعد الاستعلام.',
  refresh_required:'أعد الاستعلام عن العضوية قبل المتابعة.',
  renewal_not_available:'التجديد غير متاح حاليًا. أعد الاستعلام.'
});
export function mountOwnerDashboard(root, {client} = {}) {
  if (mounted.has(root)) return mounted.get(root);
  if (!client || !['view','requestProof','confirm','renew'].every(k=>typeof client[k]==='function')) {
    throw new TypeError('invalid_owner_dashboard');
  }
  const doc = root.ownerDocument;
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
  let phase='idle', busy=false, canRenew=false, proofRequested=false;
  function update(){
    refresh.disabled=busy;
    registration.hidden=phase!=='enroll'; details.hidden=phase!=='member'; renew.hidden=phase!=='member'||!canRenew;
    country.disabled=busy||proofRequested; request.disabled=busy||proofRequested;
    proof.disabled=busy; confirm.disabled=busy; renew.disabled=busy||!canRenew;
    // Hiding the registration panel is not sufficient: clear any pasted
    // proof when the flow exits or fails so it cannot remain in the DOM.
    if(phase!=='enroll')proof.value='';
    if(phase!=='member')for(const value of Object.values(values)) value.textContent='';
  }
  function show(member){
    if(member===null){phase='enroll';canRenew=false;message.textContent='لا توجد عضوية. اختر الدولة وأكّد بريدك.';return;}
    const {number,country:region,level,status,joined_on,expires_on,can_renew}=member;
    if(!codes.has(region)||!Object.hasOwn(levels,level)||!Object.hasOwn(statuses,status))throw new Error('invalid_member_response');
    const fields={number,country:names.of(region),level:levels[level],status:statuses[status],joined_on,expires_on};
    for(const [key,value] of Object.entries(fields))values[key].textContent=value;
    phase='member';canRenew=can_renew===true;message.textContent='تم استرجاع بيانات العضوية.';
  }
  async function run(action){
    if(busy)return;
    busy=true;update();
    try{await action();}
    catch(error){
      phase='idle';canRenew=false;proofRequested=false;
      message.textContent=Object.hasOwn(errors,error?.message)?errors[error.message]:'تعذر إكمال الطلب. أعد الاستعلام دون تكرار العملية.';
    }finally{busy=false;update();}
  }
  refresh.addEventListener('click',()=>run(async()=>{
    phase='idle';canRenew=false;proofRequested=false;proof.value='';update();
    message.textContent='جارٍ الاستعلام…';show(await client.view());
  }));
  request.addEventListener('click',()=>{
    if(phase!=='enroll'||busy||proofRequested)return;
    const region=country.value;
    if(!codes.has(region)){message.textContent='اختر الدولة أولًا.';return;}
    return run(async()=>{
      const status=await client.requestProof(region);
      if(status==='already_member'){phase='idle';message.textContent='توجد عضوية بالفعل. أعد الاستعلام.';return;}
      if(status!=='verification_requested')throw new Error('invalid_member_response');
      proofRequested=true;message.textContent='تم طلب الرمز. أدخله من بريدك لتأكيد العضوية.';
    });
  });
  confirm.addEventListener('click',()=>{
    if(phase!=='enroll'||busy)return;
    const region=country.value, code=proof.value.trim();proof.value='';
    if(!codes.has(region)||!code){message.textContent='اختر الدولة وأدخل رمز التأكيد.';return;}
    return run(async()=>{show(await client.confirm(region,code));});
  });
  renew.addEventListener('click',()=>{
    if(phase!=='member'||!canRenew||busy)return;
    return run(async()=>{phase='idle';canRenew=false;update();show(await client.renew());});
  });
  update();root.replaceChildren(section);mounted.set(root,section);return section;
}
