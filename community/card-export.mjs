// Development-only, client-side export of an already rendered membership card.
// No network, storage, automatic downloads or server-side PDF generator.
const encoder = new TextEncoder();
const ascii = value => encoder.encode(value);
const MAX_PIXELS = 2000000;
function dimensions(width,height) {
  if (!Number.isInteger(width) || !Number.isInteger(height) ||
      height < 1 || width <= height || width * height > MAX_PIXELS) {
    throw new RangeError('invalid_card_dimensions');
  }
}

// Lossless RGB PDF image; flatten transparent pixels onto white.
// Physical card width is 85.6 mm. Height preserves the actual canvas aspect.
export function cardPdf(width,height,rgba) {
  dimensions(width,height);
  if (!(rgba instanceof Uint8ClampedArray) || rgba.length !== width*height*4) {
    throw new TypeError('invalid_card_pixels');
  }
  const rgb = new Uint8Array(width*height*3);
  for(let i=0,j=0;i<rgba.length;i+=4,j+=3) {
    const a=rgba[i+3];
    for(let k=0;k<3;k++) rgb[j+k]=Math.round((rgba[i+k]*a+255*(255-a))/255);
  }
  const w=(85.6*72/25.4).toFixed(4);
  const h=(Number(w)*height/width).toFixed(4);
  const commands=ascii('q\n'+w+' 0 0 '+h+' 0 0 cm\n/Im0 Do\nQ\n');
  const parts=[];
  let length=0;
  const add = value => {
    const bytes=typeof value==='string'?ascii(value):value;
    parts.push(bytes); length+=bytes.byteLength;
  };
  add('%PDF-1.4\n');
  add(new Uint8Array([37,226,227,207,211,10]));
  const offsets=[0];
  const object=(id,...body)=>{
    offsets[id]=length; add(id+' 0 obj\n');
    body.forEach(add); add('\nendobj\n');
  };
  object(1,'<< /Type /Catalog /Pages 2 0 R >>');
  object(2,'<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  object(3,'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 '+w+' '+h+'] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>');
  object(4,'<< /Type /XObject /Subtype /Image /Width '+width+' /Height '+height+' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Interpolate false /Length '+rgb.length+' >>\nstream\n',rgb,'\nendstream');
  object(5,'<< /Length '+commands.length+' >>\nstream\n',commands,'endstream');
  const xref=length;
  add('xref\n0 6\n0000000000 65535 f \n');
  for(let i=1;i<=5;i++) add(String(offsets[i]).padStart(10,'0')+' 00000 n \n');
  add('trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF\n');
  return new Blob(parts,{type:'application/pdf'});
}

// Caller invokes only after the approved card and its QR are rendered.
// Canvas origin-taint or unavailable encoders fail without a partial download.
export async function exportCard(canvas,format) {
  if(format!=='png' && format!=='pdf') throw new TypeError('invalid_card_format');
  dimensions(canvas.width,canvas.height);
  if(format==='pdf') {
    const ctx=canvas.getContext('2d');
    if(!ctx) throw new Error('canvas_unavailable');
    const {data}=ctx.getImageData(0,0,canvas.width,canvas.height);
    return cardPdf(canvas.width,canvas.height,data);
  }
  return new Promise((resolve,reject)=>{
    canvas.toBlob(blob=>{
      if(!blob || blob.type!=='image/png' || blob.size===0) reject(new Error('png_unavailable'));
      else resolve(blob);
    },'image/png');
  });
}
