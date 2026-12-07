import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {buildEditorialCoverageSnapshot} from '../src/editorial-coverage-snapshot.mts';
const root='https://arabiatrend.com';
const focus=(c:string)=>root+'/trend-archive/'+c+'-search-2026-12-06/?atn_item='+'b'.repeat(16);
const sample=(c='sd')=>({details:[{url:focus(c),title:'الأسواق المحلية',checked:true,country:c}],coverage:[{
 url:root+'/archives/123',title:'تقرير عن الأسواق',status:'publish',reviewed:true,
 hrefs:[focus(c),'https://media.example.com/video'],countries:[c],reviewedLinks:[{detailUrl:focus(c),country:c,topicMatch:true}]
}]});
test('exact reviewed detail, country and crawlable links across six countries',()=>{
 for(const c of ['sa','eg','sd','so','dj','km']){
  const out=buildEditorialCoverageSnapshot(sample(c));
  assert.equal(out.version,1);
  assert.equal(out.blocks.length,1);
  const b=out.blocks[0];
  assert.equal(b.detailUrl,focus(c));
  assert.equal(b.country,c);
  assert.equal(b.detailTitle,'الأسواق المحلية');
  assert.deepEqual(b.articles,[{url:root+'/archives/123',title:'تقرير عن الأسواق'}]);
  assert.ok(b.html.includes('<a href="'+root+'/archives/123">تقرير عن الأسواق</a>'));
  assert.ok(!b.html.includes('media.example.com'));
 }
});
test('wrong runtime types and oversized arrays rejected before rendering',()=>{
 const s=sample(),p=s.coverage[0];
 for(const bad of [null,[],{details:[],coverage:{}},{...s,details:Array(81).fill(s.details[0])},
  {...s,coverage:Array(6).fill(p)},...[
  {countries:'sd'},{reviewedLinks:{}},{hrefs:[42]},{hrefs:['x'.repeat(2049)]},
  {reviewed:'true'},{reviewedLinks:[{detailUrl:focus('sd'),country:'sd',topicMatch:'true'}]}
 ].map(extra=>({...s,coverage:[{...p,...extra}]}))]){
  assert.throws(()=>buildEditorialCoverageSnapshot(bad),/invalid_editorial_evidence/);
 }
});
test('wrong country, draft, missing link or ambiguous identity never yields HTML',()=>{
 const s=sample(),p=s.coverage[0];
 for(const extra of [{countries:['eg']},{hrefs:[]},{status:'draft'},{reviewed:false},
  {reviewedLinks:[{detailUrl:focus('sd'),country:'sd',topicMatch:false}]}]){
  assert.deepEqual(buildEditorialCoverageSnapshot({...s,coverage:[{...p,...extra}]}).blocks,[]);
 }
 assert.deepEqual(buildEditorialCoverageSnapshot({...s,details:[...s.details,{...s.details[0],title:'موضوع آخر'}]}).blocks,[]);
 assert.equal(buildEditorialCoverageSnapshot({...s,details:[{...s.details[0],country:'eg'},...s.details]}).blocks[0].country,'sd');
});
test('CLI accepts bounded JSON and emits no snapshot or private evidence on errors',()=>{
 const script=fileURLToPath(new URL('../scripts/editorial-coverage-snapshot.mts',import.meta.url));
 const run=(input:string)=>spawnSync(process.execPath,['--experimental-strip-types',script],{input,encoding:'utf8',timeout:5000});
 const valid=run(JSON.stringify(sample()));
 assert.equal(valid.status,0,valid.stderr);
 assert.deepEqual(JSON.parse(valid.stdout),buildEditorialCoverageSnapshot(sample()));
 for(const input of ['{broken',' '.repeat(1_500_001),JSON.stringify({details:[],coverage:[{secret:'private-test-marker'}]})]){
  const bad=run(input);
  assert.equal(bad.status,1,bad.stderr);
  assert.equal(bad.stdout,'');
  assert.ok(bad.stderr.includes('editorial_coverage_snapshot_rejected'));
  assert.ok(!bad.stderr.includes('private-test-marker'));
 }
});

test('WordPress handoff groups exact reviewed details by parent page without HTML or writes',()=>{
 const s=sample('sd'), second=focus('sd').replace('b'.repeat(16),'a'.repeat(16)).replace('/?','?');
 const other=focus('so'), native=root+'/arab-trends-now/?atn_topic='+'c'.repeat(64);
 const details=[...s.details,...[second,other,native].map((url,i)=>({url,title:'الأسواق المحلية',checked:true,country:i===1?'so':'sd'}))];
 const hrefs=details.map(d=>d.url);
 const coverage=[{...s.coverage[0],hrefs,countries:['sd','so'],reviewedLinks:details.map(d=>({detailUrl:d.url,country:d.country,topicMatch:true}))}];
 const script=fileURLToPath(new URL('../scripts/editorial-coverage-snapshot.mts',import.meta.url));
 const run=spawnSync(process.execPath,['--experimental-strip-types',script,'--wordpress-pages'],{input:JSON.stringify({details,coverage}),encoding:'utf8',timeout:5000});
 assert.equal(run.status,0,run.stderr);
 const result=JSON.parse(run.stdout);
 assert.equal(result.scope,'offline_wordpress_coverage_candidates_only');
 assert.equal(result.unsupportedDetails,1);
 assert.equal(result.pages.length,2);
 for(const page of result.pages){
  assert.equal(page.metaKey,'_atn_reviewed_coverage_v1');
  assert.ok(Buffer.byteLength(page.metaValue,'utf8')<=262144);
  const data=JSON.parse(page.metaValue);
  assert.equal(data.version,1);
  assert.equal(data.scope,'offline_reviewed_coverage_only');
  const expected=page.pageUrl.includes('/sd-')?[focus('sd'),second]:[other];
  assert.deepEqual(data.blocks.map((b:{detailUrl:string})=>b.detailUrl),expected);
  assert.ok(data.blocks.every((b:Record<string,unknown>)=>!('html' in b)));
 }
});
test('WordPress handoff emits empty candidates for missing reviews and rejects unknown flags',()=>{
 const s=sample('km'),script=fileURLToPath(new URL('../scripts/editorial-coverage-snapshot.mts',import.meta.url));
 const run=(flag:string)=>spawnSync(process.execPath,['--experimental-strip-types',script,flag],{input:JSON.stringify({...s,coverage:[{...s.coverage[0],reviewed:false}]}),encoding:'utf8',timeout:5000});
 const ok=run('--wordpress-pages');assert.equal(ok.status,0,ok.stderr);
 assert.deepEqual(JSON.parse(ok.stdout).pages,[]);
 const bad=run('--publish');assert.equal(bad.status,1,bad.stderr);assert.equal(bad.stdout,'');
});
