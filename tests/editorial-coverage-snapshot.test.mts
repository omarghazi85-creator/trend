import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {buildEditorialCoverageSnapshot} from '../src/editorial-coverage-snapshot.mts';
import {planWordPressCoverageMerge} from '../src/editorial-coverage-merge.mts';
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
 // Checked evidence that contradicts the country encoded in the URL now
 // quarantines that detail; the snapshot must not resurrect the valid row.
 assert.deepEqual(buildEditorialCoverageSnapshot({...s,details:[{...s.details[0],country:'eg'},...s.details]}).blocks,[]);
});
test('snapshot and WordPress handoff quarantine conflicting checked detail aliases across six countries',()=>{
 const script=fileURLToPath(new URL('../scripts/editorial-coverage-snapshot.mts',import.meta.url));
 for(const c of ['sa','eg','sd','so','dj','km']){
  const s=sample(c),good=s.details[0],alias=good.url.replace('/?','?');
  const wrong={...good,url:alias,country:c==='eg'?'sa':'eg'};
  const prohibited={...good,url:alias,title:'onlyfans'};
  for(const bad of [wrong,prohibited]){
   for(const details of [[good,bad],[bad,good],[good,bad,good]]){
    assert.deepEqual(buildEditorialCoverageSnapshot({...s,details}).blocks,[]);
   }
  }
  assert.equal(buildEditorialCoverageSnapshot({...s,details:[good,{...wrong,checked:false}]}).blocks[0].country,c);
  const input={...s,details:[good,wrong],currentPages:[]};
  for(const flag of ['--wordpress-pages','--wordpress-merge']){
   const result=spawnSync(process.execPath,['--experimental-strip-types',script,flag],{input:JSON.stringify(input),encoding:'utf8',timeout:5000});
   assert.equal(result.status,0,result.stderr);
   const output=JSON.parse(result.stdout);
   assert.deepEqual(flag==='--wordpress-pages'?output.pages:output.updates,[]);
  }
  // A baseline for a quarantined page is no longer an exact match to the
  // candidate set; the merge must reject it rather than touch old metadata.
  const stale=spawnSync(process.execPath,['--experimental-strip-types',script,'--wordpress-merge'],{
   input:JSON.stringify({...input,currentPages:[{pageUrl:good.url.split('?')[0],metaValue:null}]}),encoding:'utf8',timeout:5000
  });
  assert.equal(stale.status,1,stale.stderr);
  assert.equal(stale.stdout,'');
 }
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

test('offline merge preserves untouched details and existing reviewed articles; retries are no-ops',()=>{
 const s=sample('sd'),pageUrl=focus('sd').split('?')[0];
 const oldArticle={url:root+'/archives/456',title:'تقرير سابق عن الأسواق'};
 const block={detailUrl:focus('sd'),detailTitle:s.details[0].title,country:'sd',articles:[oldArticle]};
 const untouched={...block,detailUrl:focus('sd').replace('b'.repeat(16),'a'.repeat(16))};
 const old=JSON.stringify({version:1,scope:'offline_reviewed_coverage_only',blocks:[block,untouched]});
 const script=fileURLToPath(new URL('../scripts/editorial-coverage-snapshot.mts',import.meta.url));
 const run=(metaValue:string|null)=>spawnSync(process.execPath,['--experimental-strip-types',script,'--wordpress-merge'],{input:JSON.stringify({...s,currentPages:[{pageUrl,metaValue}]}),encoding:'utf8',timeout:5000});
 const first=run(old);assert.equal(first.status,0,first.stderr);
 const plan=JSON.parse(first.stdout);assert.equal(plan.scope,'offline_wordpress_coverage_merge_only');
 assert.equal(plan.updates.length,1);assert.equal(plan.updates[0].expectedMetaValue,old);
 const next=JSON.parse(plan.updates[0].metaValue);
 assert.deepEqual(next.blocks,[{...block,articles:[oldArticle,{url:s.coverage[0].url,title:s.coverage[0].title}]},untouched]);
 const retry=run(plan.updates[0].metaValue);assert.equal(retry.status,0,retry.stderr);
 assert.deepEqual(JSON.parse(retry.stdout).updates,[]);
 const absent=run(null);assert.equal(absent.status,0,absent.stderr);
 assert.equal(JSON.parse(absent.stdout).updates[0].expectedMetaValue,null);
});
test('offline merge rejects missing baselines, conflicts, and over-capacity without emitting data',()=>{
 const s=sample('km'),pageUrl=focus('km').split('?')[0];
 const script=fileURLToPath(new URL('../scripts/editorial-coverage-snapshot.mts',import.meta.url));
 const block={detailUrl:focus('km'),detailTitle:s.details[0].title,country:'km',articles:[{url:s.coverage[0].url,title:s.coverage[0].title}]};
 const wrap=(blocks:unknown[])=>JSON.stringify({version:1,scope:'offline_reviewed_coverage_only',blocks});
 const entry=(metaValue:string|null)=>({pageUrl,metaValue});
 for(const currentPages of [undefined,[],[entry('')],[{pageUrl:focus('sd').split('?')[0],metaValue:null}],
 [entry(wrap([{...block,country:'sd'}]))],[entry(wrap([{...block,detailTitle:'عنوان مختلف'}]))],
 [entry(wrap([{...block,articles:[{...block.articles[0],title:'عنوان مختلف'}]}]))],
 [entry(wrap([{...block,articles:Array.from({length:5},(_,i)=>({url:root+'/archives/'+(200+i),title:'تقرير سابق'}))}]))],
 [entry(wrap([block,block]))],[entry(wrap([{...block,html:'private-test-marker'}]))]]){
  const bad=spawnSync(process.execPath,['--experimental-strip-types',script,'--wordpress-merge'],{input:JSON.stringify({...s,currentPages}),encoding:'utf8',timeout:5000});
  assert.equal(bad.status,1,bad.stderr);assert.equal(bad.stdout,'');assert.ok(!bad.stderr.includes('private-test-marker'));
 }
});

test('preflight accepts only the reviewed plan recomputed from fresh exact evidence and metadata',()=>{
 const s=sample('so'),pageUrl=focus('so').split('?')[0];
 const script=fileURLToPath(new URL('../scripts/editorial-coverage-snapshot.mts',import.meta.url));
 const run=(flag:string,input:unknown)=>spawnSync(process.execPath,['--experimental-strip-types',script,flag],{input:JSON.stringify(input),encoding:'utf8',timeout:5000});
 const input={...s,currentPages:[{pageUrl,metaValue:null}]};
 const planned=run('--wordpress-merge',input);assert.equal(planned.status,0,planned.stderr);
 const reviewedPlan=JSON.parse(planned.stdout);
 const valid=run('--wordpress-preflight',{...input,reviewedPlan});assert.equal(valid.status,0,valid.stderr);
 assert.deepEqual(JSON.parse(valid.stdout),{version:1,scope:'offline_wordpress_coverage_preflight_only',updates:reviewedPlan.updates});
 const unrelated={detailUrl:focus('so').replace('b'.repeat(16),'a'.repeat(16)),detailTitle:'الأسواق المحلية',country:'so',articles:[{url:root+'/archives/456',title:'تقرير سابق'}]};
 const changed=JSON.stringify({version:1,scope:'offline_reviewed_coverage_only',blocks:[unrelated]});
 const tampered=structuredClone(reviewedPlan);
 tampered.updates[0].metaValue=tampered.updates[0].metaValue.replace('/archives/123','/archives/999');
 for(const altered of [
  {...input}, {...input,reviewedPlan:tampered},
  {...input,reviewedPlan:{...reviewedPlan,updates:[]}},
  {...input,reviewedPlan,currentPages:[{pageUrl,metaValue:changed}]},
  {...input,reviewedPlan,coverage:[{...s.coverage[0],reviewed:false}]},
  {...input,reviewedPlan,coverage:[{...s.coverage[0],title:'عنوان صحفي آخر'}]}
 ]){
  const bad=run('--wordpress-preflight',altered);assert.equal(bad.status,1,bad.stderr);assert.equal(bad.stdout,'');
 }
});
test('merge plans enforce five changed archive pages, without discarding a sixth silently',()=>{
 const s=sample('sa');
 const countries=['sa','eg','sd','so','dj','km'];
 const details=countries.map(country=>({url:focus(country),title:'الأسواق المحلية',checked:true,country}));
 const input=(count:number)=>{
  const selected=details.slice(0,count);
  return {details:selected,coverage:[{...s.coverage[0],countries:countries.slice(0,count),hrefs:selected.map(d=>d.url),reviewedLinks:selected.map(d=>({detailUrl:d.url,country:d.country,topicMatch:true}))}],currentPages:selected.map(d=>({pageUrl:d.url.split('?')[0],metaValue:null as string|null}))};
 };
 const script=fileURLToPath(new URL('../scripts/editorial-coverage-snapshot.mts',import.meta.url));
 const run=(value:unknown)=>spawnSync(process.execPath,['--experimental-strip-types',script,'--wordpress-merge'],{input:JSON.stringify(value),encoding:'utf8',timeout:5000});
 const five=run(input(5));assert.equal(five.status,0,five.stderr);assert.equal(JSON.parse(five.stdout).updates.length,5);
 const six=run(input(6));assert.equal(six.status,1,six.stderr);assert.equal(six.stdout,'');
 const data=input(6);
 // A sixth page that is already current is not a sixth write.
 const single={...data,details:data.details.slice(5),currentPages:data.currentPages.slice(5),coverage:[{...data.coverage[0],countries:['km'],hrefs:[focus('km')],reviewedLinks:[{detailUrl:focus('km'),country:'km',topicMatch:true}]}]};
 const prior=run(single);assert.equal(prior.status,0,prior.stderr);
 data.currentPages[5]={pageUrl:data.currentPages[5].pageUrl,metaValue:JSON.parse(prior.stdout).updates[0].metaValue};
 const bounded=run(data);assert.equal(bounded.status,0,bounded.stderr);assert.equal(JSON.parse(bounded.stdout).updates.length,5);
});

test('merge preserves the original reviewed slash alias and prior articles across six countries',()=>{
 for(const c of ['sa','eg','sd','so','dj','km']){
  const s=sample(c),pageUrl=focus(c).split('?')[0];
  const alias=focus(c).replace('/?','?');
  const prior={detailUrl:alias,detailTitle:s.details[0].title,country:c,articles:[{url:root+'/archives/456',title:'تقرير سابق عن الأسواق'}]};
  const metaValue=JSON.stringify({version:1,scope:'offline_reviewed_coverage_only',blocks:[prior]});
  const script=fileURLToPath(new URL('../scripts/editorial-coverage-snapshot.mts',import.meta.url));
  const run=(input:unknown)=>spawnSync(process.execPath,['--experimental-strip-types',script,'--wordpress-merge'],{input:JSON.stringify(input),encoding:'utf8',timeout:5000});
  const first=run({...s,currentPages:[{pageUrl,metaValue}]});
  assert.equal(first.status,0,first.stderr);
  const plan=JSON.parse(first.stdout);
  assert.equal(plan.updates.length,1);
  assert.equal(plan.updates[0].expectedMetaValue,metaValue);
  assert.deepEqual(JSON.parse(plan.updates[0].metaValue).blocks,[{...prior,articles:[...prior.articles,{url:s.coverage[0].url,title:s.coverage[0].title}]}]);
  const retry=run({...s,currentPages:[{pageUrl,metaValue:plan.updates[0].metaValue}]});
  assert.equal(retry.status,0,retry.stderr);
  assert.deepEqual(JSON.parse(retry.stdout).updates,[]);
  const duplicate=JSON.stringify({version:1,scope:'offline_reviewed_coverage_only',blocks:[prior,{...prior,detailUrl:focus(c)}]});
  const conflict=run({...s,currentPages:[{pageUrl,metaValue:duplicate}]});
  assert.equal(conflict.status,1,conflict.stderr);
  assert.equal(conflict.stdout,'');
 }
});

test('full offline snapshot reports random-post anomalies without importing or guessing clean links',()=>{
 const script=fileURLToPath(new URL('../scripts/editorial-coverage-snapshot.mts',import.meta.url));
 for(const c of ['sa','eg','sd','so','dj','km']){
  const s=sample(c),url=focus(c),p=s.coverage[0];
  const variants=[url+'&random-post=1',url.replace('?','?random-post=1&')];
  const ordinary=root+'/archives/123?random-post=1';
  const hrefs=[...variants,variants[0],ordinary,'https://media.example.com/video'];
  const reviewedLinks=hrefs.map(detailUrl=>({detailUrl,country:c,topicMatch:true}));
  const input={...s,coverage:[{...p,hrefs,reviewedLinks}]};
  const diagnostic=[{articleUrl:p.url,detailUrls:variants}];
  const snapshot=buildEditorialCoverageSnapshot(input);
  assert.deepEqual(snapshot.randomPostDiagnostics,diagnostic);
  assert.deepEqual(snapshot.blocks,[]);
  const mixed={...s,coverage:[{...p,hrefs:[...hrefs,url],reviewedLinks:[...reviewedLinks,...p.reviewedLinks]}]};
  const out=buildEditorialCoverageSnapshot(mixed);
  assert.deepEqual(out.randomPostDiagnostics,diagnostic);
  assert.deepEqual(out.blocks,buildEditorialCoverageSnapshot(s).blocks);
  assert.equal(buildEditorialCoverageSnapshot(s).randomPostDiagnostics,undefined);
  const run=(value:unknown,...args:string[])=>spawnSync(process.execPath,['--experimental-strip-types',script,...args],{
   input:JSON.stringify(value),encoding:'utf8',timeout:5000
  });
  const full=run(input);assert.equal(full.status,0,full.stderr);
  assert.deepEqual(JSON.parse(full.stdout),snapshot);
  const candidate=run(mixed,'--wordpress-pages');assert.equal(candidate.status,0,candidate.stderr);
  const pages=JSON.parse(candidate.stdout);
  assert.equal(pages.pages.length,1);
  assert.ok(!candidate.stdout.includes('random-post'));
  assert.deepEqual(JSON.parse(pages.pages[0].metaValue).blocks.map((b:{detailUrl:string})=>b.detailUrl),[url]);
  const rejected=run(input,'--wordpress-pages');assert.equal(rejected.status,0,rejected.stderr);
  assert.deepEqual(JSON.parse(rejected.stdout).pages,[]);
 }
});

test('offline merge matches the writer limit of five new article-detail relationships per archive page',()=>{
 const script=fileURLToPath(new URL('../scripts/editorial-coverage-snapshot.mts',import.meta.url));
 const run=(input:unknown)=>spawnSync(process.execPath,['--experimental-strip-types',script,'--wordpress-merge'],{
  input:JSON.stringify(input),encoding:'utf8',timeout:5000
 });
 for(const c of ['sa','eg','sd','so','dj','km']){
  const s=sample(c), pageUrl=focus(c).split('?')[0];
  const details=Array.from({length:6},(_,i)=>({...s.details[0],url:pageUrl+'?atn_item='+(i+1).toString(16).padStart(16,'0')}));
  const article=s.coverage[0];
  const wrap=(blocks:unknown[])=>JSON.stringify({version:1,scope:'offline_reviewed_coverage_only',blocks});
  const block=(d:typeof details[number],a={url:article.url,title:article.title})=>({detailUrl:d.url,detailTitle:d.title,country:c,articles:[a]});
  const input=(count:number,metaValue:string|null,second=false)=>{
   const selected=details.slice(0,count);
   const first={...article,hrefs:selected.map(d=>d.url),reviewedLinks:selected.map(d=>({detailUrl:d.url,country:c,topicMatch:true}))};
   const extra={...article,url:root+'/archives/456',title:'تقرير مستقل عن الأسواق',
    hrefs:[selected[0].url],reviewedLinks:[{detailUrl:selected[0].url,country:c,topicMatch:true}]};
   return {details:selected,coverage:second?[first,extra]:[first],currentPages:[{pageUrl,metaValue}]};
  };
  const five=run(input(5,null));assert.equal(five.status,0,five.stderr);
  assert.equal(JSON.parse(JSON.parse(five.stdout).updates[0].metaValue).blocks.length,5);
  const six=run(input(6,null));assert.equal(six.status,1,six.stderr);assert.equal(six.stdout,'');
  const mixed=run(input(5,null,true));assert.equal(mixed.status,1,mixed.stderr);assert.equal(mixed.stdout,'');
  const existing=wrap([block(details[0])]);
  const allowed=run(input(6,existing));assert.equal(allowed.status,0,allowed.stderr);
  const plan=JSON.parse(allowed.stdout);
  assert.equal(JSON.parse(plan.updates[0].metaValue).blocks.length,6);
  const retry=run(input(6,plan.updates[0].metaValue));assert.equal(retry.status,0,retry.stderr);
  assert.deepEqual(JSON.parse(retry.stdout).updates,[]);
  const mixedExisting=run(input(6,existing,true));assert.equal(mixedExisting.status,1,mixedExisting.stderr);
  assert.equal(mixedExisting.stdout,'');
  // Appending to an existing block also consumes the same per-page budget.
  const priorDifferent=wrap([block(details[0],{url:root+'/archives/789',title:'تقرير سابق عن الأسواق'})]);
  const appendFive=run(input(5,priorDifferent));assert.equal(appendFive.status,0,appendFive.stderr);
  assert.equal(JSON.parse(JSON.parse(appendFive.stdout).updates[0].metaValue).blocks[0].articles.length,2);
  const appendSix=run(input(6,priorDifferent));assert.equal(appendSix.status,1,appendSix.stderr);
  assert.equal(appendSix.stdout,'');
 }
});

test('offline merge preserves prior article key order for the strict PHP writer',()=>{
 const script=fileURLToPath(new URL('../scripts/editorial-coverage-snapshot.mts',import.meta.url));
 const writer=fileURLToPath(new URL('../editorial/coverage-write.php',import.meta.url));
 for(const c of ['sa','eg','sd','so','dj','km']){
  const s=sample(c),pageUrl=focus(c).split('?')[0];
  // Valid JSON authored by another producer may have title before url.
  const prior={title:'تقرير سابق عن الأسواق',url:root+'/archives/456'};
  const block={detailUrl:focus(c),detailTitle:s.details[0].title,country:c,articles:[prior]};
  const untouched={...block,detailUrl:focus(c).replace('b'.repeat(16),'a'.repeat(16))};
  const old=JSON.stringify({version:1,scope:'offline_reviewed_coverage_only',blocks:[block,untouched]});
  const run=(metaValue:string)=>spawnSync(process.execPath,['--experimental-strip-types',script,'--wordpress-merge'],{
   input:JSON.stringify({...s,currentPages:[{pageUrl,metaValue}]}),encoding:'utf8',timeout:5000
  });
  const first=run(old);assert.equal(first.status,0,first.stderr);
  const update=JSON.parse(first.stdout).updates[0];
  assert.equal(update.expectedMetaValue,old);
  const next=JSON.parse(update.metaValue);
  assert.deepEqual(Object.keys(next.blocks[0].articles[0]),['title','url']);
  assert.deepEqual(Object.keys(next.blocks[1].articles[0]),['title','url']);
  assert.deepEqual(next.blocks[0].articles,[prior,{url:s.coverage[0].url,title:s.coverage[0].title}]);
  // Execute the actual PHP writer's read-only preview, without WordPress,
  // database writes or network. Stub only its separate title-policy check.
  const php=spawnSync('php',['-r',
   'function atn_lightview_archive_title_allowed($s){return true;} require $argv[1]; $d=json_decode(stream_get_contents(STDIN),true,16,JSON_THROW_ON_ERROR); echo json_encode(ATN_Reviewed_Coverage_Write::reviewPreview($d["page"],$d["old"],$d["next"])["count"]);',writer
  ],{input:JSON.stringify({page:pageUrl,old,next:update.metaValue}),encoding:'utf8',timeout:5000});
  assert.ifError(php.error);assert.equal(php.status,0,php.stderr);assert.equal(JSON.parse(php.stdout),1);
  const retry=run(update.metaValue);assert.equal(retry.status,0,retry.stderr);
  assert.deepEqual(JSON.parse(retry.stdout).updates,[]);
 }
});


test('PHP preview rejects archive identities outside the offline merge grammar',()=>{
 const writer=fileURLToPath(new URL('../editorial/coverage-write.php',import.meta.url));
 const php=(page:string,detailUrl=page+'?atn_item='+'b'.repeat(16))=>{
  const country=page.split('/').filter(Boolean).at(-1)!.slice(0,2);
  const next=JSON.stringify({version:1,scope:'offline_reviewed_coverage_only',blocks:[{
   detailUrl,detailTitle:'الأسواق المحلية',country,articles:[{url:root+'/archives/123',title:'تقرير عن الأسواق'}]
  }]});
  return spawnSync('php',['-r',
   'function atn_lightview_archive_title_allowed($s){return true;} require $argv[1]; $d=json_decode(stream_get_contents(STDIN),true,16,JSON_THROW_ON_ERROR); try {echo ATN_Reviewed_Coverage_Write::reviewPreview($d["page"],null,$d["next"])["count"];} catch (InvalidArgumentException $e) {echo "rejected";}',writer
  ],{input:JSON.stringify({page,next}),encoding:'utf8',timeout:5000});
 };
 for(const country of ['sa','eg','sd','so','dj','km']){
  for(const kind of ['search','music','week']){
   const page=root+'/trend-archive/'+country+'-'+kind+'-2026-12-06/';
   for(const detail of [page+'?atn_item='+'b'.repeat(16),page.slice(0,-1)+'?atn_item='+'b'.repeat(16)]){
    const ok=php(page,detail);assert.equal(ok.status,0,ok.stderr);assert.equal(ok.stdout,'1');
   }
  }
  for(const slug of [country+'-other-2026-12-06',country+'-search--2026',country+'-search-2026-',country+'-search-'+'x'.repeat(205)]){
   const bad=php(root+'/trend-archive/'+slug+'/');assert.equal(bad.status,0,bad.stderr);assert.equal(bad.stdout,'rejected');
  }
 }
 const bad=php(root+'/trend-archive/zz-search-2026-12-06/');assert.equal(bad.status,0,bad.stderr);assert.equal(bad.stdout,'rejected');
});


test('PHP coverage preview distinguishes JSON objects from lists before accepting metadata',()=>{
 const writer=fileURLToPath(new URL('../editorial/coverage-write.php',import.meta.url));
 const run=(page:string,old:string|null,next:string)=>spawnSync('php',['-r',
  'function atn_lightview_archive_title_allowed($s){return true;} require $argv[1]; $d=json_decode(stream_get_contents(STDIN),true,16,JSON_THROW_ON_ERROR); try {echo ATN_Reviewed_Coverage_Write::reviewPreview($d["page"],$d["old"],$d["next"])["count"];} catch (InvalidArgumentException $e) {echo "rejected";}',writer
 ],{input:JSON.stringify({page,old,next}),encoding:'utf8',timeout:5000});
 const wrap=(blocks:unknown)=>JSON.stringify({version:1,scope:'offline_reviewed_coverage_only',blocks});
 for(const country of ['sa','eg','sd','so','dj','km']){
  const page=focus(country).split('?')[0];
  const article={title:'تقرير عن الأسواق',url:root+'/archives/123'};
  const block={detailUrl:focus(country),detailTitle:'الأسواق المحلية',country,articles:[article]};
  const valid=wrap([block]);
  const malformed=[wrap({}),wrap({'0':block}),wrap([{...block,articles:{'0':article}}])];
  for(const bad of malformed){
   for(const [old,next] of [[null,bad],[bad,valid]] as const){
    const result=run(page,old,next);assert.ifError(result.error);assert.equal(result.status,0,result.stderr);assert.equal(result.stdout,'rejected');
   }
  }
  for(const [old,next,count] of [[null,valid,'1'],[wrap([]),valid,'1'],[valid,valid,'0'],[null,wrap([]),'0']] as const){
   const result=run(page,old,next);assert.ifError(result.error);assert.equal(result.status,0,result.stderr);assert.equal(result.stdout,count);
  }
 }
});


test('offline coverage rejects duplicate decoded evidence and metadata keys before producing a review plan',()=>{
 const script=fileURLToPath(new URL('../scripts/editorial-coverage-snapshot.mts',import.meta.url));
 const run=(raw:string,...args:string[])=>spawnSync(process.execPath,['--experimental-strip-types',script,...args],{
  input:raw,encoding:'utf8',timeout:5000
 });
 for(const c of ['sa','eg','sd','so','dj','km']){
  const s=sample(c),pageUrl=focus(c).split('?')[0];
  const prior={url:root+'/archives/456',title:'تقرير سابق عن الأسواق'};
  const block={detailUrl:focus(c),detailTitle:s.details[0].title,country:c,articles:[prior]};
  const old=JSON.stringify({version:1,scope:'offline_reviewed_coverage_only',blocks:[block]});
  const input=JSON.stringify({...s,currentPages:[{pageUrl,metaValue:old}]});
  const good=run(input,'--wordpress-merge');assert.equal(good.status,0,good.stderr);
  const plan=JSON.parse(good.stdout);assert.equal(plan.updates.length,1);
  const preflight=JSON.stringify({...JSON.parse(input),reviewedPlan:plan});
  assert.equal(run(preflight,'--wordpress-preflight').status,0);
  const ambiguous=[
   input.replace('"coverage":','"coverage":[],"coverage":'),
   input.replace('"reviewed":true','"reviewed":false,"rev\\u0069ewed":true'),
   input.replace('"topicMatch":true','"topicMatch":false,"topicMatch":true'),
   input.replace('"checked":true','"checked":false,"checked":true')
  ];
  for(const raw of ambiguous){
   assert.notEqual(raw,input);
   assert.doesNotThrow(()=>JSON.parse(raw));
   for(const flag of ['--wordpress-pages','--wordpress-merge']){
    const bad=run(raw,flag);assert.equal(bad.status,1,bad.stderr);assert.equal(bad.stdout,'');
   }
  }
  for(const metaValue of [
   old.replace('"blocks":','"blocks":[],"blocks":'),
   old.replace('"country":','"country":"zz","co\\u0075ntry":'),
   old.replace('"url":','"url":"https://arabiatrend.com/archives/999","url":')
  ]){
   assert.notEqual(metaValue,old);assert.doesNotThrow(()=>JSON.parse(metaValue));
   const bad=run(JSON.stringify({...s,currentPages:[{pageUrl,metaValue}]}),'--wordpress-merge');
   assert.equal(bad.status,1,bad.stderr);assert.equal(bad.stdout,'');
  }
  const duplicatePlan=preflight.replace('"reviewedPlan":','"reviewedPlan":null,"reviewedPlan":');
  const bad=run(duplicatePlan,'--wordpress-preflight');assert.equal(bad.status,1,bad.stderr);assert.equal(bad.stdout,'');
 }
});


test('unverified detail diagnostics stay offline and never enter WordPress candidates',()=>{
 const script=fileURLToPath(new URL('../scripts/editorial-coverage-snapshot.mts',import.meta.url));
 for(const c of ['sa','eg','sd','so','dj','km']){
  const s=sample(c),p=s.coverage[0],missing=focus(c).replace('b'.repeat(16),'d'.repeat(16));
  const input={...s,coverage:[{...p,hrefs:[...p.hrefs,missing]}]};
  const out=buildEditorialCoverageSnapshot(input);
  assert.deepEqual(out.blocks,buildEditorialCoverageSnapshot(s).blocks);
  assert.deepEqual(out.unverifiedDetailDiagnostics,[{articleUrl:p.url,details:[{detailUrl:missing,reason:'missing_checked_detail'}]}]);
  const run=(flag:string)=>spawnSync(process.execPath,['--experimental-strip-types',script,flag],{input:JSON.stringify(input),encoding:'utf8',timeout:5000});
  const result=run('--wordpress-pages');assert.equal(result.status,0,result.stderr);
  const output=JSON.parse(result.stdout);
  assert.equal(output.unverifiedDetailDiagnostics,undefined);
  assert.ok(!result.stdout.includes(missing));
 }
});


test('offline merge rejects control characters and bidi overrides in both prior and incoming labels',()=>{
 for(const c of ['sa','eg','sd','so','dj','km']){
  const pageUrl=focus(c).split('?')[0];
  const wrap=(blocks:unknown[])=>JSON.stringify({version:1,scope:'offline_reviewed_coverage_only',blocks});
  const block={detailUrl:focus(c),detailTitle:'الأسواق المحلية',country:c,articles:[{url:root+'/archives/123',title:'تقرير عن الأسواق'}]};
  const pages=(b:typeof block)=>[{pageUrl,metaKey:'_atn_reviewed_coverage_v1',metaValue:wrap([b])}];
  const current=(metaValue:string|null)=>[{pageUrl,metaValue}];
  for(const char of ['\u0000','\t','\n','\r','\u007f','\u0085','\u202a','\u202b','\u202c','\u202d','\u202e']){
   for(const bad of [{...block,detailTitle:'الأسواق'+char+' المحلية'},
    {...block,articles:[{...block.articles[0],title:'تقرير'+char+' عن الأسواق'}]}]){
    assert.throws(()=>planWordPressCoverageMerge(pages(bad),current(null)),/wordpress_coverage_merge_conflict/);
    assert.throws(()=>planWordPressCoverageMerge(pages(block),current(wrap([bad]))),/wordpress_coverage_merge_conflict/);
   }
  }
  for(const good of ['الأسواق المحلية','Économie locale ٢٠٢٦','الأسواق\u200f المحلية']){
   const valid={...block,detailTitle:good,articles:[{...block.articles[0],title:good}]};
   const plan=planWordPressCoverageMerge(pages(valid),current(null));
   assert.equal(plan.updates.length,1);
   assert.deepEqual(JSON.parse(plan.updates[0].metaValue).blocks,[valid]);
   assert.deepEqual(planWordPressCoverageMerge(pages(valid),current(plan.updates[0].metaValue)).updates,[]);
  }
 }
});


test('PHP reviewed coverage enforces the same UTF-16 title budget as the offline planner',()=>{
 const writer=fileURLToPath(new URL('../editorial/coverage-write.php',import.meta.url));
 const run=(page:string,old:string|null,next:string)=>spawnSync('php',['-r',
  'function atn_lightview_archive_title_allowed($s){return true;} require $argv[1]; $d=json_decode(stream_get_contents(STDIN),true,16,JSON_THROW_ON_ERROR); try {echo ATN_Reviewed_Coverage_Write::reviewPreview($d["page"],$d["old"],$d["next"])["count"];} catch (InvalidArgumentException $e) {echo "rejected";}',writer
 ],{input:JSON.stringify({page,old,next}),encoding:'utf8',timeout:5000});
 const wrap=(blocks:unknown[])=>JSON.stringify({version:1,scope:'offline_reviewed_coverage_only',blocks});
 for(const country of ['sa','eg','sd','so','dj','km']){
  const page=focus(country).split('?')[0];
  const block={detailUrl:focus(country),detailTitle:'الأسواق المحلية',country,articles:[{url:root+'/archives/123',title:'تقرير عن الأسواق'}]};
  for(const [label,allowed] of [
   ['a'.repeat(240),true],['a'.repeat(241),false],
   ['س'.repeat(240),true],['س'.repeat(241),false],
   ['é'.repeat(240),true],['é'.repeat(241),false],
   ['س'.repeat(238)+'😀',true],['س'.repeat(239)+'😀',false],
   ['😀'.repeat(120),true],['😀'.repeat(121),false]
  ] as const){
   for(const candidate of [{...block,detailTitle:label},{...block,articles:[{...block.articles[0],title:label}]}]){
    const value=wrap([candidate]);
    for(const [prior,count] of [[null,'1'],[value,'0']] as const){
     const result=run(page,prior,value);
     assert.ifError(result.error);assert.equal(result.status,0,result.stderr);
     assert.equal(result.stdout,allowed?count:'rejected');
    }
   }
  }
 }
});


test('PHP reviewed coverage rejects duplicate decoded keys in prior and proposed metadata',()=>{
 const writer=fileURLToPath(new URL('../editorial/coverage-write.php',import.meta.url));
 const run=(page:string,old:string|null,next:string)=>spawnSync('php',['-r',
  'function atn_lightview_archive_title_allowed($s){return true;} require $argv[1]; $d=json_decode(stream_get_contents(STDIN),true,16,JSON_THROW_ON_ERROR); try {echo ATN_Reviewed_Coverage_Write::reviewPreview($d["page"],$d["old"],$d["next"])["count"];} catch (InvalidArgumentException $e) {echo "rejected";}',writer
 ],{input:JSON.stringify({page,old,next}),encoding:'utf8',timeout:5000});
 for(const country of ['sa','eg','sd','so','dj','km']){
  const page=focus(country).split('?')[0];
  const good=JSON.stringify({version:1,scope:'offline_reviewed_coverage_only',blocks:[{
   detailUrl:focus(country),detailTitle:'الأسواق المحلية',country,articles:[
    {url:root+'/archives/123',title:'تقرير "version":2 عن الأسواق'},
    {url:root+'/archives/124',title:'تقرير ثان'}
   ]
  }]});
  const bad=[
   good.replace('"version":1','"version":2,"version":1'),
   good.replace('"version":1','"version":2,"v\\u0065rsion":1'),
   good.replace('"scope":','"scope":"wrong","scope":'),
   good.replace('"country":','"country":"xx","country":'),
   good.replace('"detailTitle":','"detailTitle":"wrong","detailTitle":'),
   good.replace('"articles":','"articles":[],"articles":'),
   good.replace('"url":','"url":"https://example.org","\\u0075rl":'),
   good.replace('"title":','"title":"wrong","title":'),
   good.replace('"blocks":','"blocks":[],"blocks":')
  ];
  for(const raw of bad){
   assert.notEqual(raw,good);
   // Each attack still parses to the same object if duplicates are ignored.
   assert.deepEqual(JSON.parse(raw),JSON.parse(good));
   for(const [prior,candidate] of [[null,raw],[raw,good],[good,raw]] as const){
    const result=run(page,prior,candidate);
    assert.ifError(result.error);assert.equal(result.status,0,result.stderr);assert.equal(result.stdout,'rejected');
   }
  }
  // An escaped key without a duplicate, repeated names in independent
  // article objects, and key-like content inside a quoted value are valid.
  for(const valid of [good,good.replace('"version":','"v\\u0065rsion":')]){
   for(const [prior,count] of [[null,'2'],[valid,'0']] as const){
    const result=run(page,prior,valid);
    assert.ifError(result.error);assert.equal(result.status,0,result.stderr);assert.equal(result.stdout,count);
   }
  }
 }
});

test('offline merge rejects incomplete candidate sets and never proposes empty metadata writes',()=>{
 for(const c of ['sa','eg','sd','so','dj','km']){
  const pageUrl=focus(c).split('?')[0];
  const wrap=(blocks:unknown[])=>JSON.stringify({version:1,scope:'offline_reviewed_coverage_only',blocks});
  const empty={pageUrl,metaKey:'_atn_reviewed_coverage_v1',metaValue:wrap([])};
  const baseline=[{pageUrl,metaValue:null}];
  assert.deepEqual(planWordPressCoverageMerge([empty],baseline).updates,[]);
  const sparse=Array<typeof empty>(1);
  assert.throws(()=>planWordPressCoverageMerge(sparse,baseline),/wordpress_coverage_merge_conflict/);
  const block={detailUrl:focus(c),detailTitle:'الأسواق المحلية',country:c,articles:[{url:root+'/archives/123',title:'تقرير الأسواق'}]};
  const candidate={...empty,metaValue:wrap([block])};
  const plan=planWordPressCoverageMerge([candidate],baseline);
  assert.equal(plan.updates.length,1);
  assert.deepEqual(planWordPressCoverageMerge([empty],[{pageUrl,metaValue:plan.updates[0].metaValue}]).updates,[]);
  assert.deepEqual(planWordPressCoverageMerge([candidate],[{pageUrl,metaValue:plan.updates[0].metaValue}]).updates,[]);
 }
});

test('offline merge caps distinct new articles across archive pages, preserves aliases and prior metadata',()=>{
 const countries=['sa','eg','sd','so','dj','km'];
 const makeArticle=(id:number)=>({url:root+'/archives/'+id,title:'تقرير الأسواق '+id});
 const wrap=(blocks:unknown[])=>JSON.stringify({version:1,scope:'offline_reviewed_coverage_only',blocks});
 const candidate=(country:string,articles:ReturnType<typeof makeArticle>[])=>({
  pageUrl:focus(country).split('?')[0],metaKey:'_atn_reviewed_coverage_v1',
  metaValue:wrap([{detailUrl:focus(country),detailTitle:'الأسواق المحلية',country,articles}])
 });
 for(const [i,country] of countries.entries()){
  const other=countries[(i+1)%countries.length];
  const first=candidate(country,[101,102,103].map(makeArticle));
  const baseline=[{pageUrl:first.pageUrl,metaValue:null},{pageUrl:focus(other).split('?')[0],metaValue:null}];
  const five=candidate(other,[104,105].map(makeArticle));
  const six=candidate(other,[104,105,106].map(makeArticle));
  assert.equal(planWordPressCoverageMerge([first,five],baseline).updates.length,2);
  for(const pages of [[first,six],[six,first]]){
   assert.throws(()=>planWordPressCoverageMerge(pages,baseline),/wordpress_coverage_merge_conflict/);
  }
  const shared=makeArticle(103);
  const alias=candidate(other,[{...shared,url:shared.url+'/'},makeArticle(104),makeArticle(105)]);
  assert.equal(planWordPressCoverageMerge([first,alias],baseline).updates.length,2);
  const conflict=candidate(other,[{...shared,url:shared.url+'/',title:'عنوان مختلف'},makeArticle(104)]);
  assert.throws(()=>planWordPressCoverageMerge([first,conflict],baseline),/wordpress_coverage_merge_conflict/);
  // Existing reviewed articles outside the budget are not deleted or counted
  // as new work, and an unchanged six-article historical plan is a no-op.
  const historical=[{pageUrl:first.pageUrl,metaValue:first.metaValue},{pageUrl:six.pageUrl,metaValue:six.metaValue}];
  assert.deepEqual(planWordPressCoverageMerge([first,six],historical).updates,[]);
  assert.equal(planWordPressCoverageMerge([first,six],[historical[0],baseline[1]]).updates.length,1);
 }
});
