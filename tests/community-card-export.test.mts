import test from 'node:test';
import assert from 'node:assert/strict';
import {inflateSync} from 'node:zlib';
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

test('lossless compact PDF preserves all full-size card pixels and correct offsets',async()=>{
  const w=1200,h=756,rgba=new Uint8ClampedArray(w*h*4).fill(255);
  // Synthetic checkerboard at QR module scale, not a real member or token.
  for(let y=308;y<602;y++)for(let x=38;x<332;x++)
    if((Math.floor(x/6)+Math.floor(y/6))%2===0)rgba.set([0,0,0,255],(y*w+x)*4);
  rgba.set([0,100,200,128],0);
  const canvas={width:w,height:h,getContext:()=>({getImageData:()=>({data:rgba})})};
  const original=cardPdf(w,h,rgba),compact=await exportCard(canvas,'pdf');
  async function image(blob:Blob){
    const bytes=Buffer.from(await blob.arrayBuffer()),text=bytes.toString('latin1');
    const start=text.indexOf('4 0 obj\n'),end=text.indexOf('stream\n',start);
    const dict=text.slice(start,end),len=Number(/\/Length (\d+)/.exec(dict)![1]);
    const data=bytes.subarray(end+7,end+7+len);
    const offset=Number(/startxref\n(\d+)/.exec(text)![1]);
    assert.equal(text.slice(offset,offset+4),'xref');
    const entries=text.slice(offset).split('\n').slice(3,8);
    for(let i=0;i<5;i++){
      const p=Number(entries[i].slice(0,10));
      assert.equal(text.slice(p,p+7),(i+1)+' 0 obj');
    }
    return {dict,data};
  }
  const raw=await image(original),packed=await image(compact);
  assert.match(packed.dict,/\/Filter \/FlateDecode/);
  assert.deepEqual(inflateSync(packed.data),raw.data);
  assert.ok(compact.size<original.size*0.1);
});
test('missing or failed browser compression preserves the original lossless PDF',async()=>{
  const original=globalThis.CompressionStream;
  const w=40,h=20,rgba=new Uint8ClampedArray(w*h*4).fill(255);
  const canvas={width:w,height:h,getContext:()=>({getImageData:()=>({data:rgba})})};
  const expected=await cardPdf(w,h,rgba).arrayBuffer();
  try{
    for(const replacement of [undefined,class {constructor(){throw Error('unavailable')}}]){
      (globalThis as any).CompressionStream=replacement;
      assert.deepEqual(await (await exportCard(canvas,'pdf')).arrayBuffer(),expected);
    }
  }finally{globalThis.CompressionStream=original;}
});
test('small PDFs retain their original representation',async()=>{
  const rgba=new Uint8ClampedArray(8);
  const canvas={width:2,height:1,getContext:()=>({getImageData:()=>({data:rgba})})};
  assert.deepEqual(await (await exportCard(canvas,'pdf')).arrayBuffer(),await cardPdf(2,1,rgba).arrayBuffer());
});
