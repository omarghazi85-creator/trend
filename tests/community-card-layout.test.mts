import test from 'node:test';
import assert from 'node:assert/strict';
import {renderMembershipCard,buildMembershipCard} from '../community/card-layout.mjs';
import {cardQrMatrix} from '../community/card-qr.mjs';

const member={name_ar:'محمد أحمد',name_en:'Mohammed Ahmed',number:'AT-000123',country:'SA',
  level:'reader',status:'active',joined_on:'2026-12-05',expires_on:'2027-12-05',verification_token:'a'.repeat(64)};
const logo={currentSrc:'https://arabiatrend.com/wp-content/uploads/test-logo.png',naturalWidth:600,naturalHeight:200,complete:true};
const brand={logo,accent:'#123d3a'};
function fake(){
  const calls:any[]=[];
  const ctx={fillStyle:'',font:'',direction:'',textAlign:'',
    fillRect(...args:any[]){calls.push(['rect',this.fillStyle,...args])},
    drawImage(...args:any[]){calls.push(['image',...args])},
    measureText(s:string){return {width:s.length*10}},
    fillText(...args:any[]){calls.push(['text',...args])}
  };
  const canvas={width:0,height:0,getContext(){return ctx},
    toBlob(cb:any){cb(new Blob(['fake image'],{type:'image/png'}))}};
  return {calls,canvas};
}
test('horizontal card includes required fields, approved logo, exact local QR and disclaimer',()=>{
  const {calls,canvas}=fake();
  assert.equal(renderMembershipCard(canvas,member,brand),canvas);
  assert.deepEqual([canvas.width,canvas.height],[1200,756]);
  const labels=calls.filter(a=>a[0]==='text').map(a=>a[1]);
  for(const s of [member.name_ar,member.name_en,'الدولة: المملكة العربية السعودية',
    'المستوى: قارئ  |  الحالة: سارية','رقم العضوية: AT-000123',
    'تاريخ الانضمام الأول: 2026-12-05','تاريخ الانتهاء: 2027-12-05',
    'الجيل الجديد للصحافة الرقمية','العضوية لا تمثل اعتمادًا صحفيًا رسميًا','arabiatrend.com']){
    // Intl region wording varies across ICU releases; check the region label separately.
    if(s.startsWith('الدولة:')) assert.ok(labels.some(x=>x.startsWith('الدولة:')&&x.includes('السعودية')));
    else assert.ok(labels.includes(s),s);
  }
  assert.equal(calls.filter(a=>a[0]==='image')[0][1],logo);
  assert.ok(!labels.some(x=>x.includes(member.verification_token)));
  const matrix=cardQrMatrix(member.verification_token);
  const expected:any[]=[];
  matrix.forEach((row,y)=>row.forEach((dark,x)=>{if(dark)expected.push(['rect','#000',38+(x+4)*6,308+(y+4)*6,6,6])}));
  assert.deepEqual(calls.filter(a=>a[0]==='rect'&&a[1]==='#000'),expected);
  assert.ok(calls.some(a=>JSON.stringify(a)===JSON.stringify(['rect','#fff',38,308,294,294])));
});
test('fails closed without official asset or when inputs, dates, token, or image origins are invalid',()=>{
  for(const bad of [{name_ar:''},{name_ar:'x\u202ey'},{name_en:'x'.repeat(101)},{country:'sa'},
    {level:'admin'},{status:'unknown'},{number:'123'},{joined_on:'2026-02-30'},
    {expires_on:'2026-12-05'},{verification_token:'bad'}]){
    const {calls,canvas}=fake();
    assert.throws(()=>renderMembershipCard(canvas,{...member,...bad},brand));
    assert.equal(calls.length,0);
  }
  for(const b of [{accent:'#123'},{logo:null},{logo:{...logo,currentSrc:'https://elsewhere.example/logo.png'}},
    {logo:{...logo,complete:false}},{photo:{...logo,currentSrc:'https://elsewhere.example/p.jpg'}}]){
    const {calls,canvas}=fake();
    assert.throws(()=>renderMembershipCard(canvas,member,{...brand,...b}));
    assert.equal(calls.length,0);
  }
});
test('export is explicit, supports optional local photo and never exports failed rendering',async()=>{
  const {canvas,calls}=fake();
  const photo={...logo,currentSrc:'https://arabiatrend.com/private-test/photo.png'};
  assert.equal((await buildMembershipCard(canvas,member,{...brand,photo},'png')).type,'image/png');
  assert.equal(calls.filter(a=>a[0]==='image').length,2);
  let exports=0;
  const c={...canvas,toBlob(){exports++}};
  await assert.rejects(buildMembershipCard(c,member,{...brand,logo:null},'png'));
  await assert.rejects(buildMembershipCard(c,member,brand,'svg'));
  assert.equal(exports,0);
});


test('card rejects unassigned regions before touching the canvas; six priority countries remain valid',()=>{
 for(const code of ['ZZ','EU','XK','AA','UK','SA\\n']){
  const {calls,canvas}=fake();
  assert.throws(()=>renderMembershipCard(canvas,{...member,country:code},brand),/invalid_card_data/);
  assert.equal(calls.length,0);
 }
 for(const code of ['SA','EG','SD','SO','DJ','KM']){
  const {calls,canvas}=fake();renderMembershipCard(canvas,{...member,country:code},brand);
  assert.ok(calls.some(a=>a[0]==='text'&&a[1].startsWith('الدولة: ')));
 }
});

test('card only renders canonical positive database-issued membership numbers',()=>{
 for(const number of ['AT-000000','AT-0000123','AT-0123456','AT-1234567890123456789','AT-000123\n',['AT-000123'],123,null]){
  const {calls,canvas}=fake();
  assert.throws(()=>renderMembershipCard(canvas,{...member,number},brand),/invalid_card_data/);
  assert.equal(calls.length,0);
 }
 for(const number of ['AT-000001','AT-999999','AT-1000000','AT-999999999999999999']){
  const {calls,canvas}=fake();renderMembershipCard(canvas,{...member,number},brand);
  assert.ok(calls.some(a=>a[0]==='text'&&a[1]==='رقم العضوية: '+number));
 }
});

test('card refuses coerced levels and statuses before drawing or exporting',async()=>{
  for(const fields of [{level:['reader']},{status:['active']},{level:['reader'],status:['active']},
    {level:null},{status:1},{level:'constructor'},{status:'__proto__'}]){
    const {calls,canvas}=fake();
    let exports=0;
    canvas.toBlob=()=>{exports++};
    const invalid={...member,...fields};
    assert.throws(()=>renderMembershipCard(canvas,invalid,brand),/invalid_card_data/);
    await assert.rejects(buildMembershipCard(canvas,invalid,brand,'png'),/invalid_card_data/);
    assert.deepEqual([canvas.width,canvas.height,calls.length,exports],[0,0,0,0]);
  }
  for(const level of ['reader','participant','contributor','distinguished','honorary']){
    for(const status of ['active','expiring','expired','suspended']){
      const {canvas}=fake();
      assert.equal(renderMembershipCard(canvas,{...member,level,status},brand),canvas);
    }
  }
});

test('card never draws or exports dates below the database calendar range',async()=>{
 for(const patch of [{joined_on:'0000-01-01'},{joined_on:'0999-12-31'},{joined_on:'0001-01-01',expires_on:'0999-12-31'}]){
  const {calls,canvas}=fake();let exports=0;canvas.toBlob=()=>{exports++};
  assert.throws(()=>renderMembershipCard(canvas,{...member,...patch},brand),/invalid_card_data/);
  await assert.rejects(buildMembershipCard(canvas,{...member,...patch},brand,'png'),/invalid_card_data/);
  assert.deepEqual([canvas.width,canvas.height,calls.length,exports],[0,0,0,0]);
 }
 for(const dates of [{joined_on:'1000-01-01',expires_on:'1001-01-01'},{joined_on:'9998-12-31',expires_on:'9999-12-31'}]){
  const {canvas}=fake();assert.equal(renderMembershipCard(canvas,{...member,...dates},brand),canvas);
 }
});


test('card requires a visible name rather than invisible text, punctuation or a numeric identifier',async()=>{
 for(const name of ['\u200b\u200d','\u3164','\u115f\u1160','\u064e\u0651','---','123456','محمد\u2028أحمد','محمد\u2029أحمد']){
  for(const field of ['name_ar','name_en']){
   const {calls,canvas}=fake();let exports=0;canvas.toBlob=()=>{exports++};
   const invalid={...member,[field]:name};
   assert.throws(()=>renderMembershipCard(canvas,invalid,brand),/invalid_card_data/);
   await assert.rejects(buildMembershipCard(canvas,invalid,brand,'png'),/invalid_card_data/);
   assert.deepEqual([canvas.width,canvas.height,calls.length,exports],[0,0,0,0]);
  }
 }
 for(const names of [{name_ar:'مُحَمَّد أحمد',name_en:'Jean-Luc'},{name_ar:'علی\u200cرضا',name_en:'José'},{name_ar:'محمد',name_en:''},{name_ar:'李明',name_en:'Li Ming'}]){
  const {canvas,calls}=fake();
  assert.equal(renderMembershipCard(canvas,{...member,...names},brand),canvas);
  assert.ok(calls.some(a=>a[0]==='text'&&a[1]===names.name_ar));
 }
});


test('failed replacement clears the previous member card and QR from a reused canvas',async()=>{
  for(const country of ['SA','EG','SD','SO','DJ','KM']){
    const {canvas}=fake();
    renderMembershipCard(canvas,{...member,country},brand);
    assert.deepEqual([canvas.width,canvas.height],[1200,756]);
    assert.throws(()=>renderMembershipCard(canvas,{...member,country,name_ar:''},brand),/invalid_card_data/);
    assert.deepEqual([canvas.width,canvas.height],[0,0]);
    renderMembershipCard(canvas,{...member,country},brand);
    assert.throws(()=>renderMembershipCard(canvas,member,{...brand,logo:null}),/invalid_card_image/);
    assert.deepEqual([canvas.width,canvas.height],[0,0]);
    renderMembershipCard(canvas,{...member,country},brand);
    await assert.rejects(buildMembershipCard(canvas,member,brand,'svg'),/invalid_card_format/);
    assert.deepEqual([canvas.width,canvas.height],[0,0]);
  }
});
test('mid-render and asynchronous export failures discard the partial or unexportable bitmap',async()=>{
  const {canvas}=fake();
  const ctx=canvas.getContext();
  const draw=ctx.drawImage;
  ctx.drawImage=()=>{throw new Error('drawing_failed')};
  assert.throws(()=>renderMembershipCard(canvas,member,brand),/drawing_failed/);
  assert.deepEqual([canvas.width,canvas.height],[0,0]);
  ctx.drawImage=draw;
  canvas.toBlob=(cb:any)=>cb(null);
  await assert.rejects(buildMembershipCard(canvas,member,brand,'png'),/png_unavailable/);
  assert.deepEqual([canvas.width,canvas.height],[0,0]);
  renderMembershipCard(canvas,member,brand);
  assert.deepEqual([canvas.width,canvas.height],[1200,756]);
});

test('superseded asynchronous export cannot return an old card or erase a newer bitmap',async()=>{
  for(const country of ['SA','EG','SD','SO','DJ','KM']){
    const {canvas}=fake();
    const callbacks:any[]=[];
    canvas.toBlob=(cb:any)=>{callbacks.push(cb)};
    const old=buildMembershipCard(canvas,member,brand,'png');
    const oldRejected=assert.rejects(old,/card_superseded/);
    const current=buildMembershipCard(canvas,{...member,country,name_ar:'عضو جديد'},brand,'png');
    callbacks[0](new Blob(['old card'],{type:'image/png'}));
    await oldRejected;
    assert.deepEqual([canvas.width,canvas.height],[1200,756]);
    callbacks[1](new Blob(['new card'],{type:'image/png'}));
    assert.equal(await (await current).text(),'new card');

    const failed=buildMembershipCard(canvas,member,brand,'png');
    const failedRejected=assert.rejects(failed,/png_unavailable/);
    renderMembershipCard(canvas,{...member,country},brand);
    callbacks[2](null);
    await failedRejected;
    assert.deepEqual([canvas.width,canvas.height],[1200,756]);
  }
});
test('failed new render invalidates older pending export without restoring old card',async()=>{
  const {canvas}=fake();
  let finish:any;
  canvas.toBlob=(cb:any)=>{finish=cb};
  const pending=buildMembershipCard(canvas,member,brand,'png');
  const rejected=assert.rejects(pending,/card_superseded/);
  assert.throws(()=>renderMembershipCard(canvas,{...member,name_ar:''},brand),/invalid_card_data/);
  finish(new Blob(['old'],{type:'image/png'}));
  await rejected;
  assert.deepEqual([canvas.width,canvas.height],[0,0]);
});

test('card renderer and export enforce the original annual term, including leap dates and database bounds',async()=>{
 for(const dates of [
  {joined_on:'2026-12-05',expires_on:'2027-12-04'},
  {joined_on:'2024-02-29',expires_on:'2025-02-27'},
  {joined_on:'2096-02-29',expires_on:'2097-02-27'},
  {joined_on:'9999-01-01',expires_on:'9999-12-31'}
 ]){
  const {canvas}=fake();
  renderMembershipCard(canvas,member,brand);
  let exports=0;canvas.toBlob=()=>{exports++};
  for(const status of ['active','expiring','expired','suspended']){
   const invalid={...member,...dates,status};
   assert.throws(()=>renderMembershipCard(canvas,invalid,brand),/invalid_card_data/);
   await assert.rejects(buildMembershipCard(canvas,invalid,brand,'png'),/invalid_card_data/);
   await assert.rejects(buildMembershipCard(canvas,invalid,brand,'pdf'),/invalid_card_data/);
   assert.deepEqual([canvas.width,canvas.height,exports],[0,0,0]);
  }
 }
 for(const dates of [
  {joined_on:'2026-12-05',expires_on:'2027-12-05'},
  {joined_on:'2024-02-29',expires_on:'2025-02-28'},
  {joined_on:'2096-02-29',expires_on:'2097-02-28'},
  {joined_on:'2000-02-29',expires_on:'2001-03-01'},
  {joined_on:'2024-02-29',expires_on:'2028-02-29'},
  {joined_on:'9998-12-31',expires_on:'9999-12-31'}
 ]){
  const {canvas}=fake();
  assert.equal(renderMembershipCard(canvas,{...member,...dates},brand),canvas);
  assert.equal((await buildMembershipCard(canvas,{...member,...dates},brand,'png')).type,'image/png');
 }
});


test('card rejects malformed Unicode names and deprecated bidi controls before rendering or export',async()=>{
 const invalid=['محمد\uD800','محمد\uDC00','محمد\uFDD0','محمد\uFFFF','محمد\u{1FFFE}',
  'محمد\u206Aأحمد','John\u206FSmith'];
 for(const country of ['SA','EG','SD','SO','DJ','KM']){
  for(const name of invalid){
   for(const field of ['name_ar','name_en']){
    const {canvas,calls}=fake();let exports=0;canvas.toBlob=()=>{exports++};
    const payload={...member,country,[field]:name};
    assert.throws(()=>renderMembershipCard(canvas,payload,brand),/invalid_card_data/);
    await assert.rejects(buildMembershipCard(canvas,payload,brand,'png'),/invalid_card_data/);
    await assert.rejects(buildMembershipCard(canvas,payload,brand,'pdf'),/invalid_card_data/);
    assert.deepEqual([canvas.width,canvas.height,calls.length,exports],[0,0,0,0]);
   }
  }
  for(const names of [{name_ar:'مُحَمَّد أحمد',name_en:'José'},{name_ar:'علی\u200cرضا',name_en:'Jean-Luc'},
   {name_ar:'𠮷田',name_en:'Li Ming'}]){
   const {canvas,calls}=fake();
   assert.equal(renderMembershipCard(canvas,{...member,country,...names},brand),canvas);
   assert.ok(calls.some(a=>a[0]==='text'&&a[1]===names.name_ar));
   assert.ok(calls.some(a=>a[0]==='text'&&a[1]===names.name_en));
  }
 }
});

test('card rejects embedded invisible formatting without breaking script joining and glyph variants',async()=>{
 const invalid=['محمد\u00adأحمد','محمد\u200bأحمد','محمد\u2060أحمد','محمد\ufeffأحمد','محمد\u3164أحمد',
  'John\u034fSmith','John\u{e0061}Smith','John\u2061Smith'];
 for(const country of ['SA','EG','SD','SO','DJ','KM']){
  for(const name of invalid)for(const field of ['name_ar','name_en']){
   const {canvas,calls}=fake();let exports=0;canvas.toBlob=()=>{exports++};
   const payload={...member,country,[field]:name};
   assert.throws(()=>renderMembershipCard(canvas,payload,brand),/invalid_card_data/);
   await assert.rejects(buildMembershipCard(canvas,payload,brand,'png'),/invalid_card_data/);
   await assert.rejects(buildMembershipCard(canvas,payload,brand,'pdf'),/invalid_card_data/);
   assert.deepEqual([canvas.width,canvas.height,calls.length,exports],[0,0,0,0]);
  }
  for(const names of [{name_ar:'مُحَمَّد أحمد',name_en:'José'},{name_ar:'علی\u200cرضا',name_en:'Jean-Luc'},
   {name_ar:'محمد\u200dأحمد',name_en:'𠮷田'},{name_ar:'李\u{e0100}明',name_en:'ᠪ\u180bᠠ'}]){
   const {canvas,calls}=fake();
   assert.equal(renderMembershipCard(canvas,{...member,country,...names},brand),canvas);
   assert.ok(calls.some(a=>a[0]==='text'&&a[1]===names.name_ar));
   assert.ok(calls.some(a=>a[0]==='text'&&a[1]===names.name_en));
  }
 }
});
