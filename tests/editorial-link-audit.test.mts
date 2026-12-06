import test from 'node:test';
import assert from 'node:assert/strict';
import {auditEditorialLinks} from '../src/editorial-link-audit.mts';
const root='https://arabiatrend.com';
const native=root+'/arab-trends-now?atn_topic='+'a'.repeat(64);
const focused=(country:string)=>root+'/trend-archive/'+country+'-search-2026-12-06/?atn_item='+'b'.repeat(16);
const article=(hrefs:string[],extra={})=>({url:root+'/archives/88093',title:'تقرير عن الأسواق',status:'publish',reviewed:true,hrefs,...extra});
const detail=(url:string,extra={})=>({url,title:'الأسواق المحلية',checked:true,...extra});

test('six country detail links and verified native links produce exact reciprocal editorial candidates',()=>{
 for(const country of ['sa','eg','sd','so','dj','km']){
  const url=focused(country);
  const result=auditEditorialLinks([detail(url),detail(native)],[article([url,url.replace('/?','?'),native,'https://media.example.com/video'])]);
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
