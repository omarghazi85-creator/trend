import test from 'node:test';
import assert from 'node:assert/strict';
import {cardPdf,exportCard} from '../community/card-export.mjs';

test('PDF keeps black and white QR pixels lossless, flattens alpha, and has correct byte offsets',async()=>{
  const pixels=new Uint8ClampedArray([0,0,0,255,255,255,255,255,0,0,0,0,0,0,0,128]);
  const blob=cardPdf(4,1,pixels);
  assert.equal(blob.type,'application/pdf');
  const bytes=Buffer.from(await blob.arrayBuffer());
  const text=bytes.toString('latin1');
  assert.ok(text.startsWith('%PDF-1.4\n'));
  assert.match(text,/\/Count 1/);
  assert.match(text,/\/Width 4 \/Height 1 \/ColorSpace \/DeviceRGB/);
  assert.match(text,/\/Interpolate false \/Length 12/);
  const begin=text.indexOf('stream\n')+7;
  assert.deepEqual([...bytes.subarray(begin,begin+12)],[0,0,0,255,255,255,255,255,255,127,127,127]);
  const offset=Number(/startxref\n(\d+)/.exec(text)![1]);
  assert.equal(text.slice(offset,offset+4),'xref');
  const entries=text.slice(offset).split('\n').slice(3,8);
  for(let i=0;i<5;i++) {
    const p=Number(entries[i].slice(0,10));
    assert.equal(text.slice(p,p+7),(i+1)+' 0 obj');
  }
  assert.ok(!text.includes('token='));
});
test('PNG and PDF exports use only the supplied canvas and enforce their MIME types',async()=>{
  const png=new Blob([new Uint8Array([137,80,78,71])],{type:'image/png'});
  const canvas={
    width:2,height:1,
    toBlob(cb:any,type:string){assert.equal(type,'image/png');cb(png)},
    getContext(type:string){assert.equal(type,'2d');return {getImageData(...a:number[]){assert.deepEqual(a,[0,0,2,1]);return {data:new Uint8ClampedArray(8)}}}}
  };
  assert.equal(await exportCard(canvas,'png'),png);
  assert.equal((await exportCard(canvas,'pdf')).type,'application/pdf');
  await assert.rejects(exportCard({...canvas,toBlob(cb:any){cb(null)}},'png'),/png_unavailable/);
  await assert.rejects(exportCard({...canvas,toBlob(cb:any){cb(new Blob(['x'],{type:'image/jpeg'}))}},'png'),/png_unavailable/);
  await assert.rejects(exportCard({...canvas,getContext(){return null}},'pdf'),/canvas_unavailable/);
  await assert.rejects(exportCard(canvas,'svg'),/invalid_card_format/);
});
test('export rejects excessive, nonhorizontal or malformed pixel data before allocation',async()=>{
  for(const [w,h] of [[0,1],[2,2],[1,2],[3000,1000],[2.5,1],[Infinity,1]]) {
    assert.throws(()=>cardPdf(w,h,new Uint8ClampedArray(0)),/invalid_card_dimensions/);
  }
  assert.throws(()=>cardPdf(2,1,new Uint8ClampedArray(7)),/invalid_card_pixels/);
  assert.throws(()=>cardPdf(2,1,new Uint8Array(8)),/invalid_card_pixels/);
  await assert.rejects(exportCard({width:3000,height:1000},'pdf'),/invalid_card_dimensions/);
});
