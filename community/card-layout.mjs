// Isolated, development-only card renderer. No fetch, DOM insertion, downloads,
// storage or fallback logo. The approved page must supply the official,
// already loaded same-origin brand image and approved brand color.
import {cardQrMatrix} from './card-qr.mjs';
import {exportCard} from './card-export.mjs';
import {validCountry} from './countries.mjs';
import {validMembershipNumber} from './membership-number.mjs';

const levels=Object.freeze({reader:'قارئ',participant:'مشارك',contributor:'مساهم',distinguished:'مساهم متميز',honorary:'شرفي'});
const statuses=Object.freeze({active:'سارية',expiring:'قاربت على الانتهاء',expired:'منتهية',suspended:'معلقة'});
const origin='https://arabiatrend.com';
const width=1200, height=756;
const validDate=s=>{
  if(typeof s!=='string'||!/^[1-9]\d{3}-\d{2}-\d{2}$/.test(s)) return false;
  const d=new Date(s+'T00:00:00Z');
  return Number.isFinite(d.valueOf())&&d.toISOString().slice(0,10)===s;
};
// Match the minimum original annual term enforced by the server and owner
// client. The card renderer is also callable independently of the dashboard.
function hasMinimumTerm(joined,expires){
  if(!validDate(joined)||!validDate(expires))return false;
  const [year,month,day]=joined.split('-').map(Number);
  const nextYear=year+1;
  if(nextYear>9999)return false;
  const leap=nextYear%4===0&&(nextYear%100!==0||nextYear%400===0);
  const nextDay=month===2&&day===29&&!leap?28:day;
  const minimum=[String(nextYear),String(month).padStart(2,'0'),String(nextDay).padStart(2,'0')].join('-');
  return expires>=minimum;
}
const validName=s=>typeof s==='string'&&s.trim()===s&&s.length>0&&s.length<=100&&
  !/[\x00-\x1f\x7f-\x9f\u061c\u200e\u200f\u2028-\u202e\u2066-\u206f]|\p{Cs}|\p{Noncharacter_Code_Point}/u.test(s)&&
  // Reject hidden formatting within otherwise visible names, while preserving
  // script joining controls and legitimate Unicode glyph variation selectors.
  !/\p{Default_Ignorable_Code_Point}/u.test(s.replace(/[\u200c\u200d]|\p{Variation_Selector}/gu,''))&&
  // Reject malformed UTF-16, Unicode noncharacters and deprecated bidi controls.
  // A name must contain a visible Unicode letter; zero-width characters,
  // punctuation, isolated marks and numeric IDs cannot stand in for a name.
  // Preserve legitimate Arabic/Persian joining and combining characters.
  /(?!\p{Default_Ignorable_Code_Point})\p{L}/u.test(s);

function imageSize(image){
  let url;
  try{url=new URL(image?.currentSrc||image?.src,origin);}catch{throw new TypeError('invalid_card_image');}
  const w=image?.naturalWidth,h=image?.naturalHeight;
  if(url.origin!==origin||url.protocol!=='https:'||url.username||url.password||
      !image?.complete||!Number.isInteger(w)||!Number.isInteger(h)||w<1||h<1||
      w>8192||h>8192) throw new TypeError('invalid_card_image');
  return [w,h];
}
function fitImage(ctx,image,size,x,y,w,h){
  const scale=Math.min(w/size[0],h/size[1]);
  const iw=size[0]*scale,ih=size[1]*scale;
  ctx.drawImage(image,x+(w-iw)/2,y+(h-ih)/2,iw,ih);
}
function line(ctx,value,x,y,max,preferred,min,dir='rtl',weight=500){
  ctx.direction=dir;
  ctx.textAlign=dir==='rtl'?'right':'left';
  let n=preferred;
  for(;n>=min;n-=1){
    ctx.font=weight+' '+n+'px system-ui, Tahoma, Arial, sans-serif';
    if(ctx.measureText(value).width<=max){ctx.fillText(value,x,y);return;}
  }
  throw new RangeError('card_text_does_not_fit');
}

// A reusable canvas can still hold a previous member's QR or a partially
// rendered card after a failure. Reset its backing bitmap on every error;
// do not let an invalid render be mistaken for the last successful card.
function discardCard(canvas){
  if(canvas && (canvas.width!==0||canvas.height!==0)){
    canvas.width=0;
    canvas.height=0;
  }
}
// Each render or export owns a distinct generation of the reusable canvas.
// An older asynchronous PNG callback must neither return a superseded card
// nor clear the bitmap of a newer member when its encoder fails.
const cardGeneration=new WeakMap();
function beginCard(canvas){
  const generation={};
  cardGeneration.set(canvas,generation);
  return generation;
}
export function renderMembershipCard(canvas,member,brand){
  const generation=beginCard(canvas);
  try{return drawMembershipCard(canvas,member,brand);}
  catch(error){if(cardGeneration.get(canvas)===generation)discardCard(canvas);throw error;}
}
function drawMembershipCard(canvas,member,{logo,accent,photo=null}={}){
  if(!member||!validName(member.name_ar)||
     (member.name_en!=null&&member.name_en!==''&&!validName(member.name_en))||
     !validMembershipNumber(member.number)||
     !validCountry(member.country)||
     typeof member.level!=='string'||typeof member.status!=='string'||
     !Object.hasOwn(levels,member.level)||!Object.hasOwn(statuses,member.status)||
     !hasMinimumTerm(member.joined_on,member.expires_on)||
     typeof accent!=='string'||!/^#[0-9a-f]{6}$/i.test(accent)) throw new TypeError('invalid_card_data');
  const logoSize=imageSize(logo);
  const photoSize=photo?imageSize(photo):null;
  const matrix=cardQrMatrix(member.verification_token);
  // The browser's local display-name lookup never calls an external service.
  let country;
  try{country=new Intl.DisplayNames(['ar'],{type:'region',fallback:'none'}).of(member.country);}
  catch{throw new TypeError('invalid_card_country');}
  if(!country)throw new TypeError('invalid_card_country');
  canvas.width=width;canvas.height=height;
  const ctx=canvas.getContext('2d');
  if(!ctx)throw new Error('canvas_unavailable');
  ctx.fillStyle='#fff';ctx.fillRect(0,0,width,height);
  ctx.fillStyle=accent;ctx.fillRect(0,0,width,16);ctx.fillRect(0,height-16,width,16);
  fitImage(ctx,logo,logoSize,760,38,390,120);
  ctx.fillStyle='#202020';
  line(ctx,'الجيل الجديد للصحافة الرقمية',1144,187,650,30,22);
  line(ctx,'بطاقة عضوية مجتمع الترند العربي',1144,250,1080,42,28,'rtl',700);
  if(photo)fitImage(ctx,photo,photoSize,50,55,176,176);
  line(ctx,member.name_ar,1144,318,785,51,22,'rtl',700);
  if(member.name_en)line(ctx,member.name_en,360,363,784,32,19,'ltr');
  line(ctx,'الدولة: '+country,1144,417,785,34,20);
  line(ctx,'المستوى: '+levels[member.level]+'  |  الحالة: '+statuses[member.status],1144,469,785,32,20);
  line(ctx,'رقم العضوية: '+member.number,1144,521,785,32,20);
  line(ctx,'تاريخ الانضمام الأول: '+member.joined_on,1144,573,785,30,20);
  line(ctx,'تاريخ الانتهاء: '+member.expires_on,1144,625,785,30,20);
  // Integer-pixel QR with four modules of white quiet zone on every side.
  const scale=6, qx=38,qy=308,side=(matrix.length+8)*scale;
  ctx.fillStyle='#fff';ctx.fillRect(qx,qy,side,side);
  ctx.fillStyle='#000';
  matrix.forEach((row,y)=>row.forEach((dark,x)=>{
    if(dark)ctx.fillRect(qx+(x+4)*scale,qy+(y+4)*scale,scale,scale);
  }));
  line(ctx,'امسح الرمز للتحقق',qx+side,638,side,26,18);
  line(ctx,'arabiatrend.com',50,698,294,28,20,'ltr',700);
  line(ctx,'العضوية لا تمثل اعتمادًا صحفيًا رسميًا',1144,698,785,28,20);
  return canvas;
}

// Export only following a successful render; a failed or tainted image
// never yields a partial card file. No automatic download or persistence.
export async function buildMembershipCard(canvas,member,brand,format){
  const generation=beginCard(canvas);
  try{
    if(format!=='png'&&format!=='pdf')throw new TypeError('invalid_card_format');
    drawMembershipCard(canvas,member,brand);
    const blob=await exportCard(canvas,format);
    if(cardGeneration.get(canvas)!==generation)throw new Error('card_superseded');
    return blob;
  }catch(error){
    if(cardGeneration.get(canvas)===generation)discardCard(canvas);
    throw error;
  }
}
