import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {isEditorialObservationAllowed} from '../src/trend-policy.mts';
import {persistRawObservationBatch} from '../src/raw-observation-spool.mts';
import {replayRawObservationBatch} from '../src/raw-observation-replay.mts';

test('qualified SVG and XHTML active elements cannot reach raw storage or historical replay',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'atn-qualified-'));
 const day='2026-12-04';
 try{
  for(const country of ['sa','eg','sd','so','dj','km']){
   const base={country,term:'أخبار الأسواق المحلية',source:'google',observedAt:day+'T09:00:00Z',sourceUrl:'https://example.com/news',mediaUrl:'https://example.com/image.jpg'};
   const valid=[
    {...base,description:'<svg:path d="M0 0 L5 5"/> تقرير الأسواق'},
    {...base,description:'<xhtml:div>تقرير الأسواق</xhtml:div>'},
    {...base,extra:{svg:{g:'Market illustration'}}},
    {...base,extra:{'svg:animate':null}},
    {...base,extra:{metadata:{script:'market report',animate:'weekly review'}}},
    {...base,extra:{'svg:path':{_attributes:{d:'M0 0 L5 5'}}}},
    {...base,extra:{'xhtml:div':{title:'Market report'}}},
    {...base,extra:{'svg:onbegin':null,'xhtml:srcdoc':''}},
    {...base,extra:{metadata:{onbegin:'market opens',onbeforetoggle:'report'}}},
   ];
   const invalid=[
    {...base,description:'<svg:animate/> تقرير الأسواق'},
    {...base,description:'<svg:script>market report</svg:script> تقرير الأسواق'},
    {...base,description:'<xhtml:iframe src="https://example.com/frame"/> تقرير الأسواق'},
    {...base,description:'<html:style>p { color: red; }</html:style> تقرير الأسواق'},
    {...base,extra:{'svg:animateTransform':'ready'}},
    {...base,extra:{'svg:style':'p { color: red; }'}},
    {...base,extra:{'xhtml:iframe':{src:'https://example.com/frame'}}},
    {...base,extra:{svg:{g:{discard:'ready'}}}},
    {...base,extra:{xhtml:{div:{script:'market report'}}}},
    {...base,extra:{'svg:onbegin':'ready'}},
    {...base,extra:{'@_xhtml:onbeforetoggle':'ready'}},
    {...base,extra:{'svg:path':{_attributes:{onbegin:'ready'}}}},
    {...base,extra:{'xhtml:div':{onbeforetoggle:'ready'}}},
    {...base,extra:{'xhtml:srcdoc':'Market report'}},
    {...base,extra:{'@svg:srcdoc':'Market report'}},
   ];
   for(const item of valid)assert.equal(isEditorialObservationAllowed(item),true,country+' '+JSON.stringify(item));
   for(const item of invalid)assert.equal(isEditorialObservationAllowed(item),false,country+' '+JSON.stringify(item));
   const input=JSON.stringify({country,day,rows:[...valid,...invalid]});
   const stored=await persistRawObservationBatch(directory,input);
   assert.equal(stored.accepted,valid.length,country);
   assert.equal(stored.rejected,invalid.length,country);
   assert.equal(stored.storedRows,valid.length,country);
   const raw=JSON.parse(await readFile(stored.file!,'utf8'));
   assert.equal(raw.rows.length,valid.length,country);
   assert.ok(raw.rows.every((record:typeof base)=>isEditorialObservationAllowed(record)),country);
   const name=country+'-'+day+'-'+createHash('sha256').update(input).digest('hex')+'.json';
   const historical=join(directory,name);
   await writeFile(historical,input,{mode:0o600});
   const replay=await replayRawObservationBatch(directory,name);
   assert.equal(replay.accepted,valid.length,country);
   assert.equal(replay.rejected,invalid.length,country);
   assert.equal(await readFile(historical,'utf8'),input,country);
  }
 }finally{await rm(directory,{recursive:true,force:true});}
});
