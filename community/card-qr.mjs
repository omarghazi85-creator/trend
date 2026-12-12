import {cardVerificationUrl} from './card-verification-page.mjs';

// Fixed QR Model 2 version 6-L, byte mode. The only input is the canonical
// 112-byte verification URL; no external encoder, image service or storage.
export function cardQrMatrix(token) {
  const url = cardVerificationUrl(token);
  const size = 41;
  if (url.length !== 112 || /[^\x00-\x7f]/.test(url)) throw new Error('unexpected_qr_payload');
  const bits = [];
  const append = (value, count) => {
    for (let i = count - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  };
  append(4, 4); append(url.length, 8);
  for (const c of url) append(c.charCodeAt(0), 8);
  append(0, 4);
  while (bits.length % 8) bits.push(0);
  const data = [];
  for (let i = 0; i < bits.length; i += 8) data.push(bits.slice(i, i + 8).reduce((a,b) => a*2+b, 0));
  for (let i = 0; data.length < 136; i++) data.push(i % 2 ? 17 : 236);
  // Two blocks, 68 data and 18 Reed-Solomon check codewords each.
  const multiply = (a,b) => {
    let out = 0;
    while (b) { if (b & 1) out ^= a; b >>>= 1; a = (a << 1) ^ ((a & 128) ? 0x11d : 0); }
    return out;
  };
  let generator = [1], root = 1;
  for (let i = 0; i < 18; i++) {
    const next = Array(generator.length + 1).fill(0);
    generator.forEach((v,j) => { next[j] ^= v; next[j+1] ^= multiply(v,root); });
    generator = next; root = multiply(root,2);
  }
  const blocks = [data.slice(0,68),data.slice(68)];
  const checks = blocks.map(block => {
    const rem = block.concat(Array(18).fill(0));
    for (let i = 0; i < 68; i++) {
      const factor = rem[i];
      generator.forEach((v,j) => { rem[i+j] ^= multiply(v,factor); });
    }
    return rem.slice(68);
  });
  const words = [];
  for (const group of [blocks,checks]) for (let i = 0; i < group[0].length; i++) for (const block of group) words.push(block[i]);
  const grid = Array.from({length:size}, () => Array(size).fill(null));
  const put = (x,y,v) => { if (x >= 0 && x < size && y >= 0 && y < size) grid[y][x] = +v; };
  for (let i = 0; i < size; i++) { put(6,i,i%2===0); put(i,6,i%2===0); }
  for (const [cx,cy] of [[3,3],[size-4,3],[3,size-4]]) {
    for (let dy=-4;dy<=4;dy++) for (let dx=-4;dx<=4;dx++) {
      const d = Math.max(Math.abs(dx),Math.abs(dy)); put(cx+dx,cy+dy,d!==2 && d!==4);
    }
  }
  for (let dy=-2;dy<=2;dy++) for (let dx=-2;dx<=2;dx++) put(34+dx,34+dy,Math.max(Math.abs(dx),Math.abs(dy))!==1);
  // Format word for correction level L and mask 0, including BCH and XOR.
  const format = 0x77c4;
  const bit = i => (format >>> i) & 1;
  for(let i=0;i<=5;i++) put(8,i,bit(i));
  put(8,7,bit(6)); put(8,8,bit(7)); put(7,8,bit(8));
  for(let i=9;i<15;i++) put(14-i,8,bit(i));
  for(let i=0;i<8;i++) put(size-1-i,8,bit(i));
  for(let i=8;i<15;i++) put(8,size-15+i,bit(i));
  put(8,size-8,1);
  let index=0, up=true;
  for (let right=size-1;right>=1;right-=2) {
    if(right===6) right--;
    for(let v=0;v<size;v++) {
      const y=up ? size-1-v : v;
      for(let x=right;x>=right-1;x--) if(grid[y][x]===null) {
        const b=index<words.length*8 ? (words[index>>>3] >>> (7-(index&7))) & 1 : 0;
        grid[y][x]=b ^ +((x+y)%2===0); index++;
      }
    }
    up=!up;
  }
  if(index!==words.length*8+7) throw new Error('invalid_qr_layout');
  return grid;
}

// Canvas rendering is synchronous and local; retain the required four-module
// white quiet zone and integer pixel scaling. Never include token in DOM text.
export function drawCardQr(canvas, token, scale=5) {
  try {
    if(!Number.isInteger(scale) || scale<2 || scale>20) throw new RangeError('invalid_qr_scale');
    const matrix=cardQrMatrix(token);
    const side=(matrix.length+8)*scale;
    canvas.width=side; canvas.height=side;
    const ctx=canvas.getContext('2d');
    if(!ctx) throw new Error('canvas_unavailable');
    ctx.fillStyle='#fff'; ctx.fillRect(0,0,side,side);
    ctx.fillStyle='#000';
    matrix.forEach((row,y)=>row.forEach((dark,x)=>{if(dark)ctx.fillRect((x+4)*scale,(y+4)*scale,scale,scale);}));
    return side;
  } catch(error) {
    // A failed standalone QR render must not leave an earlier member's
    // verification token or a partially painted symbol on the canvas.
    if(canvas && (canvas.width!==0 || canvas.height!==0)){
      canvas.width=0; canvas.height=0;
    }
    throw error;
  }
}
