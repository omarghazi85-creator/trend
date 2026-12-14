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
    {...base,extra:{'xhtml:poster':'https://example.com/poster.jpg','@_svg:style':'fill: red','xhtml:formaction':'https://example.com/form'}},
    {...base,extra:{'xhtml:srcset':'https://example.com/image.jpg 1x, https://example.com/image2.jpg 2x','svg:background':'https://example.com/market.jpg'}},
    {...base,extra:{metadata:{svgposter:'market illustration',xhtmlstyle:'editorial style'}}},
    {...base,description:'<svg:path fill="url(#paint)" stroke="red"/> تقرير الأسواق'},
    {...base,extra:{'svg:fill':'url(#paint)','@_svg:marker-end':'url(#arrow)'}},
    {...base,extra:{'svg:path':{_attributes:{fill:'red',filter:'url(#shadow)'}}}},
    {...base,extra:{metadata:{filter:'weekly report',stroke:'market illustration'}}},
    {...base,extra:{html:{style:'color: red;'}}},
    {...base,extra:{'html:style':'content: "Market {report}"; color: red'}},
    {...base,extra:{svg:{g:{_attributes:{style:'fill: red; stroke: blue'}}}}},
   ];
   const invalid=[
    {...base,description:'<svg:animate/> تقرير الأسواق'},
    {...base,description:'<svg:script>market report</svg:script> تقرير الأسواق'},
    {...base,description:'<xhtml:iframe src="https://example.com/frame"/> تقرير الأسواق'},
    {...base,description:'<html:style>p { color: red; }</html:style> تقرير الأسواق'},
    {...base,extra:{'svg:animateTransform':'ready'}},
    {...base,extra:{'svg:style':'p { color: red; }'}},
    {...base,extra:{'html:style':'p { color: red; }'}},
    {...base,extra:{html:{style:'p { color: red; }'}}},
    {...base,extra:{svg:{style:'p { color: red; }'}}},
    {...base,extra:{html:{div:{style:'@import "https://example.com/other.css";'}}}},
    {...base,extra:{'@_style':'color: red; /* note */ @import "https://example.com/other.css";'}},
    {...base,description:'<div style="p { color: red; }">تقرير الأسواق</div>'},
    {...base,extra:{'xhtml:iframe':{src:'https://example.com/frame'}}},
    {...base,extra:{svg:{g:{discard:'ready'}}}},
    {...base,extra:{xhtml:{div:{script:'market report'}}}},
    {...base,extra:{'svg:onbegin':'ready'}},
    {...base,extra:{'@_xhtml:onbeforetoggle':'ready'}},
    {...base,extra:{'svg:path':{_attributes:{onbegin:'ready'}}}},
    {...base,extra:{'xhtml:div':{onbeforetoggle:'ready'}}},
    {...base,extra:{'xhtml:srcdoc':'Market report'}},
    {...base,extra:{'@svg:srcdoc':'Market report'}},
    {...base,extra:{'xhtml:poster':'/relative/poster.jpg'}},
    {...base,extra:{'xhtml:srcset':'https://example.com/image.jpg 1x, /relative/image.jpg 2x'}},
    {...base,extra:{'@_svg:style':7}},
    {...base,extra:{'xhtml:formaction':'/relative/form'}},
    {...base,extra:{'svg:background':'/relative/background.jpg'}},
    {...base,extra:{'xhtml:ping':'/relative/ping'}},
    {...base,extra:{'@_xhtml:cite':'/relative/cite'}},
    {...base,description:'<svg:path filter="url(data:text/plain,blocked)"/> تقرير الأسواق'},
    {...base,description:'<svg:path svg:marker-end="url(data:text/plain,blocked)"/> تقرير الأسواق'},
    {...base,extra:{'svg:fill':'url(data:text/plain,blocked)'}},
    {...base,extra:{'@_svg:clip-path':'url(data:text/plain,blocked)'}},
    {...base,extra:{'svg:path':{_attributes:{filter:'url(data:text/plain,blocked)'}}}},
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
