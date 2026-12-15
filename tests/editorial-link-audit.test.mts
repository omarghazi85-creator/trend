import test from 'node:test';
import assert from 'node:assert/strict';
import {auditEditorialLinks,auditRenderedEditorialCoverage,renderReviewedEditorialCoverage} from '../src/editorial-link-audit.mts';
const root='https://arabiatrend.com';
const native=root+'/arab-trends-now?atn_topic='+'a'.repeat(64);
const focused=(country:string)=>root+'/trend-archive/'+country+'-search-2026-12-06/?atn_item='+'b'.repeat(16);
const article=(hrefs:string[],extra={})=>({url:root+'/archives/88093',title:'تقرير عن الأسواق',status:'publish',reviewed:true,hrefs,countries:['sd'],reviewedLinks:hrefs.map(detailUrl=>({detailUrl,country:'sd',topicMatch:true})),...extra});
const detail=(url:string,extra={})=>({url,title:'الأسواق المحلية',checked:true,country:'sd',...extra});

test('six country detail links and verified native links produce exact reciprocal editorial candidates',()=>{
 for(const country of ['sa','eg','sd','so','dj','km']){
  const url=focused(country);
  const hrefs=[url,url.replace('/?','?'),native,'https://media.example.com/video'];
  const result=auditEditorialLinks([detail(url,{country}),detail(native,{country})],[article(hrefs,{countries:[country],reviewedLinks:hrefs.map(detailUrl=>({detailUrl,country,topicMatch:true}))})]);
  assert.equal(result.articles[0].state,'linked');
  assert.deepEqual(result.articles[0].detailUrls,[url,native]);
  assert.deepEqual(result.reverseLinks,[url,native].map(detailUrl=>({detailUrl,articles:[{url:root+'/archives/88093',title:'تقرير عن الأسواق'}]})));
 }
});
test('ordinary article links, summaries, media and search URLs are not individual trend detail evidence',()=>{
 const result=auditEditorialLinks([detail(native)],[article([root+'/archives/88088',root+'/trend-archive/sd-search-2026-12-06/',root+'/arab-trends-now?country=SD','https://media.example.com/video'])]);
 assert.equal(result.articles[0].state,'missing_verified_detail');
 assert.deepEqual(result.reverseLinks,[]);
});
test('reject unverified, prohibited, ambiguous and spoofed links; never invent a detail from the title',()=>{
 const url=focused('sd'),topic=root+'/trend-archive/topic-'+'c'.repeat(24);
 const bad=[native+'#x',native+'&redirect=x',native.replace('arabiatrend.com','arabiatrend.com.evil.test'),native.replace('https://','https://user@'),url.replace('/?','//?'),url+'%0a'];
 for(const href of bad)assert.equal(auditEditorialLinks([detail(href)],[article([href])]).reverseLinks.length,0);
 for(const row of [detail(url,{checked:false}),detail(url,{title:'onlyfans'})]){
  assert.equal(auditEditorialLinks([row],[article([url])]).articles[0].state,'unverified_detail');
 }
 assert.equal(auditEditorialLinks([detail(url),detail(url,{title:'اقتصاد مصر'})],[article([url])]).reverseLinks.length,0);
 assert.equal(auditEditorialLinks([detail(topic)],[article([topic])]).reverseLinks[0].detailUrl,topic);
 assert.equal(auditEditorialLinks([detail(native)],[article([])]).reverseLinks.length,0);
});
test('only explicitly reviewed published posts are eligible, with bounded samples and no duplicate post identities',()=>{
 const a=article([native]);
 assert.deepEqual(auditEditorialLinks([detail(native)],[article([native],{status:'draft'}),article([native],{reviewed:false})]).articles,[]);
 assert.throws(()=>auditEditorialLinks([detail(native)],Array(6).fill(a)),/editorial_audit_limit/);
 assert.throws(()=>auditEditorialLinks([detail(native)],[article(Array(101).fill(native))]),/editorial_href_limit/);
 assert.throws(()=>auditEditorialLinks([detail(native)],[a,article([native],{url:a.url+'/'})]),/duplicate_editorial_article/);
 assert.equal(auditEditorialLinks([detail(native)],[article([native],{url:'https://evil.example/archives/123'})]).articles.length,0);
});

test('a published link is not sufficient proof of topical and geographic relevance',()=>{
 const url=focused('sd');
 for(const post of [
  article([url],{reviewedLinks:[]}),
  article([url],{reviewedLinks:[{detailUrl:url,country:'sd',topicMatch:false}]}),
  article([url],{countries:['eg']}),
  article([url],{countries:['eg'],reviewedLinks:[{detailUrl:url,country:'eg',topicMatch:true}]}),
  article([url],{countries:['sd','eg'],reviewedLinks:[{detailUrl:url,country:'sd',topicMatch:true},{detailUrl:url,country:'eg',topicMatch:true}]}),
  article([url],{reviewedLinks:[{detailUrl:url,country:'sd',topicMatch:true},{detailUrl:url,country:'sd',topicMatch:false}]})
 ]){
  const result=auditEditorialLinks([detail(url)],[post]);
  assert.equal(result.articles[0].state,'unverified_detail');
  assert.deepEqual(result.reverseLinks,[]);
 }
});
test('focused country must agree with verified metadata and native topic country must not be ambiguous',()=>{
 const url=focused('sd');
 assert.deepEqual(auditEditorialLinks([detail(url,{country:'eg'})],[article([url])]).reverseLinks,[]);
 assert.deepEqual(auditEditorialLinks([detail(native,{country:undefined})],[article([native])]).reverseLinks,[]);
 assert.deepEqual(auditEditorialLinks([detail(native),detail(native,{country:'eg'})],[article([native])]).reverseLinks,[]);
 const approved=article([native],{countries:['eg','sd'],reviewedLinks:[{detailUrl:native,country:'sd',topicMatch:true}]});
 assert.equal(auditEditorialLinks([detail(native)],[approved]).reverseLinks.length,1);
});
test('pair review cannot introduce a link absent from published HTML; review evidence stays bounded',()=>{
 const p=article([],{reviewedLinks:[{detailUrl:native,country:'sd',topicMatch:true}]});
 assert.deepEqual(auditEditorialLinks([detail(native)],[p]).reverseLinks,[]);
 assert.throws(()=>auditEditorialLinks([detail(native)],[article([native],{reviewedLinks:Array(101).fill({detailUrl:native,country:'sd',topicMatch:true})})]),/editorial_review_limit/);
});

test('reviewed coverage renders real descriptive HTML links for the exact six-country detail, not external media',()=>{
 for(const country of ['sa','eg','sd','so','dj','km']){
  const url=focused(country);
  const other=focused(country==='sd'?'eg':'sd');
  const post=article([url,'https://media.example.com/video'],{countries:[country],reviewedLinks:[{detailUrl:url,country,topicMatch:true}]});
  const output=renderReviewedEditorialCoverage(url.replace('/?','?'),[detail(url,{country})],[post]);
  assert.equal(output,'<section class="atn-editorial-coverage" dir="rtl" aria-label="تغطيات صحفية ذات صلة"><h2>تغطيات صحفية ذات صلة</h2><ul><li><a href="'+post.url+'">'+post.title+'</a></li></ul></section>');
  assert.equal(renderReviewedEditorialCoverage(other,[detail(url,{country})],[post]),'');
 }
});
test('coverage rendering omits empty, ambiguous, unreviewed, prohibited and forged article relationships',()=>{
 const url=focused('sd');
 const p=article([url]);
 for(const post of [article([]),article([url],{reviewed:false}),article([url],{status:'draft'}),
  article([url],{countries:['eg']}),article([url],{title:'<img src=x onerror=alert(1)>'}),
  article([url],{url:'https://arabiatrend.com.evil.test/archives/123'}),
  article([url],{reviewedLinks:[{detailUrl:url,country:'sd',topicMatch:false}]})]){
  assert.equal(renderReviewedEditorialCoverage(url,[detail(url)],[post]),'');
 }
 assert.equal(renderReviewedEditorialCoverage(url,[detail(url),detail(url,{title:'موضوع مختلف'})],[p]),'');
 assert.equal(renderReviewedEditorialCoverage(url+'#fragment',[detail(url)],[p]),'');
 assert.equal(renderReviewedEditorialCoverage(native,[detail(native,{checked:false})],[article([native])]),'');
});
test('coverage renders separate reviewed articles at most once, retaining their exact internal URLs',()=>{
 const url=focused('sd');
 const posts=[article([url,url.replace('/?','?')]),article([url],{url:root+'/archives/88094/',title:'تطورات الأسواق المحلية'})];
 const output=renderReviewedEditorialCoverage(url,[detail(url)],posts);
 assert.equal((output.match(/<li>/gu)||[]).length,2);
 assert.ok(output.includes('href="'+posts[0].url+'">'+posts[0].title+'</a>'));
 assert.ok(output.includes('href="'+posts[1].url+'">'+posts[1].title+'</a>'));
 assert.equal(renderReviewedEditorialCoverage(url,[detail(url)],[]),'');
 assert.throws(()=>renderReviewedEditorialCoverage(url,[detail(url)],Array(6).fill(posts[0])),/editorial_audit_limit/);
});

test('conflicting checked country or prohibited title quarantines exact detail regardless of row order',()=>{
 for(const country of ['sa','eg','sd','so','dj','km']){
  const url=focused(country),alias=url.replace('/?','?');
  const good=detail(url,{country});
  const post=article([url],{countries:[country],reviewedLinks:[{detailUrl:url,country,topicMatch:true}]});
  for(const bad of [detail(alias,{country:country==='eg'?'sa':'eg'}),detail(alias,{country,title:'onlyfans'}),detail(alias,{country:undefined})]){
   for(const evidence of [[good,bad],[bad,good],[good,bad,good]]){
    const result=auditEditorialLinks(evidence,[post]);
    assert.equal(result.articles[0].state,'unverified_detail');
    assert.deepEqual(result.reverseLinks,[]);
    assert.equal(renderReviewedEditorialCoverage(url,evidence,[post]),'');
   }
  }
 }
});
test('contradictory checked native details are quarantined without affecting unrelated approved details',()=>{
 const url=focused('sd');
 const evidence=[detail(native),detail(native,{country:undefined}),detail(url)];
 const result=auditEditorialLinks(evidence,[article([native,url])]);
 assert.deepEqual(result.articles[0].detailUrls,[url]);
 assert.deepEqual(result.reverseLinks.map(row=>row.detailUrl),[url]);
});
test('identical reviewed aliases and unchecked observations do not invalidate checked evidence',()=>{
 const url=focused('sd');
 const evidence=[detail(url),detail(url.replace('/?','?')),detail(url,{checked:false,country:'eg'})];
 assert.deepEqual(auditEditorialLinks(evidence,[article([url])]).articles[0].detailUrls,[url]);
});

test('observed random-post variants are diagnosed but never treated as reviewed detail links',()=>{
 const topic=root+'/trend-archive/topic-'+'c'.repeat(24);
 const variants=[native+'&random-post=1',native.replace('?','?random-post=1&'),topic+'?random-post=1'];
 for(const country of ['sa','eg','sd','so','dj','km']){
  const url=focused(country);
  const contaminated=[...variants,url+'&random-post=1',url.replace('?','?random-post=1&')];
  const reviewed=contaminated.map(detailUrl=>({detailUrl,country,topicMatch:true}));
  const post=article([...contaminated,contaminated[0]],{countries:[country],reviewedLinks:reviewed});
  const evidence=[detail(url,{country}),detail(native,{country}),detail(topic,{country}),...contaminated.map(v=>detail(v,{country}))];
  const result=auditEditorialLinks(evidence,[post]);
  assert.equal(result.articles[0].state,'unverified_detail');
  assert.deepEqual(result.articles[0].randomPostDetailUrls,contaminated);
  assert.deepEqual(result.articles[0].detailUrls,[]);
  assert.deepEqual(result.reverseLinks,[]);
  assert.equal(renderReviewedEditorialCoverage(url,evidence,[post]),'');
  const mixed=article([...contaminated,url],{countries:[country],reviewedLinks:[...reviewed,{detailUrl:url,country,topicMatch:true}]});
  const accepted=auditEditorialLinks(evidence,[mixed]);
  assert.equal(accepted.articles[0].state,'linked');
  assert.deepEqual(accepted.articles[0].detailUrls,[url]);
  assert.deepEqual(accepted.articles[0].randomPostDetailUrls,contaminated);
  assert.deepEqual(accepted.reverseLinks.map(entry=>entry.detailUrl),[url]);
 }
});
test('ordinary random article links and ambiguous parameter variants are not classified as trend details',()=>{
 const bad=[root+'/archives/88093?random-post=1',native+'&random-post=1&random-post=1',native+'&random-post=1&extra=x',native+'&random-post=1#fragment',native.replace('arabiatrend.com','evil.example')+'&random-post=1'];
 const result=auditEditorialLinks([detail(native)],[article(bad)]);
 assert.equal(result.articles[0].state,'missing_verified_detail');
 assert.equal(result.articles[0].randomPostDetailUrls,undefined);
 assert.deepEqual(result.reverseLinks,[]);
});

test('percent-encoded random-post aliases are reported without approving or rewriting detail links',()=>{
 const topic=root+'/trend-archive/topic-'+'c'.repeat(24);
 for(const country of ['sa','eg','sd','so','dj','km']){
  for(const url of [focused(country),native,topic]){
   const sep=url.includes('?')?'&':'?';
   const contaminated=['%72andom-post=1','random%2Dpost=1','random-post=%31','%72andom%2dpost=%31'].map(param=>url+sep+param);
   const bad=['random-post=1&random%2Dpost=1','random-post=%2531','random-post%3D1','random-post=%','random-post=1&extra=x','random-post=1#fragment'].map(param=>url+sep+param);
   const hrefs=[...contaminated,...bad];
   const evidence=[detail(url,{country}),...hrefs.map(v=>detail(v,{country}))];
   const post=article(hrefs,{countries:[country],reviewedLinks:hrefs.map(detailUrl=>({detailUrl,country,topicMatch:true}))});
   const result=auditEditorialLinks(evidence,[post]);
   assert.equal(result.articles[0].state,'unverified_detail');
   assert.deepEqual(result.articles[0].randomPostDetailUrls,contaminated);
   assert.deepEqual(result.reverseLinks,[]);
   assert.equal(renderReviewedEditorialCoverage(url,evidence,[post]),'');
   const mixed=article([...hrefs,url],{countries:[country],reviewedLinks:[...post.reviewedLinks,{detailUrl:url,country,topicMatch:true}]});
   const accepted=auditEditorialLinks(evidence,[mixed]);
   assert.deepEqual(accepted.articles[0].detailUrls,[url]);
   assert.deepEqual(accepted.reverseLinks.map(row=>row.detailUrl),[url]);
  }
 }
});

test('withdrawn or conflicting article evidence cannot revive a reverse editorial link',()=>{
 for(const country of ['sa','eg','sd','so','dj','km']){
  const url=focused(country);
  const d=detail(url,{country});
  const approved=article([url],{countries:[country],reviewedLinks:[{detailUrl:url,country,topicMatch:true}]});
  const unrelated={...approved,url:root+'/archives/88094',title:'تغطية مستقلة للأسواق'};
  for(const conflict of [
   {...approved,status:'draft'},
   {...approved,status:'trash'},
   {...approved,reviewed:false},
   {...approved,title:'onlyfans'}
  ]){
   const alias={...conflict,url:approved.url+'/'};
   for(const posts of [[approved,alias,unrelated],[alias,approved,unrelated],[unrelated,approved,alias]]){
    const audited=auditEditorialLinks([d],posts);
    assert.deepEqual(audited.articles.map(row=>row.articleUrl),[unrelated.url]);
    assert.deepEqual(audited.reverseLinks,[{detailUrl:url,articles:[{url:unrelated.url,title:unrelated.title}]}]);
    const html=renderReviewedEditorialCoverage(url,[d],posts);
    assert.ok(!html.includes(approved.url));
    assert.ok(html.includes(unrelated.url));
   }
  }
  assert.deepEqual(auditEditorialLinks([d],[approved]).reverseLinks,[{detailUrl:url,articles:[{url:approved.url,title:approved.title}]}]);
 }
});


test('root-relative observed hrefs resolve only to explicitly reviewed internal details in six countries',()=>{
 for(const country of ['sa','eg','sd','so','dj','km']){
  const url=focused(country),relative=url.slice(root.length);
  const topic=root+'/trend-archive/topic-'+'c'.repeat(24);
  for(const absolute of [url,native,topic]){
   const path=absolute.slice(root.length);
   const d=detail(absolute,{country});
   const reviewedLinks=[{detailUrl:absolute,country,topicMatch:true}];
   const post=article([path],{countries:[country],reviewedLinks});
   const accepted=auditEditorialLinks([d],[post]);
   assert.deepEqual(accepted.articles[0].detailUrls,[absolute]);
   assert.deepEqual(accepted.reverseLinks,[{detailUrl:absolute,articles:[{url:post.url,title:post.title}]}]);
   assert.deepEqual(auditEditorialLinks([d],[{...post,hrefs:[path,absolute]}]).reverseLinks,accepted.reverseLinks);
   assert.ok(renderReviewedEditorialCoverage(absolute,[d],[post]).includes(post.url));
   assert.deepEqual(auditEditorialLinks([d],[{...post,reviewedLinks:[]}]).reverseLinks,[]);
   assert.deepEqual(auditEditorialLinks([d],[{...post,reviewedLinks:[{detailUrl:path,country,topicMatch:true}]}]).reverseLinks,[]);
   assert.deepEqual(auditEditorialLinks([detail(path,{country})],[post]).reverseLinks,[]);
   for(const unsafe of ['//arabiatrend.com'+path,'//evil.example'+path,'/x/..'+path,path.slice(1),'/'+path,path+'#fragment',path.replace('/','/%2f')]){
    assert.deepEqual(auditEditorialLinks([d],[{...post,hrefs:[unsafe]}]).reverseLinks,[],unsafe);
   }
  }
  const contaminated=relative+'&random-post=1';
  const post=article([contaminated],{countries:[country],reviewedLinks:[{detailUrl:url,country,topicMatch:true}]});
  const result=auditEditorialLinks([detail(url,{country})],[post]);
  assert.equal(result.articles[0].state,'unverified_detail');
  assert.deepEqual(result.articles[0].randomPostDetailUrls,[contaminated]);
  assert.deepEqual(result.reverseLinks,[]);
 }
});


test('mixed reviewed and unverified detail links retain specific offline reasons across six countries',()=>{
 for(const country of ['sa','eg','sd','so','dj','km']){
  const approved=focused(country), other=country==='eg'?'sa':'eg';
  const variant=(digit:string)=>approved.replace('b'.repeat(16),digit.repeat(16));
  const missing=variant('1'), conflicting=variant('2'), noReview=variant('3'), rejected=variant('4'), wrongCountry=variant('5');
  const relative=missing.slice(root.length);
  const hrefs=[approved,relative,relative,conflicting,noReview,rejected,wrongCountry,'https://media.example.com/video'];
  const evidence=[detail(approved,{country}),detail(conflicting,{country}),detail(conflicting,{country,title:'عنوان مختلف'}),detail(noReview,{country}),detail(rejected,{country}),detail(wrongCountry,{country})];
  const reviews=[{detailUrl:approved,country,topicMatch:true},{detailUrl:conflicting,country,topicMatch:true},{detailUrl:rejected,country,topicMatch:false},{detailUrl:wrongCountry,country:other,topicMatch:true}];
  const post=article(hrefs,{countries:[country,other],reviewedLinks:reviews});
  const out=auditEditorialLinks(evidence,[post]);
  assert.equal(out.articles[0].state,'linked');
  assert.deepEqual(out.articles[0].detailUrls,[approved]);
  assert.deepEqual(out.articles[0].unverifiedDetails,[{detailUrl:relative,reason:'missing_checked_detail'},{detailUrl:conflicting,reason:'conflicting_checked_detail'},{detailUrl:noReview,reason:'missing_review'},{detailUrl:rejected,reason:'conflicting_review'},{detailUrl:wrongCountry,reason:'country_mismatch'}]);
  assert.deepEqual(out.reverseLinks.map(row=>row.detailUrl),[approved]);
  for(const url of [missing,conflicting,noReview,rejected,wrongCountry])assert.equal(renderReviewedEditorialCoverage(url,evidence,[post]),'');
  assert.equal(auditEditorialLinks([detail(approved,{country})],[article([approved],{countries:[country],reviewedLinks:[reviews[0]]})]).articles[0].unverifiedDetails,undefined);
 }
});

test('control characters and bidi overrides cannot create reciprocal editorial anchor labels',()=>{
 for(const country of ['sa','eg','sd','so','dj','km']){
  const url=focused(country);
  const safeTitle='الأسواق المحلية – Marché local';
  const d=detail(url,{country,title:safeTitle});
  const post=article([url],{title:safeTitle,countries:[country],reviewedLinks:[{detailUrl:url,country,topicMatch:true}]});
  for(const char of ['\u0000','\u000a','\u000d','\u007f','\u0085','\u202a','\u202b','\u202c','\u202d','\u202e']){
   const badTitle='الأسواق'+char+'المحلية';
   const badPost={...post,title:badTitle};
   assert.deepEqual(auditEditorialLinks([d],[badPost]).reverseLinks,[]);
   assert.equal(renderReviewedEditorialCoverage(url,[d],[badPost]),'');
   const badDetail={...d,title:badTitle};
   assert.deepEqual(auditEditorialLinks([badDetail],[post]).reverseLinks,[]);
   assert.equal(renderReviewedEditorialCoverage(url,[badDetail],[post]),'');
   for(const evidence of [[d,badDetail],[badDetail,d]]){
    assert.deepEqual(auditEditorialLinks(evidence,[post]).reverseLinks,[]);
    assert.equal(renderReviewedEditorialCoverage(url,evidence,[post]),'');
   }
  }
  for(const title of [safeTitle,'السوق السعودي','Économie de Djibouti','Suuqa Soomaaliya','الأسواق \u200f المحلية']){
   const validPost={...post,title};
   const validDetail={...d,title};
   assert.equal(auditEditorialLinks([validDetail],[validPost]).reverseLinks.length,1);
   assert.ok(renderReviewedEditorialCoverage(url,[validDetail],[validPost]).includes(title));
  }
 }
});

test('malformed runtime country and review evidence cannot approve an article or crash unrelated coverage',()=>{
 for(const country of ['sa','eg','sd','so','dj','km']){
  const url=focused(country);
  const d=detail(url,{country});
  const good=article([url],{countries:[country],reviewedLinks:[{detailUrl:url,country,topicMatch:true}]});
  const unrelated={...good,url:root+'/archives/88094',title:'تغطية مستقلة للأسواق'};
  const malformed=[
   {countries:country},{countries:{0:country,length:1}},{countries:null},{countries:[country,'xx']},
   {reviewedLinks:null},{reviewedLinks:'x'},{reviewedLinks:{}},
   {reviewedLinks:[...good.reviewedLinks,null]},{reviewedLinks:[...good.reviewedLinks,{}]},
   {reviewedLinks:[...good.reviewedLinks,[]]},{reviewedLinks:[...good.reviewedLinks,{detailUrl:42}]}
  ];
  for(const extra of malformed){
   const bad={...good,...extra} as unknown as typeof good;
   assert.deepEqual(auditEditorialLinks([d],[bad]).reverseLinks,[]);
   for(const posts of [[good,{...bad,url:good.url+'/'},unrelated],[bad,good,unrelated]]){
    assert.deepEqual(auditEditorialLinks([d],posts).reverseLinks,[{detailUrl:url,articles:[{url:unrelated.url,title:unrelated.title}]}]);
    const html=renderReviewedEditorialCoverage(url,[d],posts);
    assert.ok(!html.includes(good.url));
    assert.ok(html.includes(unrelated.url));
   }
  }
  assert.deepEqual(auditEditorialLinks([d],[good]).reverseLinks,[{detailUrl:url,articles:[{url:good.url,title:good.title}]}]);
 }
});


test('malformed evidence rows and href containers isolate only the affected identity in six countries',()=>{
 for(const country of ['sa','eg','sd','so','dj','km']){
  const url=focused(country), d=detail(url,{country});
  const good=article([url],{countries:[country],reviewedLinks:[{detailUrl:url,country,topicMatch:true}]});
  const unrelated={...good,url:root+'/archives/88094',title:'تغطية مستقلة للأسواق'};
  const expected=[{detailUrl:url,articles:[{url:good.url,title:good.title}]}];
  for(const bad of [null,42,false,'bad',[],{}]){
   for(const [details,posts] of [
    [[bad,d],[bad,good]],[[d,bad],[good,bad]]
   ]){
    const ds=details as unknown as typeof d[];
    const ps=posts as unknown as typeof good[];
    assert.deepEqual(auditEditorialLinks(ds,ps).reverseLinks,expected);
    assert.ok(renderReviewedEditorialCoverage(url,ds,ps).includes(good.url));
   }
  }
  for(const hrefs of [null,{},'bad',42,false,undefined]){
   const invalid={...good,url:good.url+'/',hrefs} as unknown as typeof good;
   for(const posts of [[good,invalid,unrelated],[invalid,unrelated,good]]){
    const result=auditEditorialLinks([d],posts);
    assert.deepEqual(result.reverseLinks,[{detailUrl:url,articles:[{url:unrelated.url,title:unrelated.title}]}]);
    assert.ok(!renderReviewedEditorialCoverage(url,[d],posts).includes(good.url));
   }
  }
  assert.throws(()=>auditEditorialLinks([d],[{...good,hrefs:Array(101).fill(url)}]),/editorial_href_limit/);
  assert.throws(()=>auditEditorialLinks(null as unknown as typeof d[],[good]),/editorial_audit_limit/);
  assert.throws(()=>auditEditorialLinks([d],null as unknown as typeof good[]),/editorial_audit_limit/);
 }
});

test('malformed individual hrefs quarantine the article identity without suppressing independent coverage',()=>{
 for(const country of ['sa','eg','sd','so','dj','km']){
  const url=focused(country),d=detail(url,{country});
  const good=article([url],{countries:[country],reviewedLinks:[{detailUrl:url,country,topicMatch:true}]});
  const unrelated={...good,url:root+'/archives/88094',title:'تغطية مستقلة للأسواق'};
  const expected=[{detailUrl:url,articles:[{url:unrelated.url,title:unrelated.title}]}];
  for(const href of [null,undefined,42,false,{},[], 'x'.repeat(2049)]){
   const malformed={...good,hrefs:[url,href]} as unknown as typeof good;
   assert.deepEqual(auditEditorialLinks([d],[malformed]).reverseLinks,[]);
   const alias={...malformed,url:good.url+'/'};
   for(const posts of [[good,alias,unrelated],[alias,unrelated,good]]){
    assert.deepEqual(auditEditorialLinks([d],posts).reverseLinks,expected);
    const html=renderReviewedEditorialCoverage(url,[d],posts);
    assert.ok(!html.includes(good.url));assert.ok(html.includes(unrelated.url));
   }
  }
  // Normal media links remain separate and do not invalidate a reviewed link.
  assert.equal(auditEditorialLinks([d],[{...good,hrefs:[url,'https://media.example.com/video','']}]).reverseLinks.length,1);
 }
});


test('sparse runtime evidence quarantines the affected identity without interrupting independent coverage',()=>{
 for(const country of ['sa','eg','sd','so','dj','km']){
  const url=focused(country),d=detail(url,{country});
  const good=article([url],{countries:[country],reviewedLinks:[{detailUrl:url,country,topicMatch:true}]});
  const other={...good,url:root+'/archives/88094',title:'تغطية مستقلة للأسواق'};
  const expected=[{detailUrl:url,articles:[{url:other.url,title:other.title}]}];
  // Runtime arrays can contain holes even though JSON round trips turn them into nulls.
  for(const slot of [0,1]){
   const countries=Array<string>(2);
   countries[slot]=country;
   const reviewedLinks=Array<(typeof good.reviewedLinks)[number]>(2);
   reviewedLinks[slot]=good.reviewedLinks[0];
   for(const bad of [{...good,countries},{...good,reviewedLinks}]){
    assert.deepEqual(auditEditorialLinks([d],[bad]).reverseLinks,[]);
    for(const posts of [[good,{...bad,url:good.url+'/'},other],[bad,other,good]]){
     assert.deepEqual(auditEditorialLinks([d],posts).reverseLinks,expected);
     const html=renderReviewedEditorialCoverage(url,[d],posts);
     assert.ok(!html.includes(good.url));assert.ok(html.includes(other.url));
    }
   }
  }
  assert.equal(auditEditorialLinks([d],[good]).reverseLinks.length,1);
 }
});

test('malformed unrelated review evidence cannot authorize a reverse link in any of the six countries',()=>{
 for(const country of ['sa','eg','sd','so','dj','km']){
  const url=focused(country),d=detail(url,{country});
  const pair={detailUrl:url,country,topicMatch:true};
  const otherPair={detailUrl:'https://media.example.com/video',country,topicMatch:true};
  const good=article([url],{countries:[country],reviewedLinks:[pair]});
  const independent={...good,url:root+'/archives/88094',title:'تغطية مستقلة للأسواق'};
  const expected=[{detailUrl:url,articles:[{url:independent.url,title:independent.title}]}];
  for(const malformed of [
   {...otherPair,detailUrl:'x'.repeat(241)},
   {...otherPair,country:'xx'},
   {...otherPair,country:undefined},
   {...otherPair,topicMatch:'true'},
   {...otherPair,topicMatch:undefined}
  ]){
   const bad={...good,reviewedLinks:[pair,malformed]} as unknown as typeof good;
   assert.deepEqual(auditEditorialLinks([d],[bad]).reverseLinks,[]);
   for(const posts of [[good,{...bad,url:good.url+'/'},independent],[bad,independent,good]]){
    assert.deepEqual(auditEditorialLinks([d],posts).reverseLinks,expected);
    const html=renderReviewedEditorialCoverage(url,[d],posts);
    assert.ok(!html.includes(good.url));
    assert.ok(html.includes(independent.url));
   }
  }
  assert.equal(auditEditorialLinks([d],[good]).reverseLinks.length,1);
  assert.equal(auditEditorialLinks([d],[{...good,reviewedLinks:[pair,otherPair]}]).reverseLinks.length,1);
  assert.equal(auditEditorialLinks([d],[{...good,reviewedLinks:[{...pair,topicMatch:false}]}]).articles[0].state,'unverified_detail');
 }
});

test('batch rendering preserves the single-detail HTML and diagnostics across six countries',()=>{
 const countries=['sa','eg','sd','so','dj','km'];
 const rows=countries.flatMap(country=>[detail(focused(country),{country}),detail(focused(country).replace('b'.repeat(16),'1'.repeat(16)),{country})]);
 const blocked=focused('sd').replace('b'.repeat(16),'2'.repeat(16));
 const missing=focused('so').replace('b'.repeat(16),'3'.repeat(16));
 const contaminated=focused('km')+'&random-post=1';
 const evidence=[...rows,detail(blocked),detail(blocked,{title:'عنوان متعارض'})];
 const links=rows.map(row=>({detailUrl:row.url,country:row.country,topicMatch:true}));
 const post=article([...rows.map(row=>row.url),blocked,missing,contaminated,'https://media.example.com/video'],{
  title:'تغطية الأسواق & الاقتصاد',countries,
  reviewedLinks:[...links,{detailUrl:blocked,country:'sd',topicMatch:true}]
 });
 const original=auditEditorialLinks(evidence,[post]);
 const batch=auditRenderedEditorialCoverage(evidence,[post]);
 assert.deepEqual(batch.articles,original.articles);
 assert.deepEqual(batch.reverseLinks.map(({html,...group})=>group),original.reverseLinks);
 assert.equal(batch.reverseLinks.length,12);
 for(const group of batch.reverseLinks){
  assert.equal(group.html,renderReviewedEditorialCoverage(group.detailUrl,evidence,[post]));
  assert.ok(group.html.includes('الأسواق &amp; الاقتصاد'));
  assert.ok(!group.html.includes('media.example.com'));
 }
 assert.ok(batch.articles[0].randomPostDetailUrls?.includes(contaminated));
 assert.ok(batch.articles[0].unverifiedDetails?.some(row=>row.detailUrl===blocked));
 assert.ok(batch.articles[0].unverifiedDetails?.some(row=>row.detailUrl===missing));
 assert.deepEqual(auditRenderedEditorialCoverage(evidence,[]).reverseLinks,[]);
 assert.throws(()=>auditRenderedEditorialCoverage(evidence,Array(6).fill(post)),/editorial_audit_limit/);
});
