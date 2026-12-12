import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {cardQrMatrix,drawCardQr} from '../community/card-qr.mjs';

// Independent Python qrcode reference: version 6-L, byte mode, mask 0,
// no border. Synthetic tokens only; digest row-major ASCII bits.
const vectors = [
  ['b'.repeat(64),'7c6cd07a4dc1e754cfb6fdc1e2b6f5b9f3b12f0a44aa2310afd2be7a77096a38'],
  ['0123456789abcdef'.repeat(4),'8d87413ef3d09277e0a7ad04df3a38040a4396011ae13f792b4d64a5e3c9f8ab'],
  ['0'.repeat(64),'19166f3514d335879a534ee9b9981b5c42381862622e4ea7cb74e20e32e420be'],
];
test('QR matrix matches independent reference codewords, masking and layout',()=>{
  for(const [token,digest] of vectors){
    const m=cardQrMatrix(token);
    assert.equal(m.length,41);
    assert.ok(m.every(r=>r.length===41 && r.every(v=>v===0||v===1)));
    assert.equal(createHash('sha256').update(m.flat().join('')).digest('hex'),digest);
  }
});
test('QR rejects malformed tokens and URLs instead of encoding arbitrary data',()=>{
  for(const bad of ['',null,'A'.repeat(64),'a'.repeat(63),'https://example.com','b'.repeat(64)+'&x=1']) {
    assert.throws(()=>cardQrMatrix(bad),TypeError);
  }
});
test('canvas QR has a white four-module quiet zone and integer dark pixels',()=>{
  const calls=[];
  const ctx={fillStyle:'',fillRect(...rect){calls.push([this.fillStyle,...rect])}};
  const canvas={width:0,height:0,getContext(kind){assert.equal(kind,'2d');return ctx}};
  const token=vectors[0][0],scale=5,side=245;
  assert.equal(drawCardQr(canvas,token,scale),side);
  assert.equal(canvas.width,side);assert.equal(canvas.height,side);
  assert.deepEqual(calls[0],['#fff',0,0,side,side]);
  const expected=cardQrMatrix(token).flatMap((row,y)=>row.flatMap((v,x)=>v?[['#000',(x+4)*scale,(y+4)*scale,scale,scale]]:[]));
  assert.deepEqual(calls.slice(1),expected);
  for(const bad of [0,1,2.5,21,NaN]) assert.throws(()=>drawCardQr(canvas,token,bad),RangeError);
});

test('standalone QR clears the previous member or partial symbol on every failed render',()=>{
  let mode='ok', paints=0;
  const ctx={fillStyle:'',fillRect(){if(mode==='paint'&&++paints===2)throw new Error('paint_failed')}};
  const canvas={width:0,height:0,getContext(){return mode==='context'?null:ctx}};
  const token=vectors[0][0];
  for(const [kind,badToken,scale,error] of [
    ['ok','invalid',5,/invalid_verification_token/],
    ['ok',token,1,/invalid_qr_scale/],
    ['context',token,5,/canvas_unavailable/],
    ['paint',token,5,/paint_failed/],
  ] as const){
    mode='ok';assert.equal(drawCardQr(canvas,token),245);
    mode=kind;paints=0;
    assert.throws(()=>drawCardQr(canvas,badToken,scale),error);
    assert.equal(canvas.width,0);assert.equal(canvas.height,0);
  }
  mode='ok';assert.equal(drawCardQr(canvas,vectors[1][0]),245);
});
