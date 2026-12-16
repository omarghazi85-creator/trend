import test from 'node:test';
import assert from 'node:assert/strict';
import {filterTrendObservations,isEditorialSourceUrlAllowed} from '../src/trend-policy.mts';
import {validateCandidate} from '../src/core.mts';
import {makeTrendSnapshot,snapshotDigest} from '../src/trends.mts';

test('editorial source gate accepts safe HTTPS destinations and blocks prohibited domains and encoded paths',()=>{
 for(const url of [
  'https://trends.google.com/trends/explore?q=al-ahly',
  'https://www.example.com/articles/Essex-county?lang=en'
 ])assert.equal(isEditorialSourceUrlAllowed(url),true,url);
 for(const url of [
  'https://onlyfans.com/creator','https://pornhub.com/watch',
  'https://media.example/watch/%70orn','https://media.example/?q=only%46ans',
  'https://media.example/watch/p%2526%23111%3Brn',
  'https://media.example/watch/%25252570orn',
  'https://media.example/watch/%2500porn',
  'http://news.example/story','https://user:password@example.com/story',
  'https://news.example.com/with space',null
 ])assert.equal(isEditorialSourceUrlAllowed(url),false,String(url));
});

test('observation gate drops neutral titles linking to excluded sources',()=>{
 const items=[
  {title:'نتائج الدوري',url:'https://example.com/sports/league'},
  {title:'نتائج الدوري',url:'https://onlyfans.com/news'},
  {title:'الطقس اليوم',sourceUrl:'https://media.example/?q=OnlyFans'},
  {title:'الطقس اليوم',sourceUrl:'https://example.com/weather'}
 ];
 assert.deepEqual(filterTrendObservations(items),[items[0],items[3]]);
});

test('draft validation prevents prohibited source URL before any WordPress writes',()=>{
 const base={title:'ملخص تقني موثوق للقراءة',slug:'technology-news-2026',content:'هذا تقرير عربي موثوق ومراجع '.repeat(10)};
 assert.throws(()=>validateCandidate({...base,sourceUrl:'https://onlyfans.com/creator'}),/editorial_source_blocked/);
 assert.throws(()=>validateCandidate({...base,sourceUrl:'https://example.com/%70orn'}),/editorial_source_blocked/);
 assert.equal(validateCandidate({...base,sourceUrl:'https://example.com/sports'}).sourceUrl,'https://example.com/sports');
});

test('source exclusions occur before snapshot aggregation and digest while keeping a legitimate source',async()=>{
 const base={country:'sd',term:'الرياضة المحلية',source:'google',observedAt:'2026-11-21T11:00:00Z'};
 const disallowedDomain={...base,source:'youtube',sourceUrl:'https://onlyfans.com/creator'};
 const disallowedSource={...base,source:'pornhub'};
 const disallowedUrlAlias={...base,source:'news',url:'https://onlyfans.com/profile'};
 const disallowedDeepUrl={...base,source:'social',sourceUrl:'https://media.example/watch/%25252570orn'};
 const clean=makeTrendSnapshot('sd','2026-11-21',[base]);
 const mixed=makeTrendSnapshot('sd','2026-11-21',[disallowedDomain,disallowedSource,disallowedUrlAlias,disallowedDeepUrl,base]);
 assert.deepEqual(clean,mixed);
 assert.equal(await snapshotDigest(clean),await snapshotDigest(mixed));
 assert.deepEqual(mixed.terms[0].sources,['google']);
});
test('source URLs and pre-aggregation rows fail closed on percent-obfuscated prohibited labels',async()=>{
 for(const url of ['https://example.com/%70ornhub','https://example.com/only%252566ans'])
  assert.equal(isEditorialSourceUrlAllowed(url),false,url);
 const safe={country:'dj',term:'الطقس اليوم',source:'google',observedAt:'2026-11-21T11:00:00Z'};
 const excluded={...safe,sourceUrl:'https://media.example/only%252566ans'};
 const baseline=makeTrendSnapshot('dj','2026-11-21',[safe]);
 const guarded=makeTrendSnapshot('dj','2026-11-21',[safe,excluded]);
 assert.deepEqual(guarded,baseline);
 assert.equal(await snapshotDigest(guarded),await snapshotDigest(baseline));
});

test('WordPress draft preparation rejects excluded media destinations embedded in article HTML',()=>{
 const base={title:'تحليل موسع لأخبار التقنية العربية',slug:'regional-tech-review-2026',
  content:'هذا تقرير تحريري مفصل عن التطورات المهنية والتقنية '.repeat(10)};
 assert.doesNotThrow(()=>validateCandidate({...base,content:base.content+'<p><a href="https://example.com/news">المصدر</a></p>'}));
 assert.throws(()=>validateCandidate({...base,content:base.content+'<a href="https://onlyfans.com/creator">رابط المصدر</a>'}),/editorial_content_blocked/);
 assert.throws(()=>validateCandidate({...base,content:base.content+'<img src="https://pornhub.com/image.jpg">'}),/editorial_content_blocked/);
});

test('raw feed metadata cannot conceal prohibited content or media origins before admission',()=>{
 const safe=[
  {title:'ملخص السودان',description:'تقرير عن المناخ',mediaUrl:'https://example.com/sudan.jpg'},
  {title:'ملخص الصومال',excerpt:'الطقس المحلي'},
  {title:'ملخص جيبوتي',caption:'صورة أرشيفية'},
  {title:'ملخص جزر القمر',summary:'بيانات اقتصادية',link:'https://example.com/markets'}
 ];
 const rejected=[
  {...safe[0],description:'مصدر &#79;nlyFans'},
  {...safe[1],excerpt:'رابط إلى https://pornhub.com/creator'},
  {...safe[2],caption:'only%252566ans'},
  {...safe[3],summary:'خبر <a href="javascript:alert(1)">المصدر</a>'},
  {...safe[0],mediaUrl:'https://onlyfans.com/creator'},
  {...safe[3],link:'https://example.com/%70ornhub'},
  {...safe[2],originalUrl:'http://example.com/image'}
 ];
 const original=JSON.stringify([...safe,...rejected]);
 assert.deepEqual(filterTrendObservations([...safe,...rejected]),safe);
 assert.equal(JSON.stringify([...safe,...rejected]),original,'do not mutate upstream records');
});


test('separator-obfuscated source names are blocked in observations and URLs before six-country snapshots',async()=>{
 const countries=['sd','so','dj','km','sa','eg'];
 for(const country of countries){
  const safe={country,term:'مؤشرات الأسواق',source:'google',observedAt:'2026-11-23T06:00:00Z',
   sourceUrl:'https://example.com/markets',extra:{note:'التجارة المحلية'}};
  const excluded=[
   {...safe,provider:'Only-Fans'},
   {...safe,description:'إحالة إلى p.o.r.n.h.u.b'},
   {...safe,extra:{partner:'x_videos'}},
   {...safe,media:{caption:'x.n.x.x'}},
   {...safe,sourceUrl:'https://example.com/ref/only_fans'},
   {...safe,originalUrl:'https://example.com/links/x-hamster'},
   {...safe,summary:'red·tube'},
   {...safe,media:{link:{href:'https://example.com/y.o.u.p.o.r.n'}}}
  ];
  assert.deepEqual(filterTrendObservations([safe,...excluded]),[safe],country);
  const baseline=makeTrendSnapshot(country,'2026-11-23',[safe]);
  const filtered=makeTrendSnapshot(country,'2026-11-23',[...excluded,safe]);
  assert.deepEqual(filtered,baseline,country);
  assert.equal(await snapshotDigest(filtered),await snapshotDigest(baseline),country);
 }
 for(const url of ['https://example.com/ref/only.fans','https://example.com/p.o.r.n.h.u.b',
  'https://example.com/x_videos'])assert.equal(isEditorialSourceUrlAllowed(url),false,url);
 for(const url of ['https://example.com/fans','https://example.com/essex-county'])
  assert.equal(isEditorialSourceUrlAllowed(url),true,url);
});


test('named HTML5 entities in source links are rejected before six-country shadow snapshots',async()=>{
 const countries=['sa','eg','sd','so','dj','km'];
 for(const country of countries){
  const base={country,term:'أخبار الأسواق المحلية',source:'google',
   observedAt:'2026-11-23T07:00:00Z',sourceUrl:'https://example.com/economy'};
  const rejected=[
   {...base,sourceUrl:'https://example.com/ref/only&period;fans'},
   {...base,originalUrl:'https://example.com/ref/only&hyphen;fans'},
   {...base,caption:'تقرير <a href="javascript&colon;alert(1)">الرابط</a>'},
   {...base,extra:{sponsor:'p&period;o&period;r&period;n&period;h&period;u&period;b'}}
  ];
  assert.deepEqual(filterTrendObservations([base,...rejected]),[base],country);
  const expected=makeTrendSnapshot(country,'2026-11-23',[base]);
  const filtered=makeTrendSnapshot(country,'2026-11-23',[...rejected,base]);
  assert.deepEqual(filtered,expected,country);
  assert.equal(await snapshotDigest(filtered),await snapshotDigest(expected),country);
 }
 assert.equal(isEditorialSourceUrlAllowed('https://example.com/ref/only&period;fans'),false);
 assert.equal(isEditorialSourceUrlAllowed('https://example.com/ref/only&hyphen;fans'),false);
 assert.equal(isEditorialSourceUrlAllowed('https://example.com/economy'),true);
});

test('spaced excluded source names never enter six-country shadow snapshots or digests',async()=>{
 for(const country of ['sa','eg','sd','so','dj','km']){
  const safe={country,term:'مؤشرات الأسواق المحلية',source:'google',
   observedAt:'2026-11-23T08:00:00Z',sourceUrl:'https://example.com/markets'};
  const excluded=[
   {...safe,term:'p o r n h u b'},
   {...safe,description:'مروج o n l y f a n s'},
   {...safe,provider:'x v i d e o s'},
   {...safe,extra:{partner:'x h a m s t e r'}},
   {...safe,sourceUrl:'https://example.com/ref/p%20o%20r%20n%20h%20u%20b'},
   {...safe,media:{label:'r e d t u b e'}}
  ];
  assert.deepEqual(filterTrendObservations([...excluded,safe]),[safe],country);
  const baseline=makeTrendSnapshot(country,'2026-11-23',[safe]);
  const guarded=makeTrendSnapshot(country,'2026-11-23',[...excluded,safe]);
  assert.deepEqual(guarded,baseline,country);
  assert.equal(await snapshotDigest(guarded),await snapshotDigest(baseline),country);
 }
 for(const destination of [
  'https://example.com/ref/p%20o%20r%20n%20h%20u%20b',
  'https://example.com/ref/o%20n%20l%20y%20f%20a%20n%20s'
 ])assert.equal(isEditorialSourceUrlAllowed(destination),false,destination);
 for(const destination of ['https://example.com/markets','https://example.com/fans','https://example.com/sports'])
  assert.equal(isEditorialSourceUrlAllowed(destination),true,destination);
});

test('slash-separated HTML attributes and oversized tags cannot bypass admission for six countries',async()=>{
 for(const country of ['sa','eg','sd','so','dj','km']){
  const safe={country,term:'بيانات الأسواق العربية',source:'google',observedAt:'2026-11-23T08:00:00Z',
   sourceUrl:'https://example.com/markets',description:'خبر <a href="https://example.com/path/onload=ready">السوق</a>'};
  const unsafe=[
   {...safe,description:'خبر <svg/onload=alert(1)>بيانات</svg>'},
   {...safe,caption:'خبر <img/src="javascript:alert(1)">'},
   {...safe,content:'خبر <iframe/srcdoc="<script>alert(1)</script>"></iframe>'},
   {...safe,description:'خبر <a data-padding="'+ 'x'.repeat(4100) +'" onmouseover="alert(1)">السوق</a>'}
  ];
  assert.deepEqual(filterTrendObservations([...unsafe,safe]),[safe],country);
  const baseline=makeTrendSnapshot(country,'2026-11-23',[safe]);
  const guarded=makeTrendSnapshot(country,'2026-11-23',[...unsafe,safe]);
  assert.deepEqual(guarded,baseline,country);
  assert.equal(await snapshotDigest(guarded),await snapshotDigest(baseline),country);
 }
});

test('escaped Unicode aliases never enter six-country shadow snapshots',async()=>{
 const slash=String.fromCharCode(92);
 for(const country of ['sa','eg','sd','so','dj','km']){
  const safe={country,term:'أخبار الأسواق',source:'google',
   observedAt:'2026-11-23T09:00:00Z',sourceUrl:'https://example.com/market'};
  const unsafe=[
   {...safe,term:'only'+slash+'u0066ans'},
   {...safe,provider:'p'+slash+'x6frnhub'},
   {...safe,description:'p'+slash+'u006frnhub'},
   {...safe,sourceUrl:'https://example.com/ref/only%5Cu0066ans'},
   {...safe,extra:{publisher:'only'+slash+'u0066ans'}}
  ];
  assert.deepEqual(filterTrendObservations([safe,...unsafe]),[safe],country);
  const baseline=makeTrendSnapshot(country,'2026-11-23',[safe]);
  const filtered=makeTrendSnapshot(country,'2026-11-23',[...unsafe,safe]);
  assert.deepEqual(filtered,baseline,country);
  assert.equal(await snapshotDigest(filtered),await snapshotDigest(baseline),country);
 }
 assert.equal(isEditorialSourceUrlAllowed('https://example.com/ref/only%5Cu0066ans'),false);
 assert.equal(isEditorialSourceUrlAllowed('https://example.com/news'),true);
});


test('concealed destinations in arbitrary metadata never alter six-country shadow snapshots',async()=>{
 for(const country of ['sa','eg','sd','so','dj','km']){
  const base={country,term:'نتائج الأسواق المحلية',source:'google',
   observedAt:'2026-11-24T05:00:00Z',sourceUrl:'https://example.com/markets',
   extra:{destination:'https://example.com/economy',note:'البيانات: نمو 25%'}};
  const bad=[
   {...base,extra:{destination:' javascript:alert(1)'}},
   {...base,extra:{destination:'java&Tab;script:alert(1)'}},
   {...base,extra:{destination:'java%73cript%3Aalert(1)'}},
   {...base,extra:{destination:'\u200Bhttp://example.com/unsafe'}},
   {...base,extra:{destination:' https://example.com/markets'}},
   {...base,extra:{destination:'data&colon;text/plain,unsafe'}},
   {...base,extra:{destination:'\u0000https://example.com/markets'}},
   {...base,extra:{destination:'%2F%2Fexample.com/markets'}},
   {...base,sourceUrl:'\u0000https://example.com/markets'}
  ];
  assert.deepEqual(filterTrendObservations([...bad,base]),[base],country);
  const expected=makeTrendSnapshot(country,'2026-11-24',[base]);
  const actual=makeTrendSnapshot(country,'2026-11-24',[...bad,base]);
  assert.deepEqual(actual,expected,country);
  assert.equal(await snapshotDigest(actual),await snapshotDigest(expected),country);
 }
 assert.equal(isEditorialSourceUrlAllowed('\u0000https://example.com/markets'),false);
 assert.equal(isEditorialSourceUrlAllowed('https://example.com/markets'),true);
});


test('raw source paths cannot conceal excluded labels removed by URL normalization',async()=>{
 const rejected=[
  'https:example.com/news','https:///example.com/news',
  'https:\\example.com\\news','https://example.com\\news',
  'https://example.com/porn/../news',
  'https://example.com/%70orn/%2e%2e/news',
  'https://example.com/onlyfans/../news'
 ];
 for(const url of rejected)assert.equal(isEditorialSourceUrlAllowed(url),false,url);
 for(const url of ['https://example.com/news','HTTPS://example.com/news',
  'https://example.com/a/../news','https://example.com/news?q=%D8%A7%D9%84%D9%8A%D9%88%D9%85'])
  assert.equal(isEditorialSourceUrlAllowed(url),true,url);
 for(const country of ['sa','eg','sd','so','dj','km']){
  const base={country,term:'الأسواق المحلية',source:'google',
   observedAt:'2026-11-24T07:00:00Z',sourceUrl:'https://example.com/news'};
  const mixed=[...rejected.map(sourceUrl=>({...base,sourceUrl})),base];
  assert.deepEqual(filterTrendObservations(mixed),[base],country);
  assert.deepEqual(makeTrendSnapshot(country,'2026-11-24',mixed),
   makeTrendSnapshot(country,'2026-11-24',[base]),country);
 }
});


test('named invisible HTML entities cannot conceal excluded media sources before aggregation',()=>{
 const hidden=['only&ZeroWidthSpace;fans','porn&NegativeVeryThinSpace;hub',
  'only&InvisibleTimes;fans','porn&ApplyFunction;hub','only&#x2063;fans',
  'only\u2064fans','porn&amp;NegativeMediumSpace;hub'];
 for(const country of ['sa','eg','sd','so','dj','km']){
  const base={country,term:'الأسواق المحلية',source:'google',
   observedAt:'2026-11-24T08:00:00Z',sourceUrl:'https://example.com/news'};
  const mixed=[base,...hidden.flatMap(label=>[
   {...base,term:label},
   {...base,sourceUrl:'https://example.com/'+label},
   {...base,metadata:{caption:label}}
  ])];
  assert.deepEqual(filterTrendObservations(mixed),[base],country);
  assert.deepEqual(makeTrendSnapshot(country,'2026-11-24',mixed),
   makeTrendSnapshot(country,'2026-11-24',[base]),country);
 }
 const clean={title:'الأسواق&ZeroWidthSpace; المحلية',url:'https://example.com/news?a=1&amp;b=2'};
 assert.deepEqual(filterTrendObservations([clean]),[clean]);
});


test('complete numeric HTML references are screened without truncating zero-padded code points',()=>{
 const hidden=['only&#000000102;ans','p&#x00000006f;rnhub',
  'only&#0000000102;ans','porn&#x0000000200b;hub'];
 for(const country of ['sa','eg','sd','so','dj','km']){
  const base={country,term:'الأسواق المحلية',source:'google',
   observedAt:'2026-11-24T08:00:00Z',sourceUrl:'https://example.com/news'};
  const clean={...base,term:'السوق &#000000065; اليوم'};
  const bad=hidden.flatMap(label=>[
   {...base,term:label},
   {...base,sourceUrl:'https://example.com/'+label},
   {...base,metadata:{caption:label}}
  ]);
  assert.deepEqual(filterTrendObservations([base,clean,...bad]),[base,clean],country);
  assert.deepEqual(makeTrendSnapshot(country,'2026-11-24',[base,clean,...bad]),
   makeTrendSnapshot(country,'2026-11-24',[base,clean]),country);
 }
 for(const label of ['خبر &#999999999999999999999999;','خبر &#x110000;','خبر &#000000000;'])
  assert.deepEqual(filterTrendObservations([{title:label}]),[]);
});

test('supplementary and filler Unicode code points cannot conceal excluded source names',()=>{
 const hidden=[0xE0100,0xE007F,0x115F,0x3164,0x2065].map(point=>'only'+String.fromCodePoint(point)+'fans');
 for(const country of ['sa','eg','sd','so','dj','km']){
  const base={country,term:'الأسواق المحلية',source:'google',
   observedAt:'2026-11-24T10:00:00Z',sourceUrl:'https://example.com/news'};
  const safe={...base,term:'السوق'+String.fromCodePoint(0xE0100)+' المحلي'};
  const bad=hidden.flatMap(label=>[
   {...base,term:label},
   {...base,sourceUrl:'https://example.com/'+encodeURIComponent(label)},
   {...base,metadata:{caption:label}}
  ]);
  assert.deepEqual(filterTrendObservations([base,safe,...bad]),[base,safe],country);
  assert.deepEqual(makeTrendSnapshot(country,'2026-11-24',[base,safe,...bad]),
   makeTrendSnapshot(country,'2026-11-24',[base,safe]),country);
 }
});

test('invisible Unicode cannot hide unsafe destinations in markup or unknown feed metadata',()=>{
 const hidden=[0xE0100,0xE007F,0x2065,0xFE0F].map(point=>'java'+String.fromCodePoint(point)+'script:alert(1)');
 for(const country of ['sa','eg','sd','so','dj','km']){
  const base={country,term:'الأسواق المحلية',source:'google',
   observedAt:'2026-11-24T11:00:00Z',sourceUrl:'https://example.com/news'};
  const safe={...base,metadata:{caption:'مؤشر السوق'+String.fromCodePoint(0xE0100)}};
  const bad=hidden.flatMap(destination=>[
   {...base,description:'<a href="'+destination+'">خبر موثوق</a>'},
   {...base,description:'<img srcset="https://example.com/image.jpg 1x, '+destination+' 2x"> خبر موثوق'},
   {...base,metadata:{caption:destination}}
  ]);
  assert.deepEqual(filterTrendObservations([base,safe,...bad]),[base,safe],country);
  assert.deepEqual(makeTrendSnapshot(country,'2026-11-24',[base,safe,...bad]),
   makeTrendSnapshot(country,'2026-11-24',[base,safe]),country);
 }
});


test('encoded metadata destination keys cannot bypass scalar HTTPS checks across six countries',async()=>{
 const keys=['sourceU%72l','sourceU&#114;l','sourceU\\u0072l','sourceU\u200Brl',
  'sourceＵＲＬ','sourceU&ZeroWidthSpace;rl','mediaH%72ef','imageS\u2060rc',
  'canonicalU\uFE0Fri','perma%6cink','source url','sourceUrl '];
 const values=['/relative/story','news/story',42,['/relative/story'],{label:'Local news'}];
 for(const country of ['sa','eg','sd','so','dj','km']){
  const base={country,term:'الأسواق المحلية',source:'google',observedAt:'2026-11-28T08:00:00Z',
   extra:{caption:'Économie locale',note:'نشرة الأسواق'}};
  const bad=keys.flatMap(key=>values.map(value=>({...base,extra:{[key]:value}})));
  assert.deepEqual(filterTrendObservations(bad),[],country);
  const expected=makeTrendSnapshot(country,'2026-11-28',[base]);
  const actual=makeTrendSnapshot(country,'2026-11-28',[...bad,base]);
  assert.deepEqual(actual,expected,country);
  assert.equal(await snapshotDigest(actual),await snapshotDigest(expected),country);
  for(const key of keys){
   const safe={...base,extra:{[key]:'https://example.com/news'}};
   assert.deepEqual(filterTrendObservations([safe]),[safe],country+' '+key);
  }
 }
});


test('encoded metadata word boundaries are screened before six-country snapshots',async()=>{
 const blocked=['local%50ornhub%43ampaign','newsＰornhubCampaign','local\u200BPornhubCampaign',
  'local\\u0050ornhub\\u0043ampaign','local&#80;ornhub&#67;ampaign','local%4fnly%46ansCampaign',
  'newsＯnlyFansCampaign','local\u2060OnlyFansCampaign'];
 const allowed=['local%50ort%43ampaign','newsＰortCampaign','local\u200BPortCampaign',
  'local\\u0050ort\\u0043ampaign','local&#80;ort&#67;ampaign','local%4frder%46lowCampaign',
  'newsＯrderFlowCampaign','local\u2060OrderFlowCampaign','EssexCampaign','caption'];
 for(const country of ['sa','eg','sd','so','dj','km']){
  const base={country,term:'الأسواق المحلية',source:'google',observedAt:'2026-11-28T08:00:00Z'};
  const rows=(keys:string[])=>keys.flatMap(key=>[
   {...base,extra:{[key]:'Économie locale'}},
   {...base,extra:{nested:{[key]:'نشرة الأسواق'}}}
  ]);
  const safe=rows(allowed),bad=rows(blocked);
  assert.deepEqual(filterTrendObservations([...bad,...safe]),safe,country);
  const baseline=makeTrendSnapshot(country,'2026-11-28',safe);
  // Give rejected observations a higher score so any accidental admission
  // changes the aggregate and the digest, even with identical trend labels.
  const mixed=makeTrendSnapshot(country,'2026-11-28',[...bad.map(row=>({...row,score:999})),...safe]);
  assert.equal(baseline.terms.length,1,country);
  assert.deepEqual(mixed,baseline,country);
  assert.equal(await snapshotDigest(mixed),await snapshotDigest(baseline),country);
 }
});


test('acronym-prefixed provider metadata keys are screened before six-country snapshots',async()=>{
 const blocked=['RSSPornhubChannel','JSONPornHubCampaign','APIOnlyFansCampaign','RSSXvideosChannel',
  'XML%50ornhubChannel','RSSＰornhubChannel','RSS\u200BPornhubChannel',
  'RSS\\u0050ornhubChannel','RSS&#80;ornhubChannel'];
 const allowed=['RSSPortChannel','JSONPortHubCampaign','APIOrderFlowCampaign','RSSXylophoneChannel',
  'XML%50ortChannel','RSSＰortChannel','RSS\u200BPortChannel',
  'RSS\\u0050ortChannel','RSS&#80;ortChannel','RSSNewsChannel','BBCNewsChannel'];
 for(const country of ['sa','eg','sd','so','dj','km']){
  const base={country,term:'الأسواق المحلية',source:'google',observedAt:'2026-11-28T08:00:00Z'};
  const rows=(keys:string[])=>keys.flatMap(key=>[
   {...base,extra:{[key]:'Économie locale'}},
   {...base,extra:{nested:{[key]:'نشرة الأسواق'}}}
  ]);
  const safe=rows(allowed),bad=rows(blocked);
  assert.deepEqual(filterTrendObservations([...bad,...safe]),safe,country);
  const baseline=makeTrendSnapshot(country,'2026-11-28',safe);
  const mixed=makeTrendSnapshot(country,'2026-11-28',[...bad.map(row=>({...row,score:999})),...safe]);
  assert.equal(baseline.terms.length,1,country);
  assert.deepEqual(mixed,baseline,country);
  assert.equal(await snapshotDigest(mixed),await snapshotDigest(baseline),country);
 }
});


test('source URLs reject bidi controls at every decoding layer while retaining ordinary multilingual URLs',async()=>{
 const controls=[0x061c,0x200e,0x200f,0x202a,0x202b,0x202c,0x202d,0x202e,0x2066,0x2067,0x2068,0x2069];
 const rejected:string[]=[];
 for(const point of controls){
  let layer=String.fromCodePoint(point);
  for(let depth=0;depth<=6;depth++){
   for(const prefix of ['https://example.com/news/','https://example.com/news?q=','https://example.com/news#']){
    const url=prefix+'story'+layer+'today';
    assert.equal(isEditorialSourceUrlAllowed(url),false,JSON.stringify(url));
    rejected.push(url);
   }
   layer=encodeURIComponent(layer);
  }
 }
 for(const [country,label] of [['sa','السعودية'],['eg','مصر'],['sd','السودان'],['so','الصومال'],['dj','جيبوتي'],['km','جزر القمر']]){
  const base={country,term:'الأسواق المحلية',source:'google',observedAt:'2026-11-28T08:00:00Z',
   sourceUrl:'https://example.com/news/'+encodeURIComponent(label)};
  assert.equal(isEditorialSourceUrlAllowed(base.sourceUrl),true);
  assert.equal(isEditorialSourceUrlAllowed('https://example.com/news?q='+encodeURIComponent(label)),true);
  const bad=rejected.map(sourceUrl=>({...base,sourceUrl,score:999}));
  assert.deepEqual(filterTrendObservations([...bad,base]),[base],country);
  const clean=makeTrendSnapshot(country,'2026-11-28',[base]);
  const mixed=makeTrendSnapshot(country,'2026-11-28',[...bad,base]);
  assert.deepEqual(mixed,clean,country);
  assert.equal(await snapshotDigest(mixed),await snapshotDigest(clean),country);
 }
});


test('source URL controls cannot survive dot-segment removal or the final decoding layer',()=>{
 const controls=[...Array.from({length:32},(_,i)=>i),127,0x061c,0x200e,0x200f,0x202a,0x202b,0x202c,0x202d,0x202e,0x2066,0x2067,0x2068,0x2069];
 for(const point of controls){
  let encoded=String.fromCodePoint(point);
  for(let depth=1;depth<=6;depth++){
   encoded=encodeURIComponent(encoded);
   for(const url of [
    'https://example.com/news/'+encoded+'/../today',
    'https://example.com/news?q=story'+encoded+'today',
    'https://example.com/news#story'+encoded+'today'
   ])assert.equal(isEditorialSourceUrlAllowed(url),false,JSON.stringify(url));
  }
 }
 for(const url of [
  'https://example.com/news/a/../today',
  'https://example.com/news?q=100%25',
  'https://example.com/news?q=market+today',
  'https://example.com/news?q=100%2525',
  'https://example.com/news?q=a%20b',
  'https://example.com/news#today',
  ...['السعودية','مصر','السودان','الصومال','جيبوتي','جزر القمر','économie'].map(label=>'https://example.com/news/'+encodeURIComponent(label))
 ])assert.equal(isEditorialSourceUrlAllowed(url),true,url);
});


test('source URL controls are rejected after HTML entity decoding and include C1 controls',()=>{
 const controls=[...Array.from({length:32},(_,i)=>128+i),0x061c,0x200e,0x200f,0x202a,0x202b,0x202c,0x202d,0x202e,0x2066,0x2067,0x2068,0x2069];
 for(const cp of controls){
  for(const encoded of ['&#'+cp+';','&#x'+cp.toString(16)+';',encodeURIComponent(String.fromCodePoint(cp))]){
   for(const part of ['?q=one','/one','#one']){
    const url='https://example.com/news'+part+encoded+'two';
    assert.equal(isEditorialSourceUrlAllowed(url),false,JSON.stringify(url));
   }
  }
 }
 for(const entity of ['&lrm;','&rlm;','&Tab;','&NewLine;']){
  assert.equal(isEditorialSourceUrlAllowed('https://example.com/news?q=one'+entity+'two'),false,entity);
 }
 for(const url of [
  'https://example.com/news?q=100%25',
  'https://example.com/news?q=market+today',
  'https://example.com/news?q=a%20b',
  'https://example.com/news?q=one&amp;page=2',
  ...['السعودية','مصر','السودان','الصومال','جيبوتي','جزر القمر','économie'].map(label=>'https://example.com/news/'+encodeURIComponent(label))
 ])assert.equal(isEditorialSourceUrlAllowed(url),true,url);
});


test('source URL gate rejects decoded backslashes while preserving multilingual source paths',()=>{
 const encodings=['%5c','%5C','%255c','%25255c','&#92;','&#x5c;','&bsol;','&amp;bsol;','%26bsol%3B','%26%2392%3B'];
 const blocked=encodings.flatMap(encoded=>['/news/one','/news?q=one','/news#one'].map(part=>'https://example.com'+part+encoded+'two'));
 const safe=[
  'https://example.com/news','https://example.com/news?q=100%25',
  'https://example.com/news?q=a%2Fb','https://example.com/news?q=a%252Fb',
  'https://example.com/news?q=one&amp;page=2',
  ...['السعودية','مصر','السودان','الصومال','جيبوتي','جزر القمر','économie'].map(label=>'https://example.com/news/'+encodeURIComponent(label))
 ];
 for(const url of blocked)assert.equal(isEditorialSourceUrlAllowed(url),false,url);
 for(const url of safe)assert.equal(isEditorialSourceUrlAllowed(url),true,url);
 const good=safe.map(url=>({title:'مؤشرات الأسواق',sourceUrl:url}));
 const bad=blocked.map(url=>({title:'مؤشرات الأسواق',sourceUrl:url}));
 assert.deepEqual(filterTrendObservations([...bad,...good]),good);
});


test('source URL gate rejects empty userinfo and invalid terminal DNS labels',()=>{
 const blocked=[
  'https://@example.com/news','https://:@example.com/news',
  'HTTPS://@example.com/news','https://@example.com:443/news',
  'https://example.com../news','https://example.com.../news',
  'https://example.com%2e%2e/news','https://example.com.。/news'
 ];
 const safe=[
  'https://example.com/news','https://example.com./news','https://example.com:443/news',
  'https://example.com/news/@author','https://example.com/news?q=@author','https://example.com/news#@author',
  ...['السعودية','مصر','السودان','الصومال','جيبوتي','جزر القمر','économie'].map(label=>'https://example.com/news/'+encodeURIComponent(label))
 ];
 for(const url of blocked)assert.equal(isEditorialSourceUrlAllowed(url),false,url);
 for(const url of safe)assert.equal(isEditorialSourceUrlAllowed(url),true,url);
 const good=safe.map(url=>({title:'مؤشرات الأسواق',sourceUrl:url}));
 const bad=blocked.map(url=>({title:'مؤشرات الأسواق',sourceUrl:url}));
 assert.deepEqual(filterTrendObservations([...bad,...good]),good);
});


test('XML-prefixed plural destination fields require safe HTTPS before aggregation',async()=>{
 const fields=['@urls','@_hrefs','@_media_urls','@_enclosures','@_links','@_source_uris','@_srcs','@_enclosure'];
 for(const country of ['sa','eg','sd','so','dj','km']){
  const base={country,term:'الأسواق المحلية',source:'google',observedAt:'2026-11-28T08:00:00Z'};
  const url='https://example.com/news';
  const bad=fields.flatMap(key=>[
   {...base,extra:{[key]:['/relative']},score:999},
   {...base,extra:{[key]:[url,'/relative']},score:999}
  ]);
  const good=fields.map(key=>({...base,extra:{[key]:[url]}}));
  const other={...base,extra:{'@_duration':30,notes:['local news']}};
  assert.deepEqual(filterTrendObservations([...bad,...good,other]),[...good,other],country);
  const clean=makeTrendSnapshot(country,'2026-11-28',[...good,other]);
  const mixed=makeTrendSnapshot(country,'2026-11-28',[...bad,...good,other]);
  assert.equal(clean.terms.length,1,country);
  assert.deepEqual(mixed,clean,country);
  assert.equal(await snapshotDigest(mixed),await snapshotDigest(clean),country);
 }
});


test('namespaced XML destinations are screened before snapshots without rejecting metadata',async()=>{
 const fields=['atom:links','media:urls','rss:enclosures','@_atom:hrefs','@media:source_uris','media:srcs','media:enclosure','rss:permalinks'];
 for(const country of ['sa','eg','sd','so','dj','km']){
  const base={country,term:'مؤشرات الأسواق',source:'google',observedAt:'2026-11-28T08:00:00Z'};
  const url='https://example.com/news';
  const bad=fields.flatMap(key=>[
   {...base,extra:{[key]:['/relative']},score:999},
   {...base,extra:{[key]:[url,'/relative']},score:999}
  ]);
  const good=fields.map(key=>({...base,extra:{[key]:[url]}}));
  const controls=[
   {...base,extra:{'media:duration':30,'rss:category':'markets'}},
   {...base,extra:{'atom:links':[{href:url}]}},
   {...base,extra:{'rss:enclosures':[{'@_src':url}]}}
  ];
  const allowed=[...good,...controls];
  assert.deepEqual(filterTrendObservations([...bad,...allowed]),allowed,country);
  const clean=makeTrendSnapshot(country,'2026-11-28',allowed);
  const mixed=makeTrendSnapshot(country,'2026-11-28',[...bad,...allowed]);
  assert.equal(clean.terms.length,1,country);
  assert.deepEqual(mixed,clean,country);
  assert.equal(await snapshotDigest(mixed),await snapshotDigest(clean),country);
 }
});

test('singular namespaced Atom and RSS link elements accept only screened destinations',async()=>{
 const safe='https://example.com/news',other='https://example.com/sports';
 const good=[safe,{href:safe},{'@_href':safe},{$:{href:safe}},
  {_attributes:{href:safe}},[{href:safe},{href:other}],
  [{$:{href:safe}},{_attributes:{href:other}}],null];
 const bad=['/relative','http://example.com/news',{}, {rel:'alternate'},
  {href:'/relative'},{href:safe,$:{href:'/relative'}},
  [{href:safe},{href:'/relative'}],[safe,'/relative'],
  {href:safe,src:'/relative'},{href:safe,description:'onlyfans'},
  [{href:safe},{href:'https://onlyfans.com/news'}],
  Array.from({length:25},()=>({href:safe}))];
 for(const country of ['sa','eg','sd','so','dj','km']){
  const base={country,term:'مؤشرات الأسواق',source:'google',observedAt:'2026-11-28T08:00:00Z'};
  const fields=['atom:link','rss:link'];
  const allowed=fields.flatMap(key=>good.map(value=>({...base,extra:{[key]:value}})));
  const denied=fields.flatMap(key=>bad.map(value=>({...base,extra:{[key]:value},score:999})));
  assert.deepEqual(filterTrendObservations([...denied,...allowed]),allowed,country);
  const clean=makeTrendSnapshot(country,'2026-11-28',allowed);
  const mixed=makeTrendSnapshot(country,'2026-11-28',[...denied,...allowed]);
  assert.equal(clean.terms.length,1,country);
  assert.deepEqual(mixed,clean,country);
  assert.equal(await snapshotDigest(mixed),await snapshotDigest(clean),country);
 }
});

test('repeated unqualified XML links require every destination at root and nested levels',async()=>{
 const safe='https://example.com/news',other='https://example.com/weather';
 const good=[[safe],[{href:safe},{url:other}],
  [{$:{href:safe}},{_attributes:{href:other}}],[safe,{href:other}]];
 const bad=[[],[null],[{}],[safe,'/relative'],
  [{href:safe},{href:'http://example.com/news'}],
  [{href:safe},{href:'https://onlyfans.com/news'}],
  [{href:safe,description:'onlyfans'}],Array(25).fill(safe),[[safe]]];
 for(const country of ['sa','eg','sd','so','dj','km']){
  const base={country,term:'مؤشرات الأسواق',source:'google',observedAt:'2026-11-28T08:00:00Z'};
  const rows=(link:unknown)=>[{...base,link},{...base,extra:{link}}];
  const allowed=good.flatMap(rows);
  const denied=bad.flatMap(rows).map(row=>({...row,score:999}));
  assert.deepEqual(filterTrendObservations([...denied,...allowed]),allowed,country);
  const clean=makeTrendSnapshot(country,'2026-11-28',allowed);
  const mixed=makeTrendSnapshot(country,'2026-11-28',[...denied,...allowed]);
  assert.equal(clean.terms.length,1,country);
  assert.deepEqual(mixed,clean,country);
  assert.equal(await snapshotDigest(mixed),await snapshotDigest(clean),country);
 }
});

test('XML Base metadata must carry a screened absolute HTTPS destination',async()=>{
 const safe='https://example.com/news/';
 const good=[safe,'https://news.example.com/weather/'];
 const bad=['../news/','/news/','news/','',null,true,123,[],{href:safe},
  '//example.com/news/','http://example.com/news/','https://onlyfans.com/news/'];
 for(const country of ['sa','eg','sd','so','dj','km']){
  const base={country,term:'مؤشرات الأسواق',source:'google',observedAt:'2026-11-28T08:00:00Z'};
  const rows=(value:unknown)=>[
   {...base,'xml:base':value},
   {...base,extra:{'@xml:base':value}},
   {...base,extra:{'@_xml:base':value}},
   {...base,extra:{$:{'xml:base':value}}},
   {...base,extra:{_attributes:{'xml:base':value}}},
   {...base,extra:{'xml%3Abase':value}}
  ];
  const allowed=good.flatMap(rows);
  const denied=bad.flatMap(rows).map(row=>({...row,score:999}));
  assert.deepEqual(filterTrendObservations([...denied,...allowed]),allowed,country);
  const clean=makeTrendSnapshot(country,'2026-11-28',allowed);
  const mixed=makeTrendSnapshot(country,'2026-11-28',[...denied,...allowed]);
  assert.equal(clean.terms.length,1,country);
  assert.deepEqual(mixed,clean,country);
  assert.equal(await snapshotDigest(mixed),await snapshotDigest(clean),country);
 }
});

test('flattened XML Base aliases are screened before observation admission',()=>{
 const safe=['https://example.com/news/','https://news.example.com/weather/'];
 const keys=['xml_base','xml-base','xmlBase','@_xml_base','@xml-base','xml%5Fbase','xml:base'];
 const bad=['../news/','/news/','news/','',null,true,123,[],{href:safe[0]},
  '//example.com/news/','http://example.com/news/','https://onlyfans.com/news/'];
 for(const country of ['sa','eg','sd','so','dj','km']){
  const base={country,term:'مؤشرات الأسواق',source:'google',observedAt:'2026-12-01T04:00:00Z'};
  const denied=keys.flatMap(key=>bad.map(value=>({...base,extra:{[key]:value}})));
  const allowed=keys.flatMap(key=>safe.map(value=>({...base,extra:{[key]:value}})));
  const control={...base,extra:{xml_lang:'fr',media_duration:30,base:'regional'}};
  assert.deepEqual(filterTrendObservations([...denied,...allowed,control]),[...allowed,control],country);
 }
});

test('flattened namespace aliases screen destinations and preserve feed metadata',()=>{
 const safe='https://example.com/news';
 const singular=['atom_link','rss-link','atomLink','RSSLink','@_atom:link','@rss_link'];
 const plural=['atom_links','rssLinks','@_rss-source-uris','media_urls'];
 const enclosure=['rss_enclosures','mediaEnclosure','@_rss:enclosures'];
 for(const country of ['sa','eg','sd','so','dj','km']){
  const base={country,term:'مؤشرات الأسواق',source:'google',observedAt:'2026-12-01T05:00:00Z'};
  const row=(key:string,value:unknown)=>({...base,extra:{[key]:value}});
  const denied=[
   ...singular.flatMap(key=>['/relative',{rel:'alternate'},{href:'/relative'},[safe,'/relative']].map(value=>row(key,value))),
   ...plural.flatMap(key=>[['/relative'],[safe,'/relative'],{rel:'alternate'}].map(value=>row(key,value))),
   ...enclosure.flatMap(key=>[['/relative'],[{src:'/relative'}],{type:'audio/mpeg'}].map(value=>row(key,value)))
  ];
  const allowed=[
   ...singular.flatMap(key=>[safe,{href:safe},[{href:safe},{url:safe}]].map(value=>row(key,value))),
   ...plural.flatMap(key=>[[safe],[{href:safe}]].map(value=>row(key,value))),
   ...enclosure.flatMap(key=>[[safe],{src:safe}].map(value=>row(key,value))),
   {...base,extra:{media_duration:30,rss_category:'markets',atomTitle:'Weather'}}
  ];
  assert.deepEqual(filterTrendObservations([...denied,...allowed]),allowed,country);
 }
});

test('structured src lists preserve safe media and reject mixed destinations and empty singular links',()=>{
 const safe='https://example.com/news',other='https://example.com/weather';
 const srcFields=['srcs','@_srcs','media:srcs','media_srcs','imageSrcs','rss-media-srcs'];
 const singular=['atom:link','rss:link','atomLink','@_rss_link'];
 const goodSrc=[{src:safe},[{src:safe},{src:other}],{$:{'@_src':safe}},
  {_attributes:{src:safe}},[safe,{src:other}],{src:safe,href:other},null,[]];
 const badSrc=[{src:'/relative'},[{src:safe},{src:'/relative'}],
  {src:safe,href:'/relative'},{src:safe,$:{src:'/relative'}},{type:'image/jpeg'},[null],
  {src:safe,href:'https://onlyfans.com/news'}];
 for(const country of ['sa','eg','sd','so','dj','km']){
  const base={country,term:'مؤشرات الأسواق',source:'google',observedAt:'2026-12-01T06:00:00Z'};
  const check=(key:string,value:unknown,expected:boolean)=>{
   const row={...base,extra:{[key]:value}};
   assert.deepEqual(filterTrendObservations([row]),expected?[row]:[],country+' '+key+' '+JSON.stringify(value));
  };
  for(const key of srcFields){
   for(const value of goodSrc)check(key,value,true);
   for(const value of badSrc)check(key,value,false);
  }
  for(const key of singular){
   for(const value of [safe,{href:safe},[safe],null])check(key,value,true);
   for(const value of [[],[null],{rel:'alternate'}])check(key,value,false);
  }
  for(const key of ['links','atom:links','urls']){
   check(key,[{src:safe}],false);
   check(key,[{href:safe}],true);
  }
 }
});

test('XML link text destinations are screened without changing enclosure semantics',()=>{
 const safe='https://example.com/news',other='https://example.com/weather',blocked='https://onlyfans.com/news';
 for(const country of ['sa','eg','sd','so','dj','km']){
  const base={country,term:'مؤشرات الأسواق',source:'google',observedAt:'2026-12-01T06:00:00Z'};
  const check=(row:typeof base & Record<string,unknown>,expected:boolean)=>{
   assert.deepEqual(filterTrendObservations([row]),expected?[row]:[],country+' '+JSON.stringify(row));
  };
  for(const key of ['#text','_text']){
   for(const value of [{[key]:safe},{[key]:safe,href:other},[{[key]:safe},{href:other}],{[key]:safe,$:{href:other}}]){
    check({...base,link:value},true);
    for(const field of ['atom:link','rss:link','atomLink','links'])check({...base,extra:{[field]:value}},true);
   }
   for(const value of [{[key]:'/relative'},{[key]:blocked},{[key]:null},{[key]:[safe]},
      {href:safe,[key]:'/relative'},[{[key]:safe},{[key]:blocked}],
      {[key]:safe,$:{href:blocked}},{_attributes:{[key]:safe}}]){
    check({...base,link:value},false);
    for(const field of ['atom:link','rss:link','atomLink','links'])check({...base,extra:{[field]:value}},false);
   }
   check({...base,extra:{'media:enclosure':{[key]:safe}}},false);
   check({...base,extra:{'media:enclosure':{src:safe,[key]:'caption'}}},true);
  }
 }
});


test('xml2js character-data keys preserve screened link destinations and bounded metadata',()=>{
 const safe='https://example.com/news',other='https://example.com/weather',blocked='https://onlyfans.com/news';
 for(const country of ['sa','eg','sd','so','dj','km']){
  const base={country,term:'مؤشرات الأسواق',source:'google',observedAt:'2026-12-01T08:00:00Z'};
  const check=(row:typeof base & Record<string,unknown>,expected:boolean)=>{
   assert.deepEqual(filterTrendObservations([row]),expected?[row]:[],country+' '+JSON.stringify(row));
  };
  for(const field of ['link','atom:link','rss:link','atomLink','links']){
   const row=(value:unknown)=>field==='link'?{...base,link:value}:{...base,extra:{[field]:value}};
   for(const value of [{_:safe},{_:safe,href:other},{_:safe,$:{href:other}},[{_:safe},{href:other}]])
    check(row(value),true);
   for(const value of [{_:blocked},{_:'/relative',href:safe},{_:[safe]},{_:null,href:safe},
     {_:safe,$:{href:blocked}},{_attributes:{_:safe}}])
    check(row(value),false);
  }
  check({...base,extra:{description:{_:'Weather report'}}},true);
  check({...base,extra:{description:{_:['Weather report']}}},false);
  check({...base,extra:{description:{_:'pornography'}}},false);
  check({...base,extra:{'media:enclosure':{url:safe,_:'Weather report'}}},true);
  check({...base,extra:{'media:enclosure':{_:safe}}},false);
  check({...base,link:{'#text':safe}},true);
  check({...base,link:{_text:safe}},true);
 }
});


test('encoded XML character-data keys cannot hide an unchecked link destination',()=>{
 const safe='https://example.com/news',other='https://example.com/weather',blocked='https://onlyfans.com/news';
 const keys=['#t%65xt','_t%65xt','#ｔｅｘｔ','_te\u200bxt','#t&#101;xt','_t\\u0065xt'];
 for(const country of ['sa','eg','sd','so','dj','km']){
  const base={country,term:'مؤشرات الأسواق',source:'google',observedAt:'2026-12-01T09:00:00Z'};
  const check=(row:typeof base & Record<string,unknown>,expected:boolean)=>{
   assert.deepEqual(filterTrendObservations([row]),expected?[row]:[],country+' '+JSON.stringify(row));
  };
  for(const field of ['link','atom:link','rss:link','atomLink','links']){
   const row=(value:unknown)=>field==='link'?{...base,link:value}:{...base,extra:{[field]:value}};
   for(const key of keys){
    for(const value of [{href:safe,[key]:'/relative'},{href:safe,[key]:null},
      {href:safe,[key]:[safe]},{href:safe,[key]:blocked}])check(row(value),false);
    for(const value of [{[key]:safe},{href:safe,[key]:other},
      {[key]:safe,$:{href:other}}])check(row(value),true);
   }
   for(const key of ['#text','_text','_']){
    check(row({[key]:safe}),true);
    check(row({href:safe,[key]:'/relative'}),false);
   }
  }
  for(const key of keys)check({...base,extra:{'media:enclosure':{src:safe,[key]:'caption'}}},true);
 }
});


test('dot-separated feed destination fields use the same admission rules as XML namespace aliases',()=>{
 const safe='https://example.com/news',other='https://example.com/weather',relative='/relative';
 for(const country of ['sa','eg','sd','so','dj','km']){
  const base={country,term:'مؤشرات الأسواق',source:'google',observedAt:'2026-12-01T19:23:00Z'};
  const check=(key:string,value:unknown,expected:boolean)=>{
   const row={...base,extra:{[key]:value}};
   assert.deepEqual(filterTrendObservations([row]),expected?[row]:[],country+' '+key+' '+JSON.stringify(value));
  };
  for(const key of ['xml.base','@_xml.base','xml%2ebase','xml&#46;base','xml\\u002ebase','xml.\u200bbase']){
   check(key,safe,true);check(key,relative,false);check(key,{url:safe},false);check(key,null,false);
  }
  for(const key of ['atom.link','rss.link','atom%2elink','rss&#46;link','atom\\u002elink']){
   check(key,{href:safe},true);check(key,[{href:safe},{href:other}],true);
   check(key,[safe,other],true);check(key,{href:relative},false);check(key,{rel:'alternate'},false);check(key,[],false);
  }
  for(const key of ['media.enclosure','media%2eenclosure','media&#46;enclosure']){
   check(key,{src:safe},true);check(key,{type:'image/jpeg'},false);
   check(key,{src:relative},false);check(key,[{src:safe},{src:other}],true);
  }
  for(const key of ['source.urls','atom.links','media.srcs','rss.links']){
   check(key,[safe,other],true);check(key,[safe,relative],false);
  }
  for(const key of ['xml:base','xml_base','xml-base','xmlBase']){
   check(key,safe,true);check(key,relative,false);
  }
  check('weather.score',42,true);check('report.label','Weather report',true);
 }
});


test('structured responsive-image destination lists are screened before six-country snapshot admission',async()=>{
 const safe='https://example.com/one.jpg',other='https://news.example.com/two.jpg';
 for(const country of ['sa','eg','sd','so','dj','km']){
  const base={country,term:'مؤشرات الأسواق',source:'google',observedAt:'2026-12-03T05:00:00Z',score:10};
  const expected=makeTrendSnapshot(country,'2026-12-03',[base]);
  assert.equal(expected.terms.length,1,country);
  const digest=await snapshotDigest(expected);
  for(const key of ['srcset','imageSrcset','data-srcset','data_lazy_srcset','media:srcset','@_srcs%65t']){
   const row=(value:unknown,score=10)=>({...base,score,extra:{[key]:value}});
   for(const value of [safe,safe+' 1x, '+other+' 2x',safe+' 320w, '+other+' 640w',safe+' .5x',null,'']){
    const observation=row(value);
    assert.deepEqual(filterTrendObservations([observation]),[observation],country+' '+key);
    assert.deepEqual(makeTrendSnapshot(country,'2026-12-03',[observation]),expected,country+' '+key);
   }
   for(const value of ['/relative.jpg 1x, /next.jpg 2x',safe+' 1x, /relative.jpg 2x',safe+' 1x, javascript:alert(1) 2x',
      safe+' 1x, https://onlyfans.com/clip 2x',safe+' 1x, https://127.0.0.1/photo 2x',safe+' 0x',safe+' 1x,',
      safe+' 1x '+other,safe+' 1q',Array(25).fill(safe).join(','),{url:safe}]){
    const observation=row(value,99);
    assert.deepEqual(filterTrendObservations([observation]),[],country+' '+key+' '+JSON.stringify(value));
    const actual=makeTrendSnapshot(country,'2026-12-03',[base,observation]);
    assert.deepEqual(actual,expected,country+' '+key);
    assert.equal(await snapshotDigest(actual),digest,country+' '+key);
   }
  }
 }
});


test('structured ping and attribution destination lists are screened before six-country snapshot admission',async()=>{
 const safe='https://example.com/a',other='https://news.example.com/b';
 const good=[safe,safe+' '+other,'\t'+safe+'\n'+other+' ',null,''];
 const bad=['/relative',safe+' /relative',safe+' javascript:void(0)',
  safe+' https://onlyfans.com/clip',safe+' https://127.0.0.1/photo',
  Array(25).fill(safe).join(' '),{url:safe},true];
 for(const country of ['sa','eg','sd','so','dj','km']){
  const base={country,term:'مؤشرات الأسواق',source:'google',observedAt:'2026-12-03T06:00:00Z',score:10};
  const expected=makeTrendSnapshot(country,'2026-12-03',[base]);
  assert.equal(expected.terms.length,1,country);
  for(const key of ['ping','attributionsrc','@_ping','@_attribution-src','media:ping','rss:attribution_src','p%69ng']){
   for(const value of good){
    const row={...base,extra:{[key]:value}};
    assert.deepEqual(filterTrendObservations([row]),[row],country+' '+key);
    assert.deepEqual(makeTrendSnapshot(country,'2026-12-03',[row]),expected,country+' '+key);
   }
   for(const value of bad){
    const row={...base,score:999,extra:{[key]:value}};
    assert.deepEqual(filterTrendObservations([row]),[],country+' '+key+' '+JSON.stringify(value));
    assert.deepEqual(makeTrendSnapshot(country,'2026-12-03',[base,row]),expected,country+' '+key);
   }
  }
 }
});


test('structured poster and longdesc destinations are screened before six-country snapshot admission',async()=>{
 const safe='https://news.example.com/images/market.jpg';
 const keys=['poster','data-poster','videoPoster','media:poster','@_poster','p%6fster','media.poster','longdesc','imageLongdesc','@_longdesc','rss:longdesc'];
 const rejected=['/relative.jpg','../images/market.jpg','https://127.0.0.1/photo.jpg','http://news.example.com/photo.jpg','https://onlyfans.com/photo','javascript:void(0)','',true,[safe],{url:safe}];
 for(const country of ['sa','eg','sd','so','dj','km']){
  const base={country,term:'مؤشرات الأسواق',source:'google',observedAt:'2026-12-04T05:00:00Z',score:10};
  const expected=makeTrendSnapshot(country,'2026-12-04',[base]);
  assert.equal(expected.terms.length,1,country);
  const digest=await snapshotDigest(expected);
  for(const key of keys){
   for(const value of [safe,null]){
    const row={...base,extra:{[key]:value}};
    assert.deepEqual(filterTrendObservations([row]),[row],country+' '+key);
    assert.deepEqual(makeTrendSnapshot(country,'2026-12-04',[row]),expected);
   }
   for(const value of rejected){
    const row={...base,score:999,extra:{[key]:value}};
    assert.deepEqual(filterTrendObservations([row]),[],country+' '+key+' '+JSON.stringify(value));
    const snapshot=makeTrendSnapshot(country,'2026-12-04',[base,row]);
    assert.deepEqual(snapshot,expected,country+' '+key);
    assert.equal(await snapshotDigest(snapshot),digest,country+' '+key);
   }
  }
  // A generic background label is not a destination.
  const prose={...base,extra:{background:'Market report',backgroundColor:'blue'}};
  assert.deepEqual(filterTrendObservations([prose]),[prose]);
 }
});


test('scalar RSS image and thumbnail aliases cannot bypass source admission in six countries',async()=>{
 const safe='https://news.example.com/images/market.jpg';
 const keys=['image','thumbnail','media:thumbnail','media_thumbnail','media.thumbnail','rss:image','@_thumbnail','th%75mbnail'];
 const invalid=['/relative.jpg','../images/photo.jpg','news.example.com/photo.jpg','//news.example.com/photo.jpg','http://news.example.com/photo.jpg','https://127.0.0.1/photo.jpg','https://onlyfans.com/photo','javascript:void(0)'];
 for(const country of ['sa','eg','sd','so','dj','km']){
  const base={country,term:'مؤشرات الأسواق',source:'google',observedAt:'2026-12-04T06:00:00Z',score:10};
  const expected=makeTrendSnapshot(country,'2026-12-04',[base]);
  assert.equal(expected.terms.length,1,country);
  const digest=await snapshotDigest(expected);
  for(const key of keys){
   for(const value of [safe,null,'',{url:safe,title:'الأسواق المحلية'}]){
    const row={...base,extra:{[key]:value}};
    assert.deepEqual(filterTrendObservations([row]),[row],country+' '+key);
    assert.deepEqual(makeTrendSnapshot(country,'2026-12-04',[row]),expected);
   }
   for(const value of invalid){
    const row={...base,score:999,extra:{[key]:value}};
    assert.deepEqual(filterTrendObservations([row]),[],country+' '+key+' '+value);
    const actual=makeTrendSnapshot(country,'2026-12-04',[base,row]);
    assert.deepEqual(actual,expected);
    assert.equal(await snapshotDigest(actual),digest);
   }
  }
  for(const key of ['image','thumbnail','media:thumbnail','media_thumbnail']){
   const row={...base,[key]:'/relative.jpg',score:999};
   assert.deepEqual(filterTrendObservations([row]),[],country+' root '+key);
   assert.deepEqual(makeTrendSnapshot(country,'2026-12-04',[base,row]),expected);
  }
 }
});


test('repeated image and Media RSS content destinations are screened before snapshot admission',async()=>{
 const safe='https://news.example.com/photo.jpg',video='https://news.example.com/clip.mp4';
 const keys=['image','thumbnail','media:thumbnail','media_thumbnail','media:content','media_content','media.content','mediaContent','@_media:content','media%3acontent'];
 for(const country of ['sa','eg','sd','so','dj','km']){
  const base={country,term:'مؤشرات الأسواق',source:'google',observedAt:'2026-12-04T09:00:00Z',score:10};
  const day='2026-12-04',expected=makeTrendSnapshot(country,day,[base]);
  assert.equal(expected.terms.length,1,country);
  const digest=await snapshotDigest(expected);
  for(const key of keys){
   for(const value of [safe,[safe,video],[{url:safe,title:'الأسواق المحلية'},video],null,'']){
    const row={...base,extra:{[key]:value}};
    assert.deepEqual(filterTrendObservations([row]),[row],country+' '+key);
    assert.deepEqual(makeTrendSnapshot(country,day,[row]),expected);
   }
   for(const value of [[safe,'/relative.jpg'],[safe,'news.example.com/clip.mp4'],[safe,'http://news.example.com/clip.mp4'],
    [safe,'https://127.0.0.1/clip.mp4'],[safe,'https://onlyfans.com/clip'],[[safe,'/relative.jpg']],
    [safe,true],[{url:safe},{url:'/relative'}],Array(25).fill(safe)]){
    const row={...base,score:999,extra:{[key]:value}};
    assert.deepEqual(filterTrendObservations([row]),[],country+' '+key+' '+JSON.stringify(value));
    const actual=makeTrendSnapshot(country,day,[base,row]);
    assert.deepEqual(actual,expected);
    assert.equal(await snapshotDigest(actual),digest);
   }
  }
  for(const key of ['media:content','media_content','media.content','mediaContent']){
   const row={...base,extra:{[key]:'/relative.mp4'},score:999};
   assert.deepEqual(filterTrendObservations([row]),[]);
   assert.deepEqual(makeTrendSnapshot(country,day,[base,row]),expected);
  }
  const direct={...base,'media:content':[safe,'/relative.mp4'],score:999};
  assert.deepEqual(filterTrendObservations([direct]),[]);
  assert.deepEqual(makeTrendSnapshot(country,day,[base,direct]),expected);
  const prose={...base,content:'تقرير عن الأسواق المحلية',extra:{content:'Market report'}};
  assert.deepEqual(filterTrendObservations([prose]),[prose]);
 }
});


test('Open Graph and Twitter Card media destinations are screened before six-country snapshot admission',async()=>{
 const safe='https://news.example.com/market.jpg';
 const keys=['og:image','og_image','og.image','ogImage','openGraphImage','og:video','og:audio',
  'twitter:image','twitter_image','twitter:player','twitter:player:stream','twitterPlayerStream','@_og:image','og%3aimage'];
 const invalid=['/relative.jpg','news.example.com/photo.jpg','//news.example.com/photo.jpg',
  'http://news.example.com/photo.jpg','https://127.0.0.1/photo.jpg','https://onlyfans.com/photo','javascript:void(0)','',true,[safe],{url:safe}];
 for(const country of ['sa','eg','sd','so','dj','km']){
  const day='2026-12-04',base={country,term:'مؤشرات الأسواق',source:'google',observedAt:day+'T10:00:00Z',score:10};
  const expected=makeTrendSnapshot(country,day,[base]);
  assert.equal(expected.terms.length,1,country);
  const digest=await snapshotDigest(expected);
  for(const key of keys){
   for(const value of [safe,null]){
    const row={...base,extra:{[key]:value}};
    assert.deepEqual(filterTrendObservations([row]),[row],country+' '+key);
    assert.deepEqual(makeTrendSnapshot(country,day,[row]),expected,country+' '+key);
   }
   for(const value of invalid){
    const row={...base,extra:{[key]:value},score:999};
    assert.deepEqual(filterTrendObservations([row]),[],country+' '+key+' '+JSON.stringify(value));
    const actual=makeTrendSnapshot(country,day,[base,row]);
    assert.deepEqual(actual,expected,country+' '+key);
    assert.equal(await snapshotDigest(actual),digest,country+' '+key);
   }
  }
  const prose={...base,extra:{'og:image:alt':'Market report','twitter:card':'summary_large_image','og:video:type':'video/mp4'}};
  assert.deepEqual(filterTrendObservations([prose]),[prose]);
 }
});


test('flattened lazy-image destinations cannot bypass source admission in six countries',async()=>{
 const safe='https://news.example.com/photo.jpg';
 const keys=['data-original','data-bg','data-background','data-background-image','data-lazy-background',
  'dataOriginal','data_background_image','@_data-bg','media:data-original','data%2doriginal'];
 for(const country of ['sa','eg','sd','so','dj','km']){
  const day='2026-12-04',base={country,term:'مؤشرات الأسواق',source:'google',observedAt:day+'T10:00:00Z',score:10};
  const expected=makeTrendSnapshot(country,day,[base]);
  assert.equal(expected.terms.length,1,country);
  for(const key of keys){
   for(const value of [safe,null]){
    const row={...base,extra:{[key]:value}};
    assert.deepEqual(filterTrendObservations([row]),[row],country+' '+key);
   }
   for(const value of ['/relative.jpg','news.example.com/photo.jpg','http://news.example.com/photo.jpg','https://127.0.0.1/photo.jpg','https://onlyfans.com/photo',true,[],{url:safe}]){
    const row={...base,extra:{[key]:value},score:999};
    assert.deepEqual(filterTrendObservations([row]),[],country+' '+key+' '+JSON.stringify(value));
    assert.deepEqual(makeTrendSnapshot(country,day,[base,row]),expected);
   }
  }
  const prose={...base,extra:{background:'Market report',original:'Original report'}};
  assert.deepEqual(filterTrendObservations([prose]),[prose]);
 }
});


test('known betting operator is excluded before six-country snapshot admission without blocking ordinary sport',async()=>{
 const day='2026-12-04';
 const aliases=['bet365 عربي','BET 365','b.e.t-3-6-5','bet%33%36%35','بيت 365','بت365'];
 const urls=['https://bet365.com/sport','https://www.bet365.com/sport','https://news.example.com/?q=bet%33%36%35'];
 for(const country of ['sa','eg','sd','so','dj','km']){
  const base={country,term:'نتائج الدوري 365 يوما',source:'google',observedAt:day+'T10:00:00Z',score:10,sourceUrl:'https://news.example.com/sports'};
  const expected=makeTrendSnapshot(country,day,[base]);
  assert.equal(expected.terms.length,1,country);
  const digest=await snapshotDigest(expected);
  const blocked=[...aliases.map(term=>({...base,term,score:999})),...urls.map(sourceUrl=>({...base,sourceUrl,score:999}))];
  assert.deepEqual(filterTrendObservations([base,...blocked]),[base],country);
  const actual=makeTrendSnapshot(country,day,[base,...blocked]);
  assert.deepEqual(actual,expected,country);
  assert.equal(await snapshotDigest(actual),digest,country);
 }
 for(const url of urls)assert.equal(isEditorialSourceUrlAllowed(url),false,url);
 assert.equal(isEditorialSourceUrlAllowed('https://news.example.com/sports/365-days'),true);
});


test('RDF resource and about destinations cannot bypass six-country observation admission',async()=>{
 const day='2026-12-04',safe='https://news.example.com/market';
 const keys=['rdf:about','rdf:resource','rdf_about','rdf-resource','rdfAbout','rdfResource','@_rdf:resource','rdf%3aabout'];
 const invalid=['/relative','../market','news.example.com/market','//news.example.com/market','#item',
  'http://news.example.com/market','https://127.0.0.1/market','https://onlyfans.com/market','',true,[safe],{url:safe}];
 for(const country of ['sa','eg','sd','so','dj','km']){
  const base={country,term:'مؤشرات الأسواق',source:'google',observedAt:day+'T10:00:00Z',score:10};
  const expected=makeTrendSnapshot(country,day,[base]);
  assert.equal(expected.terms.length,1,country);
  const digest=await snapshotDigest(expected);
  for(const key of keys){
   for(const value of [safe,null]){
    const row={...base,extra:{[key]:value}};
    assert.deepEqual(filterTrendObservations([row]),[row],country+' '+key);
    assert.deepEqual(makeTrendSnapshot(country,day,[row]),expected);
   }
   for(const value of invalid){
    const row={...base,score:999,extra:{[key]:value}};
    assert.deepEqual(filterTrendObservations([row]),[],country+' '+key+' '+JSON.stringify(value));
    const actual=makeTrendSnapshot(country,day,[base,row]);
    assert.deepEqual(actual,expected);
    assert.equal(await snapshotDigest(actual),digest);
   }
  }
  const xml={...base,extra:{$:{'rdf:resource':safe},_attributes:{'rdf:about':safe}}};
  assert.deepEqual(filterTrendObservations([xml]),[xml]);
  assert.deepEqual(filterTrendObservations([{...base,extra:{$:{'rdf:resource':'/relative'}}}]),[]);
  const prose={...base,extra:{about:'Market report',resource:'Research notes','rdf:ID':'market-1'}};
  assert.deepEqual(filterTrendObservations([prose]),[prose]);
 }
});


test('structured RSS GUIDs distinguish screened permalinks from opaque IDs across six markets',async()=>{
 const day='2026-12-04',safe='https://news.example.com/market';
 const keys=['guid','rss:guid','rss_guid','rssGuid','rss%3aguid'];
 const accepted=[
  {'#text':safe}, {_text:safe,'@_isPermaLink':true},
  {_:safe,$:{isPermaLink:'true'}}, {text:safe,_attributes:{isPermaLink:'true'}},
  {_:'market-123',$:{isPermaLink:'false'}},
  {'#text':'tag:news.example.com,2026:market-123','@isPermaLink':'false'},
  {_text:'urn:uuid:12345678-1234-1234-1234-123456789012',isPermaLink:false}
 ];
 const blocked=[
  {_:'/relative'}, {'#text':'news.example.com/market','@_isPermaLink':'true'},
  {text:'http://news.example.com/market'}, {_: 'https://127.0.0.1/market'},
  {_: 'https://onlyfans.com/market'}, {_:safe,$:{isPermaLink:'maybe'}},
  {_:safe,isPermaLink:false,$:{isPermaLink:true}},
  {_:safe,'#text':'/relative'}, {$:{isPermaLink:'true'}},
  {_:safe,_attributes:[]}, {_:safe,extra:'not a GUID attribute'},
  {_: 'javascript:void(0)',isPermaLink:false},
  {_: 'tag:onlyfans.com,2026:market',isPermaLink:false},
  {_: 'https://onlyfans.com/market',isPermaLink:false},
  {_: '/relative','@_isPermaL%69nk':'true'}, [safe], {_:null}
 ];
 for(const country of ['sa','eg','sd','so','dj','km']){
  const base={country,term:'مؤشرات الأسواق',source:'google',observedAt:day+'T10:00:00Z',score:10};
  const expected=makeTrendSnapshot(country,day,[base]);
  assert.equal(expected.terms.length,1,country);
  const digest=await snapshotDigest(expected);
  for(const key of keys){
   for(const value of accepted){
    const row={...base,extra:{[key]:value}};
    assert.deepEqual(filterTrendObservations([row]),[row],country+' '+key+' '+JSON.stringify(value));
    assert.deepEqual(makeTrendSnapshot(country,day,[row]),expected);
   }
   for(const value of blocked){
    const row={...base,extra:{[key]:value},score:999};
    assert.deepEqual(filterTrendObservations([row]),[],country+' '+key+' '+JSON.stringify(value));
    const actual=makeTrendSnapshot(country,day,[base,row]);
    assert.deepEqual(actual,expected);
    assert.equal(await snapshotDigest(actual),digest);
   }
  }
  for(const value of ['market-123',safe]){
   const row={...base,extra:{guid:value}};
   assert.deepEqual(filterTrendObservations([row]),[row],country);
  }
  const namespaced={...base,extra:{'rss:guid':safe}};
  assert.deepEqual(filterTrendObservations([namespaced]),[namespaced]);
  assert.deepEqual(filterTrendObservations([{...base,extra:{'rss:guid':'/relative'}}]),[]);
 }
});


test('explicit HTML action cite and background attributes retain the markup destination policy across six markets',async()=>{
 const day='2026-12-04',safe='https://news.example.com/market';
 const keys=['@action','@_cite','@_background','html:action','html_cite','htmlBackground','@_html:action','@_c%69te'];
 const wrapped=['action','cite','background'];
 const bad=['/relative','../market','news.example.com/market','http://news.example.com/market','https://127.0.0.1/market','https://onlyfans.com/market','',true,[safe],{url:safe}];
 for(const country of ['sa','eg','sd','so','dj','km']){
  const base={country,term:'مؤشرات الأسواق',source:'google',observedAt:day+'T10:00:00Z',score:10};
  const expected=makeTrendSnapshot(country,day,[base]);
  assert.equal(expected.terms.length,1,country);
  const digest=await snapshotDigest(expected);
  const fields=[...keys.map(key=>(value:unknown)=>({[key]:value})),...wrapped.flatMap(key=>['$','_attributes'].map(group=>(value:unknown)=>({[group]:{[key]:value}})))];
  for(const field of fields){
   for(const value of [safe,null]){
    const row={...base,extra:field(value)};
    assert.deepEqual(filterTrendObservations([row]),[row],country+' '+JSON.stringify(row.extra));
   }
   for(const value of bad){
    const row={...base,score:999,extra:field(value)};
    assert.deepEqual(filterTrendObservations([row]),[],country+' '+JSON.stringify(row.extra));
    const actual=makeTrendSnapshot(country,day,[base,row]);
    assert.deepEqual(actual,expected);
    assert.equal(await snapshotDigest(actual),digest);
   }
  }
  const prose={...base,extra:{action:'Market response',cite:'Research report',background:'Market context'}};
  assert.deepEqual(filterTrendObservations([prose]),[prose]);
 }
});


test('structured inline CSS uses the same unsafe destination policy as markup in six markets',async()=>{
 const day='2026-12-04';
 const keys=['@style','@_style','html:style','htmlStyle','@_st%79le'];
 const fields=[...keys.map(key=>(value:unknown)=>({[key]:value})),
  ...['$','_attributes'].map(group=>(value:unknown)=>({[group]:{style:value}}))];
 const safe=['color: red','background-image: url("https://news.example.com/photo.jpg")',
  'background-image: image-set("https://news.example.com/photo.jpg" 1x)','',null];
 const bad=['background-image:url(javascript:alert(1))',
  'background-image:url("data:image/svg+xml,example")',
  'background-image:image-set("https://news.example.com/photo.jpg" 1x, "file:///secret" 2x)',
  'background-image:url(jav/**/ascript:alert(1))',
  'background-image:url(\\6a avascript:alert(1))',
  'background-image:url(https://onlyfans.com/photo.jpg)',true,{color:'red'}];
 for(const country of ['sa','eg','sd','so','dj','km']){
  const base={country,term:'مؤشرات الأسواق',source:'google',observedAt:day+'T10:00:00Z',score:10};
  const expected=makeTrendSnapshot(country,day,[base]);
  const digest=await snapshotDigest(expected);
  for(const field of fields){
   for(const value of safe){
    const row={...base,extra:field(value)};
    assert.deepEqual(filterTrendObservations([row]),[row],JSON.stringify(row.extra));
   }
   for(const value of bad){
    const row={...base,score:999,extra:field(value)};
    assert.deepEqual(filterTrendObservations([row]),[],JSON.stringify(row.extra));
    const actual=makeTrendSnapshot(country,day,[base,row]);
    assert.deepEqual(actual,expected);
    assert.equal(await snapshotDigest(actual),digest);
   }
  }
  const prose={...base,extra:{style:'Market analysis'}};
  assert.deepEqual(filterTrendObservations([prose]),[prose]);
 }
});


test('explicit flattened HTML event attributes cannot enter the raw admission path in six countries',async()=>{
 const day='2026-12-04';
 const events=['html:onload','html.onclick','HTML_onerror','html-onpointerdown','@_html:onsubmit','@onclick','@_onerror','@_on%6coad'];
 for(const country of ['sa','eg','sd','so','dj','km']){
  const base={country,term:'أخبار الأسواق المحلية',source:'google',observedAt:day+'T09:00:00Z',score:10};
  const expected=makeTrendSnapshot(country,day,[base]);
  assert.equal(expected.terms.length,1);
  const digest=await snapshotDigest(expected);
  const invalid=[...events.flatMap(key=>['run()','',false,{text:'run()'}].map(value=>({[key]:value}))),
   {$:{onload:'run()'}},{_attributes:{onerror:'run()'}},
   {$:{onClick:'run()'}},{_attributes:{'on%63lick':'run()'}}];
  for(const extra of invalid){
   const row={...base,extra,score:999};
   assert.deepEqual(filterTrendObservations([row]),[],country+' '+JSON.stringify(extra));
   const actual=makeTrendSnapshot(country,day,[base,row]);
   assert.deepEqual(actual,expected);
   assert.equal(await snapshotDigest(actual),digest);
  }
  for(const extra of [{caption:'onload=ready',online:true,onboarding:'Market report'},
   {$:{online:'yes',onboarding:'Market report'}},{'@_online':'yes'},
   {'html:onload':null},{_attributes:{onerror:null}}]){
   const row={...base,extra};
   assert.deepEqual(filterTrendObservations([row]),[row],country+' '+JSON.stringify(extra));
   assert.deepEqual(makeTrendSnapshot(country,day,[row]),expected);
  }
 }
});


test('HTML namespaced destination attributes use the same admission rules in six countries',async()=>{
 const day='2026-12-04',safe='https://news.example.com/photo.jpg';
 const attributes=[
  {keys:['html:srcset','html_srcset','htmlSrcset','@_html:srcset','html%3asrcset'],
   accepted:[safe+' 1x, '+safe+' 2x',null],blocked:['/relative.jpg 1x',safe+' 1x, /relative.jpg 2x',safe+' 1x, https://onlyfans.com/photo 2x']},
  {keys:['html:ping','htmlAttributionSrc','@_html:attributionsrc'],
   accepted:[safe+' '+safe,null],blocked:['/relative',safe+' /relative',safe+' https://onlyfans.com/track']},
  {keys:['html:poster','htmlPoster','html:data-original','@_html:longdesc'],
   accepted:[safe,null],blocked:['/relative.jpg','news.example.com/photo.jpg','https://onlyfans.com/photo']},
  {keys:['html:srcdoc','htmlSrcdoc','@_html:srcdoc'],
   accepted:['',null],blocked:['<p>Market report</p>','Market report',true]}
 ];
 for(const country of ['sa','eg','sd','so','dj','km']){
  const base={country,term:'مؤشرات الأسواق',source:'google',observedAt:day+'T10:00:00Z',score:10};
  const expected=makeTrendSnapshot(country,day,[base]);
  assert.equal(expected.terms.length,1);
  const digest=await snapshotDigest(expected);
  for(const {keys,accepted,blocked} of attributes){
   for(const key of keys){
    for(const value of accepted){
     const row={...base,extra:{[key]:value}};
     assert.deepEqual(filterTrendObservations([row]),[row],country+' '+key+' '+JSON.stringify(value));
    }
    for(const value of blocked){
     const row={...base,score:999,extra:{[key]:value}};
     assert.deepEqual(filterTrendObservations([row]),[],country+' '+key+' '+JSON.stringify(value));
     const actual=makeTrendSnapshot(country,day,[base,row]);
     assert.deepEqual(actual,expected);
     assert.equal(await snapshotDigest(actual),digest);
    }
   }
  }
  const prose={...base,extra:{'html:caption':'Market report',htmlVersion:'HTML 5',background:'Market context'}};
  assert.deepEqual(filterTrendObservations([prose]),[prose]);
 }
});


test('explicit zero-opacity title markup is rejected before raw admission in six countries',()=>{
 const blocked=['opacity:0','opacity: .0','opacity:0.00 !important','color:red; opacity:0%;','opacity:-0','opacity:+0.0%','opac/**/ity:0'];
 const visible=['opacity:0.5','opacity:50%','opacity:1','font-weight:400','--opacity:0','opacity:0.01'];
 for(const country of ['sa','eg','sd','so','dj','km']){
  const day='2026-12-04';
  const base={country,term:'مؤشرات الأسواق',source:'google',observedAt:day+'T10:00:00Z',score:10};
  for(const style of blocked){
   const row={...base,term:'<span style="'+style+'">مؤشرات الأسواق</span>',score:999};
   assert.deepEqual(filterTrendObservations([row]),[],country+' '+style);
   assert.deepEqual(makeTrendSnapshot(country,day,[base,row]),makeTrendSnapshot(country,day,[base]));
  }
  for(const style of visible){
   const row={...base,term:'<span style="'+style+'">مؤشرات الأسواق</span>'};
   assert.deepEqual(filterTrendObservations([row]),[row],country+' '+style);
  }
 }
});

test('HTML entity separators cannot conceal excluded betting brands before snapshot admission',async()=>{
 const day='2026-12-04';
 const variants=['bet&middot;365','bet&CenterDot;365','bet&bullet;365',
  'bet&UnderBar;365','bet&plus;365','bet&middot365','bet&amp;CenterDot;365'];
 for(const country of ['sa','eg','sd','so','dj','km']){
  const base={country,term:'مؤشرات الأسواق',source:'google',observedAt:day+'T10:00:00Z',score:10};
  const expected=makeTrendSnapshot(country,day,[base]);
  const digest=await snapshotDigest(expected);
  assert.equal(expected.terms.length,1);
  for(const label of variants){
   for(const row of [{...base,term:label},{...base,description:label},
    {...base,sourceUrl:'https://news.example.com/'+label}]){
    assert.deepEqual(filterTrendObservations([row]),[],country+' '+JSON.stringify(row));
    const actual=makeTrendSnapshot(country,day,[base,{...row,score:999}]);
    assert.deepEqual(actual,expected);
    assert.equal(await snapshotDigest(actual),digest);
   }
  }
  for(const label of ['Marché &middot; économie','Marché &CenterDot; économie',
    'Sports &bullet; actualités','Economic&UnderBar;report','2 &plus; 2']){
   const row={...base,term:label};
   assert.deepEqual(filterTrendObservations([row]),[row],country+' '+label);
   assert.equal(makeTrendSnapshot(country,day,[row]).terms.length,1);
  }
 }
});

test('localized numeral aliases of excluded betting brands fail admission without changing ordinary numbers',async()=>{
 const day='2026-12-04';
 const variants=['bet٣٦٥','bet۳۶۵','bet3٦۵','bet·٣٦٥','بيت٣٦٥','بيت ۳۶۵','بت ٣٦٥','بت۳۶۵'];
 for(const country of ['sa','eg','sd','so','dj','km']){
  const base={country,term:'مؤشرات الأسواق',source:'google',observedAt:day+'T10:00:00Z',score:10};
  const expected=makeTrendSnapshot(country,day,[base]);
  const digest=await snapshotDigest(expected);
  assert.equal(expected.terms.length,1);
  for(const label of variants){
   for(const row of [{...base,term:label},{...base,description:label},
    {...base,sourceUrl:'https://news.example.com/'+encodeURIComponent(label)}]){
    assert.deepEqual(filterTrendObservations([row]),[],country+' '+JSON.stringify(row));
    const actual=makeTrendSnapshot(country,day,[base,{...row,score:999}]);
    assert.deepEqual(actual,expected);
    assert.equal(await snapshotDigest(actual),digest);
   }
  }
  for(const label of ['أخبار ٣٦٥ يومًا','سعر البيت ۳۶۵ ألف ريال','Marché ۳۶۵ jours',
    'wararka ٣٦٥ maalmood','تقرير ٣٦٥','365 days','نتيجة ٣-٦-٥']){
   const row={...base,term:label};
   assert.deepEqual(filterTrendObservations([row]),[row],country+' '+label);
   assert.equal(makeTrendSnapshot(country,day,[row]).terms[0]?.term,label);
  }
 }
});


test('Unicode noncharacters cannot enter raw admission in literal or encoded provider fields',()=>{
 const day='2026-12-04';
 const bad=['\uFDD0','\uFFFF','\u{1FFFE}','&#xFDD0;','&#65535;','\\u{1fffe}','%EF%BF%BE','&amp;#xFDEF;'];
 for(const country of ['sa','eg','sd','so','dj','km']){
  const base={country,term:'مؤشرات الأسواق',source:'google',observedAt:day+'T10:00:00Z',score:10};
  const expected=makeTrendSnapshot(country,day,[base]);
  assert.equal(expected.terms.length,1);
  for(const value of bad){
   for(const fields of [{term:'أخبار '+value},{description:'تقرير '+value},
    {sourceUrl:'https://news.example.com/'+encodeURIComponent(value)},
    {extra:{['label'+value]:'Market report'}}]){
    const row={...base,...fields,score:999};
    assert.deepEqual(filterTrendObservations([row]),[],country+' '+JSON.stringify(fields));
    assert.deepEqual(makeTrendSnapshot(country,day,[base,row]),expected);
   }
  }
  for(const term of ['مؤشرات الأسواق','Marché économique','Wararka maanta','𠮷田','أخبار 📰','نمو 25%']){
   const row={...base,term};
   assert.deepEqual(filterTrendObservations([row]),[row],country+' '+term);
   assert.equal(makeTrendSnapshot(country,day,[row]).terms.length,1);
  }
 }
});
