import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const script=readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
function element(tag='div'){
  const listeners=new Map();
  return {
    tagName:tag,children:[],value:'',textContent:'',hidden:false,disabled:false,
    attributes:{},className:'',href:'',rel:'',target:'',
    addEventListener(name,fn){listeners.set(name,fn);},
    dispatch(name,event={}){const fn=listeners.get(name);assert.ok(fn,'handler '+name);return fn(event);},
    append(...nodes){this.children.push(...nodes);},
    replaceChildren(...nodes){this.children=[...nodes];},
    setAttribute(name,value){this.attributes[name]=value;},
  };
}
function setup(pages,overrides={}){
  const ids=['countries','countrySelect','query','results','status','typeSelect','loadMore','searchBtn'];
  const nodes=Object.fromEntries(ids.map(id=>[id,element()]));
  const requests=[];
  const fetch=async(url)=>{
    requests.push(url);
    const page=Number(new URL(url,'https://preview.example').searchParams.get('page'));
    const body=pages[page-1];
    if(!body)return {ok:false,json:async()=>({})};
    return {ok:true,status:200,headers:new Headers(),json:async()=>body};
  };
  runInNewContext(script,{
    document:{getElementById:id=>nodes[id],createElement:element},
    fetch,AbortController,setTimeout,clearTimeout,Set,Boolean,Array,String,
    ...overrides,
  });
  return {nodes,requests};
}
const page=(number,items,hasMore)=>({
  scope:'latest_archived_pages_only',page:number,items,has_more:hasMore,
});
const item=(slug,title,country,kind='search')=>({
  link:'https://arabiatrend.com/trend-archive/'+slug,title,country,kind,date:/^[a-z]{2}-(?:search|music|week)-(\d{4}-\d{2}-\d{2})(?:-[a-z0-9]+)*$/u.exec(slug)?.[1]??'2026-11-16'
});
const flush=async()=>{for(let i=0;i<8;i++)await Promise.resolve();};

test('loads another batch once, removes duplicates, then hides button',async()=>{
  const first=item('sa-search-2026-11-16','السعودية اليوم','السعودية');
  const second=item('ma-search-2026-11-16','المغرب اليوم','المغرب');
  const {nodes,requests}=setup([page(1,[first],true),page(2,[first,second],false)]);
  await flush();
  assert.equal(nodes.results.children.length,1);
  assert.equal(nodes.loadMore.hidden,false);
  await nodes.loadMore.dispatch('click');
  await flush();
  assert.deepEqual(requests,['/.netlify/functions/archive?page=1','/.netlify/functions/archive?page=2']);
  assert.equal(nodes.results.children.length,2);
  assert.equal(nodes.loadMore.hidden,true);
  nodes.countrySelect.value='المغرب';
  nodes.countrySelect.dispatch('change');
  assert.equal(nodes.results.children.length,1);
  assert.equal(nodes.results.children[0].children[1].textContent,'المغرب اليوم');
});

test('invalid archive response does not display untrusted or mismatched data',async()=>{
  const {nodes}=setup([page(3,[item('sa-search','عنوان','السعودية')],false)]);
  await flush();
  assert.equal(nodes.results.children.length,0);
  assert.match(nodes.status.textContent,/تعذر تحميل/);
  assert.equal(nodes.loadMore.hidden,false);
  assert.equal(nodes.loadMore.disabled,false);
});

test('invalid link is excluded and title search is case-normalized',async()=>{
  const safe=item('eg-search-2026','Cairo Trends','مصر');
  const unsafe={...safe,link:'https://example.org/trend-archive/eg-search'};
  const {nodes}=setup([page(1,[unsafe,safe],false)]);
  await flush();
  assert.equal(nodes.results.children.length,1);
  nodes.query.value='cairo';
  nodes.searchBtn.dispatch('click');
  assert.equal(nodes.results.children.length,1);
  nodes.query.value='absent';
  nodes.searchBtn.dispatch('click');
  assert.equal(nodes.results.children.length,0);
});

test('Arabic search ignores diacritics and common alef/ya variants',async()=>{
  const {nodes}=setup([page(1,[item('eg-search-2026','أخبار الرِياض ومُنتدى الهدى','مصر')],false)]);
  await flush();
  nodes.query.value='اخبار الرياض';
  nodes.searchBtn.dispatch('click');
  assert.equal(nodes.results.children.length,1);
  nodes.query.value='الهدي';
  nodes.searchBtn.dispatch('click');
  assert.equal(nodes.results.children.length,1);
});

test('external archive interface offers all 22 Arab countries without requiring published records',async()=>{
 const {nodes}=setup([page(1,[],false)]);
 await flush();
 assert.equal(nodes.countries.children.length,22);
 const countries=nodes.countries.children.map(b=>b.textContent);
 for(const name of ['السعودية','مصر','السودان','الصومال','جيبوتي','جزر القمر'])assert.ok(countries.includes(name));
 assert.match(nodes.status.textContent,/لا توجد نتائج/);
});

test('cross-page archive dedup preserves canonical details for six countries and rejects altered destinations',async()=>{
 const entries=[['sa','السعودية'],['eg','مصر'],['sd','السودان'],['so','الصومال'],['dj','جيبوتي'],['km','جزر القمر']];
 const originals=entries.map(([code,name],i)=>{
  const row=item(code+'-search-2026-11-26','حصيلة '+name,name);
  return i%2===0?{...row,link:row.link+'/'}:row;
 });
 const duplicates=originals.map(row=>({...row,link:row.link.endsWith('/')?row.link.slice(0,-1):row.link+'/'}));
 const malformed=originals.flatMap(row=>['?redirect=external','#section','/nested','/../other','%2f','\n'].map(suffix=>({...row,link:row.link.replace(/\/$/u,'')+suffix})));
 const {nodes,requests}=setup([page(1,[...malformed,...originals],true),page(2,duplicates,false)]);
 await flush();
 assert.deepEqual(nodes.results.children.map(n=>n.href),originals.map(row=>row.link));
 await nodes.loadMore.dispatch('click');
 await flush();
 assert.deepEqual(nodes.results.children.map(n=>n.href),originals.map(row=>row.link));
 assert.equal(requests.length,2);
 for(const row of originals){
  nodes.countrySelect.value=row.country;
  nodes.countrySelect.dispatch('change');
  assert.equal(nodes.results.children.length,1,row.country);
  assert.equal(nodes.results.children[0].href,row.link);
 }
});

test('country and kind must match archive routes before cross-page deduplication',async()=>{
 const entries=[['sa','السعودية'],['eg','مصر'],['sd','السودان'],['so','الصومال'],['dj','جيبوتي'],['km','جزر القمر']];
 const valid=entries.flatMap(([code,name])=>[
  item(code+'-search-2026-11-26','بحث '+name,name),
  item(code+'-music-2026-11-26','موسيقى '+name,name,'music'),
  item(code+'-week-2026-11-26','أسبوع '+name,name,'weekly')
 ]);
 const topic=item('topic-ab12','ملف موضوع','','topic');
 const invalid=valid.flatMap(row=>[
  {...row,country:row.country==='مصر'?'السودان':'مصر'},
  {...row,kind:row.kind==='search'?'weekly':'search'},
  {...row,title:' '}
 ]);
 invalid.push({...topic,country:'جيبوتي'}, {...topic,kind:'search'},item('xx-search-2026-11-26','عنوان','مصر'));
 const {nodes,requests}=setup([page(1,invalid,true),page(2,[...valid,topic],false)]);
 await flush();
 assert.equal(nodes.results.children.length,0);
 await nodes.loadMore.dispatch('click');
 await flush();
 assert.equal(requests.length,2);
 assert.deepEqual(nodes.results.children.map(n=>n.href),[...valid,topic].map(row=>row.link));
 for(const [,name] of entries){
  nodes.countrySelect.value=name;
  nodes.countrySelect.dispatch('change');
  assert.deepEqual(nodes.results.children.map(n=>n.href),valid.filter(row=>row.country===name).map(row=>row.link));
  nodes.typeSelect.value='weekly';
  nodes.typeSelect.dispatch('change');
  assert.equal(nodes.results.children.length,1);
  assert.match(nodes.results.children[0].href,/-week-/);
  nodes.typeSelect.value='';
  nodes.typeSelect.dispatch('change');
 }
});

test('archive search and card metadata use validated country even when title omits it',async()=>{
 const entries=[['sa','السعودية'],['eg','مصر'],['sd','السودان'],['so','الصومال'],['dj','جيبوتي'],['km','جزر القمر']];
 const rows=entries.map(([code,name])=>item(code+'-search-2026-11-26','حصيلة اليوم',name));
 const topic=item('topic-ab12','ملف موضوع','','topic');
 const {nodes,requests}=setup([page(1,[...rows,topic],false)]);
 await flush();
 assert.equal(nodes.results.children[6].children[0].textContent,'ملف موضوع');
 for(const row of rows){
  nodes.query.value=row.country;
  nodes.searchBtn.dispatch('click');
  assert.equal(nodes.results.children.length,1,row.country);
  assert.equal(nodes.results.children[0].href,row.link);
  assert.equal(nodes.results.children[0].children[0].textContent,row.country+' · كلمات البحث');
  assert.equal(nodes.results.children[0].children[1].textContent,row.title);
 }
 nodes.query.value='مصر';
 nodes.countrySelect.value='السعودية';
 nodes.countrySelect.dispatch('change');
 assert.equal(nodes.results.children.length,0);
 nodes.countrySelect.value='';
 nodes.countrySelect.dispatch('change');
 assert.equal(nodes.results.children[0].href,rows[1].link);
 nodes.typeSelect.value='weekly';
 nodes.typeSelect.dispatch('change');
 assert.equal(nodes.results.children.length,0);
 assert.equal(requests.length,1);
});

test('combined title and country search tolerates reordered words and whitespace without new requests',async()=>{
 const entries=[['sa','السعودية'],['eg','مصر'],['sd','السودان'],['so','الصومال'],['dj','جيبوتي'],['km','جزر القمر']];
 // The proxy strips bidi controls from titles; search still tolerates all copied controls.
 const rows=entries.map(([code,name])=>item(code+'-search-2026-11-26','أخبار الرياضة',name));
 const other=item('km-week-2026-11-26','حصيلة الاقتصاد','جزر القمر','weekly');
 const topic=item('topic-ab12','أخبار الرياضة','','topic');
 const {nodes,requests}=setup([page(1,[...rows,other,topic],false)]);
 await flush();
 for(const row of rows){
  for(const query of [row.country+'   اخبار الرياضة','الرياضة '+row.country+' اخبار']){
   nodes.query.value=query;
   nodes.searchBtn.dispatch('click');
   assert.deepEqual(nodes.results.children.map(n=>n.href),[row.link]);
  }
 }
 nodes.query.value='جزر القمر الرياضة مجهول';
 nodes.searchBtn.dispatch('click');
 assert.equal(nodes.results.children.length,0);
 nodes.query.value='جزر القمر الرياضة';
 nodes.typeSelect.value='weekly';
 nodes.typeSelect.dispatch('change');
 assert.equal(nodes.results.children.length,0);
 nodes.typeSelect.value='';
 nodes.countrySelect.value='مصر';
 nodes.countrySelect.dispatch('change');
 assert.equal(nodes.results.children.length,0);
 nodes.countrySelect.value='';
 nodes.countrySelect.dispatch('change');
 assert.equal(nodes.results.children[0].href,rows[5].link);
 nodes.query.value='   ';
 nodes.searchBtn.dispatch('click');
 assert.equal(nodes.results.children.length,8);
 assert.equal(requests.length,1);
});

test('natural country and category queries tolerate punctuation without fetching again',async()=>{
 const entries=[['sa','السعودية'],['eg','مصر'],['sd','السودان'],['so','الصومال'],['dj','جيبوتي'],['km','جزر القمر']];
 const rows=entries.flatMap(([code,name])=>[
  item(code+'-search-2026-11-26','أخبار الرياضة',name),
  item(code+'-week-2026-11-26','أخبار الرياضة',name,'weekly')
 ]);
 const topic=item('topic-ab12','في المدينة','','topic');
 const {nodes,requests}=setup([page(1,[...rows,topic],false)]);
 await flush();
 for(const [code,name] of entries){
  for(const query of ['أخبار الرياضة في '+name+'؟','كلمات البحث، '+name+' - الرياضة']){
   nodes.query.value=query;
   nodes.searchBtn.dispatch('click');
   const expected=rows.filter(row=>row.country===name&&(query.includes('البحث')?row.kind==='search':true));
   assert.deepEqual(nodes.results.children.map(n=>n.href),expected.map(row=>row.link));
  }
  nodes.query.value='حصيلة أسبوعية: '+name;
  nodes.searchBtn.dispatch('click');
  assert.deepEqual(nodes.results.children.map(n=>n.href),[rows.find(row=>row.country===name&&row.kind==='weekly').link]);
 }
 nodes.query.value='في';
 nodes.searchBtn.dispatch('click');
 assert.deepEqual(nodes.results.children.map(n=>n.href),[topic.link]);
 nodes.query.value='كلمات البحث، السودان';
 nodes.typeSelect.value='weekly';
 nodes.typeSelect.dispatch('change');
 assert.equal(nodes.results.children.length,0);
 assert.equal(requests.length,1);
});

test('copied Arabic titles and country queries ignore invisible Unicode formatting only for search',async()=>{
 const entries=[['sa','السعودية'],['eg','مصر'],['sd','السودان'],['so','الصومال'],['dj','جيبوتي'],['km','جزر القمر']];
 const controls=['\u061c','\u200c','\u200d','\u200e','\u200f','\u202a','\u202b','\u202c','\u202d','\u202e','\u2066','\u2067','\u2068','\u2069','\ufeff','\u200b','\u00ad','\u2060','\u034f','\u180e','\ufe0f','\u2063','\u{e0001}'];
 const rows=entries.map(([code,name])=>item(code+'-search-2026-11-26','أخ\u200dبار الر\u200cياضة',name));
 const {nodes,requests}=setup([page(1,rows,false)]);
 await flush();
 for(const row of rows){
  for(const mark of controls){
   nodes.query.value='اخبار الرياضة '+row.country.slice(0,1)+mark+row.country.slice(1);
   nodes.searchBtn.dispatch('click');
   assert.deepEqual(nodes.results.children.map(n=>n.href),[row.link]);
   assert.equal(nodes.results.children[0].children[1].textContent,row.title);
  }
 }
 nodes.query.value='اخبار الرياضة السودان مجهول';
 nodes.searchBtn.dispatch('click');
 assert.equal(nodes.results.children.length,0);
 nodes.query.value='اخبار الرياضة السودان';
 nodes.countrySelect.value='مصر';
 nodes.countrySelect.dispatch('change');
 assert.equal(nodes.results.children.length,0);
 assert.equal(requests.length,1);
});

test('failed initial archive stays distinguishable from empty results until a manual retry succeeds',async()=>{
 const rows=[['sa','السعودية'],['eg','مصر'],['sd','السودان'],['so','الصومال'],['dj','جيبوتي'],['km','جزر القمر']].map(([code,name])=>item(code+'-search-2026-11-26','حصيلة اليوم',name));
 const pages=[null];
 const {nodes,requests}=setup(pages);
 await flush();
 for(const row of rows){
  nodes.countrySelect.value=row.country;
  nodes.countrySelect.dispatch('change');
  nodes.query.value='حصيلة';
  nodes.searchBtn.dispatch('click');
  assert.match(nodes.status.textContent,/تعذر تحميل أحدث/);
  assert.equal(nodes.results.children.length,0);
 }
 assert.equal(requests.length,1);
 assert.equal(nodes.loadMore.hidden,false);
 pages[0]=page(1,rows,false);
 await nodes.loadMore.dispatch('click');
 assert.equal(nodes.results.children[0].href,rows[5].link);
 assert.doesNotMatch(nodes.status.textContent,/تعذر تحميل/);
 assert.equal(nodes.loadMore.hidden,true);
 assert.deepEqual(requests,['/.netlify/functions/archive?page=1','/.netlify/functions/archive?page=1']);
});

test('malformed pagination flag does not advance or admit rows; filters retain retry status and original links',async()=>{
 const first=item('sd-search-2026-11-26','حصيلة اليوم','السودان');
 const second=item('so-search-2026-11-26','حصيلة اليوم','الصومال');
 const pages=[page(1,[first],true),page(2,[second],'false')];
 const {nodes,requests}=setup(pages);
 await flush();
 await nodes.loadMore.dispatch('click');
 assert.deepEqual(nodes.results.children.map(n=>n.href),[first.link]);
 nodes.query.value='السودان';
 nodes.searchBtn.dispatch('click');
 assert.match(nodes.status.textContent,/تعذر تحميل الدفعة التالية/);
 assert.equal(nodes.results.children[0].href,first.link);
 assert.equal(nodes.loadMore.hidden,false);
 assert.equal(requests.length,2);
 pages[1]=page(2,[second],false);
 await nodes.loadMore.dispatch('click');
 nodes.query.value='';
 nodes.searchBtn.dispatch('click');
 assert.deepEqual(nodes.results.children.map(n=>n.href),[first.link,second.link]);
 assert.doesNotMatch(nodes.status.textContent,/تعذر تحميل/);
 assert.equal(nodes.loadMore.hidden,true);
 assert.deepEqual(requests,['/.netlify/functions/archive?page=1','/.netlify/functions/archive?page=2','/.netlify/functions/archive?page=2']);
});

test('invalid or mismatched archive dates cannot reserve a detail link',async()=>{
 const entries=[['sa','السعودية'],['eg','مصر'],['sd','السودان'],['so','الصومال'],['dj','جيبوتي'],['km','جزر القمر']];
 const valid=entries.flatMap(([code,name])=>[['search','search'],['music','music'],['week','weekly']].map(([route,kind])=>({...item(code+'-'+route+'-2026-11-26','حصيلة '+name,name,kind),date:'2026-11-26'})));
 const invalid=valid.flatMap(row=>[undefined,null,123,{},'2026-02-30','2026-11-25','2026-11-26\n','2026-11-26T00:00:00Z'].map(date=>({...row,date})));
 const legacy=item('sd-search-2026','حصيلة سابقة','السودان');
 const topic=item('topic-ab12','ملف موضوع','','topic');
 const {nodes,requests}=setup([page(1,invalid.slice(0,100),true),page(2,invalid.slice(100),true),page(3,[...valid,legacy,topic],false)]);
 await flush();
 assert.equal(nodes.results.children.length,0);
 await nodes.loadMore.dispatch('click');
 assert.equal(nodes.results.children.length,0);
 await nodes.loadMore.dispatch('click');
 assert.deepEqual(nodes.results.children.map(n=>n.href),[...valid,legacy,topic].map(row=>row.link));
 assert.deepEqual(nodes.results.children.map(n=>n.children[2].textContent),[...valid,legacy,topic].map(row=>row.date));
 for(const [,name] of entries){nodes.countrySelect.value=name;nodes.countrySelect.dispatch('change');assert.deepEqual(nodes.results.children.map(n=>n.href),[...valid,legacy].filter(row=>row.country===name).map(row=>row.link));}
 assert.equal(requests.length,3);
});

test('invisible-only archive titles cannot reserve valid detail links',async()=>{
 const entries=[['sa','السعودية'],['eg','مصر'],['sd','السودان'],['so','الصومال'],['dj','جيبوتي'],['km','جزر القمر']];
 const rows=entries.map(([code,name])=>item(code+'-search-2026-11-26','أخ\u200dبار '+name,name));
 const invalid=rows.flatMap(row=>['\u200b','\u200f\u202e','\u064b\u0651','\u00ad\u2060','\u0000',' \u0640 \u200d ','\ufe0f'].map(title=>({...row,title})));
 const {nodes,requests}=setup([page(1,invalid,true),page(2,rows,false)]);
 await flush();
 assert.equal(nodes.results.children.length,0);
 await nodes.loadMore.dispatch('click');
 assert.deepEqual(nodes.results.children.map(n=>n.href),rows.map(row=>row.link));
 assert.deepEqual(nodes.results.children.map(n=>n.children[1].textContent),rows.map(row=>row.title));
 assert.equal(requests.length,2);
});


test('search folds French accents and common Arabic spelling without modifying six country links',async()=>{
 const fixtures=[["sa","السعودية","أخبار الصناعة","اخبار الصناعه"],["eg","مصر","خريطة القاهرة","خريطه القاهره"],["sd","السودان","حركة الأسواق","حركه الاسواق"],["so","الصومال","Cafés et économie","cafes economie"],["dj","جيبوتي","Économie et coopération","economie cooperation"],["km","جزر القمر","Cœur et région","coeur region"]];
 const rows=fixtures.map(([code,country,title])=>item(code+'-search-2026-11-26',title,country));
 const {nodes,requests}=setup([page(1,rows,false)]);
 await flush();
 for(const [index,[code,country,title,query]] of fixtures.entries()){
  nodes.query.value=query+' '+country;
  nodes.searchBtn.dispatch('click');
  assert.deepEqual(nodes.results.children.map(n=>n.href),[rows[index].link],code);
  assert.equal(nodes.results.children[0].children[1].textContent,title,code);
 }
 nodes.query.value='نتيجة غير موجودة';
 nodes.searchBtn.dispatch('click');
 assert.equal(nodes.results.children.length,0);
 assert.deepEqual(requests,['/.netlify/functions/archive?page=1']);
});


test('oversized archive page cannot advance the cursor or replace six country results',async()=>{
 const entries=[['sa','السعودية'],['eg','مصر'],['sd','السودان'],['so','الصومال'],['dj','جيبوتي'],['km','جزر القمر']];
 const rows=entries.map(([code,name])=>item(code+'-search-2026-11-26','حصيلة '+name,name));
 const next=Array.from({length:100},(_,i)=>{
  const [code,name]=entries[i%entries.length];
  return item(code+'-week-2026-11-25-'+i,'حصيلة أسبوعية '+name,name,'weekly');
 });
 const overflow=item('sd-music-2026-11-25','حصيلة إضافية','السودان','music');
 const pages=[page(1,rows,true),page(2,[...next,overflow],false)];
 const {nodes,requests}=setup(pages);
 await flush();
 await nodes.loadMore.dispatch('click');
 assert.deepEqual(nodes.results.children.map(n=>n.href),rows.map(row=>row.link));
 assert.match(nodes.status.textContent,/تعذر تحميل الدفعة التالية/);
 assert.equal(nodes.loadMore.hidden,false);
 assert.equal(nodes.loadMore.disabled,false);
 pages[1]=page(2,next,false);
 await nodes.loadMore.dispatch('click');
 assert.deepEqual(nodes.results.children.map(n=>n.href),[...rows,...next].map(row=>row.link));
 assert.doesNotMatch(nodes.status.textContent,/تعذر تحميل/);
 assert.equal(nodes.loadMore.hidden,true);
 assert.deepEqual(requests,['/.netlify/functions/archive?page=1','/.netlify/functions/archive?page=2','/.netlify/functions/archive?page=2']);
});

test('oversized and control-bearing titles cannot reserve six country detail links',async()=>{
 const entries=[['sa','السعودية'],['eg','مصر'],['sd','السودان'],['so','الصومال'],['dj','جيبوتي'],['km','جزر القمر']];
 const rows=entries.map(([code,name])=>item(code+'-search-2026-11-26','أ'.repeat(239)+'🌍',name));
 const invalid=rows.flatMap(row=>['أ'.repeat(241),'🌍'.repeat(241),'حصيلة\u0000 اليوم','حصيلة\u001b اليوم','حصيلة\u0085 اليوم','حصيلة\nاليوم'].map(title=>({...row,title})));
 const {nodes,requests}=setup([page(1,invalid,true),page(2,rows,false)]);
 await flush();
 assert.equal(nodes.results.children.length,0);
 await nodes.loadMore.dispatch('click');
 assert.deepEqual(nodes.results.children.map(n=>n.href),rows.map(row=>row.link));
 assert.deepEqual(nodes.results.children.map(n=>n.children[1].textContent),rows.map(row=>row.title));
 for(const row of rows){
  nodes.countrySelect.value=row.country;
  nodes.countrySelect.dispatch('change');
  assert.deepEqual(nodes.results.children.map(n=>n.href),[row.link]);
 }
 assert.equal(requests.length,2);
});

test('bidi-control titles cannot reserve six country links or change displayed direction',async()=>{
 const entries=[['sa','السعودية'],['eg','مصر'],['sd','السودان'],['so','الصومال'],['dj','جيبوتي'],['km','جزر القمر']];
 const rows=entries.map(([code,name])=>item(code+'-search-2026-11-26','حصيلة '+name+' 👩‍💻',name));
 const controls=['\u061c','\u200e','\u200f','\u202a','\u202b','\u202c','\u202d','\u202e','\u2066','\u2067','\u2068','\u2069'];
 const invalid=rows.flatMap(row=>controls.map(control=>({...row,title:'حصيلة '+control+row.country})));
 const {nodes,requests}=setup([page(1,invalid,true),page(2,rows,false)]);
 await flush();
 assert.equal(nodes.results.children.length,0);
 await nodes.loadMore.dispatch('click');
 assert.deepEqual(nodes.results.children.map(n=>n.href),rows.map(row=>row.link));
 assert.deepEqual(nodes.results.children.map(n=>n.children[1].textContent),rows.map(row=>row.title));
 for(const row of rows){
  nodes.countrySelect.value=row.country;
  nodes.countrySelect.dispatch('change');
  assert.deepEqual(nodes.results.children.map(n=>n.href),[row.link]);
 }
 assert.equal(requests.length,2);
});


test('search matches extended Arabic combining marks without changing six-country detail links',async()=>{
 const entries=[['sa','السعودية'],['eg','مصر'],['sd','السودان'],['so','الصومال'],['dj','جيبوتي'],['km','جزر القمر']];
 const marks=['\u0610','\u061a','\u06d6','\u06e7','\u06ed','\u08d4','\u08e3','\u08f0'];
 const rows=entries.flatMap(([code,country])=>marks.map((mark,i)=>
  item(code+'-search-2026-11-26-'+i,'أخ'+mark+'بار الأسواق '+country,country)));
 const {nodes,requests}=setup([page(1,rows,false)]);
 await flush();
 for(const [,country] of entries){
  nodes.query.value='اخبار الاسواق '+country;
  nodes.searchBtn.dispatch('click');
  const expected=rows.filter(row=>row.country===country);
  assert.deepEqual(nodes.results.children.map(n=>n.href),expected.map(row=>row.link));
  assert.deepEqual(nodes.results.children.map(n=>n.children[1].textContent),expected.map(row=>row.title));
 }
 assert.deepEqual(requests,['/.netlify/functions/archive?page=1']);
});


test('Arabic hamza-carrier search preserves six-country original headlines and links',async()=>{
 const entries=[['sa','السعودية'],['eg','مصر'],['sd','السودان'],['so','الصومال'],['dj','جيبوتي'],['km','جزر القمر']];
 const words=[['مؤشرات','موشرات'],['مسؤولية','مسووليه'],['رئيس','رييس'],['هيئة','هييه'],['مِئَة','ميه']];
 const rows=entries.flatMap(([code,name])=>words.map(([word],i)=>item(code+'-search-2026-11-26-'+i,word+' '+name,name)));
 const {nodes,requests}=setup([page(1,rows,false)]);
 await flush();
 for(const [,name] of entries){
  for(const [word,query] of words){
   const expected=rows.find(row=>row.title===word+' '+name);
   nodes.query.value=query+' '+name;
   nodes.searchBtn.dispatch('click');
   assert.deepEqual(nodes.results.children.map(n=>n.href),[expected.link]);
   assert.deepEqual(nodes.results.children.map(n=>n.children[1].textContent),[expected.title]);
  }
 }
 assert.deepEqual(requests,['/.netlify/functions/archive?page=1']);
});


test('archive-day search matches exact dates in three digit scripts across six countries',async()=>{
 const entries=[['sa','السعودية'],['eg','مصر'],['sd','السودان'],['so','الصومال'],['dj','جيبوتي'],['km','جزر القمر']];
 const rows=entries.flatMap(([code,name])=>['2026-11-26','2026-11-25'].map(date=>
  item(code+'-search-'+date,'حصيلة الأسواق ٢٠٢٦',name)));
 const {nodes,requests}=setup([page(1,rows,false)]);
 await flush();
 for(const [,name] of entries){
  for(const date of ['2026-11-26','٢٠٢٦/١١/٢٦','۲۰۲۶-۱۱-۲۶']){
   const expected=rows.find(row=>row.country===name&&row.date==='2026-11-26');
   nodes.query.value=name+' '+date;
   nodes.searchBtn.dispatch('click');
   assert.deepEqual(nodes.results.children.map(n=>n.href),[expected.link]);
   assert.deepEqual(nodes.results.children.map(n=>n.children[1].textContent),[expected.title]);
  }
 }
 for(const query of ['2026-11-31','٢٠٢٦/١١/٢٧','2026-11-25 2026-11-26']){
  nodes.query.value=query;
  nodes.searchBtn.dispatch('click');
  assert.equal(nodes.results.children.length,0);
 }
 nodes.query.value='2026';
 nodes.searchBtn.dispatch('click');
 assert.deepEqual(nodes.results.children.map(n=>n.href),rows.map(row=>row.link));
 assert.deepEqual(requests,['/.netlify/functions/archive?page=1']);
});

test('multilingual country aliases preserve original internal archive links without additional requests',async()=>{
 const entries=[
  ['sa','السعودية',['Saudi Arabia','Arabie saoudite']],
  ['eg','مصر',['Egypt','Égypte']],
  ['sd','السودان',['Sudan','Soudan']],
  ['so','الصومال',['Somalia','Somalie','صوماليا','سوماليا']],
  ['dj','جيبوتي',['Djibouti','دجيبوتي','جیبوتی']],
  ['km','جزر القمر',['Comoros','Comores','جزرالقمر']]
 ] as const;
 const rows=entries.map(([code,name])=>{
  const row=item(code+'-search-2026-11-26','مؤشرات الأسواق',name);
  return {...row,link:row.link+'/'};
 });
 const {nodes,requests}=setup([page(1,rows,false)]);
 await flush();
 for(const [i,[,name,aliases]] of entries.entries()){
  for(const query of [name,...aliases,...aliases.map(alias=>alias+' مؤشرات الأسواق')]){
   nodes.query.value=query;
   nodes.searchBtn.dispatch('click');
   assert.deepEqual(nodes.results.children.map(n=>n.href),[rows[i].link],query);
   assert.equal(nodes.results.children[0].children[1].textContent,rows[i].title);
  }
 }
 nodes.query.value='Somalia';
 nodes.countrySelect.value='مصر';
 nodes.countrySelect.dispatch('change');
 assert.equal(nodes.results.children.length,0);
 nodes.countrySelect.value='';
 nodes.countrySelect.dispatch('change');
 nodes.query.value='sud';
 nodes.searchBtn.dispatch('click');
 assert.equal(nodes.results.children.length,0);
 assert.equal(requests.length,1);
});

test('country aliases cover every remaining Arab country without modifying detail URLs',async()=>{
 const entries=[["ae","الإمارات",["United Arab Emirates","Émirats arabes unis","UAE","Emirates","Émirats"]],["kw","الكويت",["Kuwait","Koweït"]],["qa","قطر",["Qatar"]],["bh","البحرين",["Bahrain","Bahreïn"]],["om","عُمان",["Oman"]],["jo","الأردن",["Jordan","Jordanie"]],["lb","لبنان",["Lebanon","Liban"]],["iq","العراق",["Iraq","Irak"]],["sy","سوريا",["Syria","Syrie","سورية"]],["ps","فلسطين",["Palestine"]],["ye","اليمن",["Yemen","Yémen"]],["ly","ليبيا",["Libya","Libye"]],["tn","تونس",["Tunisia","Tunisie"]],["dz","الجزائر",["Algeria","Algérie"]],["ma","المغرب",["Morocco","Maroc"]],["mr","موريتانيا",["Mauritania","Mauritanie"]]] as const;
 const rows=entries.map(([code,name])=>({...item(code+'-search-2026-11-26','مؤشرات الأسواق',name),link:'https://arabiatrend.com/trend-archive/'+code+'-search-2026-11-26/'}));
 const {nodes,requests}=setup([page(1,rows,false)]);
 await flush();
 for(const [i,[,name,aliases]] of entries.entries()){
  for(const query of [name,...aliases,...aliases.map(alias=>alias+' مؤشرات الأسواق')]){
   nodes.query.value=query;
   nodes.searchBtn.dispatch('click');
   assert.deepEqual(nodes.results.children.map(n=>n.href),[rows[i].link],query);
   assert.equal(nodes.results.children[0].children[1].textContent,rows[i].title);
  }
 }
 for(const query of ['united','arab','unis']){
  nodes.query.value=query;
  nodes.searchBtn.dispatch('click');
  assert.equal(nodes.results.children.length,0,query);
 }
 assert.equal(requests.length,1);
});

test('archive day-first dates resolve exact internal detail links for six countries without extra requests',async()=>{
 const entries=[['sa','السعودية'],['eg','مصر'],['sd','السودان'],['so','الصومال'],['dj','جيبوتي'],['km','جزر القمر']];
 const rows=entries.flatMap(([code,name])=>['2026-11-26','2026-11-25','2026-01-03'].map(date=>
  item(code+'-search-'+date,'حصيلة الأسواق',name)));
 const {nodes,requests}=setup([page(1,rows,false)]);
 await flush();
 for(const [,name] of entries){
  for(const [query,date] of [['26/11/2026','2026-11-26'],['٢٦-١١-٢٠٢٦','2026-11-26'],['۲۶/۱۱/۲۰۲۶','2026-11-26'],['3/1/2026','2026-01-03'],['03-01-2026','2026-01-03'],['2026-11-26','2026-11-26']]){
   const expected=rows.find(row=>row.country===name&&row.date===date);
   nodes.query.value='حصيلة '+name+' '+query;
   nodes.searchBtn.dispatch('click');
   assert.deepEqual(nodes.results.children.map(n=>n.href),[expected.link],query+' '+name);
   assert.equal(nodes.results.children[0].children[1].textContent,expected.title);
  }
 }
 for(const query of ['31/11/2026','26/11/2026 2026-11-25','26/11-2026']){
  nodes.query.value=query;
  nodes.searchBtn.dispatch('click');
  assert.equal(nodes.results.children.length,0,query);
 }
 assert.deepEqual(requests,['/.netlify/functions/archive?page=1']);
});

test('date-only natural Arabic queries ignore the connector without losing literal searches',async()=>{
 const entries=[['sa','السعودية'],['eg','مصر'],['sd','السودان'],['so','الصومال'],['dj','جيبوتي'],['km','جزر القمر']];
 const rows=entries.flatMap(([code,name])=>['2026-11-26','2026-11-25'].map(date=>
  item(code+'-search-'+date,'حصيلة الأسواق',name)));
 const topic={...item('topic-ab12','في المدينة','','topic'),date:'2026-11-25'};
 const {nodes,requests}=setup([page(1,[...rows,topic],false)]);
 await flush();
 const search=(query,expected)=>{
  nodes.query.value=query;
  nodes.searchBtn.dispatch('click');
  assert.deepEqual(nodes.results.children.map(n=>n.href),expected,query);
 };
 const dayLinks=rows.filter(row=>row.date==='2026-11-26').map(row=>row.link);
 for(const query of ['في 26/11/2026','في ٢٦-١١-٢٠٢٦','في ۲۶/۱۱/۲۰۲۶','في 2026-11-26','26/11/2026 في','26/11/2026']){
  search(query,dayLinks);
 }
 for(const [,name] of entries){
  search(name+' في 26/11/2026',rows.filter(row=>row.country===name&&row.date==='2026-11-26').map(row=>row.link));
 }
 search('في',[topic.link]);
 search('في 26/11/2026 25/11/2026',[]);
 search('في في',[topic.link]);
 assert.deepEqual(requests,['/.netlify/functions/archive?page=1']);
});


test('malformed complete archive dates cannot reserve or display misleading country links',async()=>{
 const countries=[['sa','السعودية'],['eg','مصر'],['sd','السودان'],['so','الصومال'],['dj','جيبوتي'],['km','جزر القمر']];
 const bad=countries.flatMap(([c,name])=>['2026-1-09','2026-11-9','2026-011-09','2026-11-009-2'].map(s=>item(c+'-search-'+s,'حصيلة '+name,name)));
 const good=countries.flatMap(([c,name])=>['2026-11-09-local-update','2026-11','legacy'].map(s=>item(c+'-search-'+s,'حصيلة '+name,name)));
 const {nodes,requests}=setup([page(1,[...bad,...good],false)]);
 await flush();
 assert.deepEqual(nodes.results.children.map(x=>x.href),good.map(x=>x.link));
 assert.deepEqual(requests,['/.netlify/functions/archive?page=1']);
});

test('official country names match the six priority countries without generic aliases or new requests',async()=>{
 const entries=[["sa","السعودية",["Kingdom of Saudi Arabia","Royaume d’Arabie saoudite","المملكة العربية السعودية"]],["eg","مصر",["Arab Republic of Egypt","République arabe d’Égypte","جمهورية مصر العربية"]],["sd","السودان",["Republic of the Sudan","République du Soudan","جمهورية السودان"]],["so","الصومال",["Federal Republic of Somalia","République fédérale de Somalie","جمهورية الصومال الفيدرالية"]],["dj","جيبوتي",["Republic of Djibouti","République de Djibouti","جمهورية جيبوتي"]],["km","جزر القمر",["Union of the Comoros","Union des Comores","اتحاد جزر القمر"]]];
 const rows=entries.map(([code,name])=>item(code+'-search-2026-11-26','مؤشرات الأسواق',name));
 const {nodes,requests}=setup([page(1,rows,false)]);
 await flush();
 for(const [i,[,name,aliases]] of entries.entries()){
  for(const alias of aliases){
   for(const query of [alias,alias+' مؤشرات الأسواق',alias+' في 26/11/2026']){
    nodes.query.value=query;
    nodes.searchBtn.dispatch('click');
    assert.deepEqual(nodes.results.children.map(n=>n.href),[rows[i].link],query);
   }
  }
 }
 for(const query of ['republic','union','kingdom','république','جمهورية','اتحاد','المملكة','federal']){
  nodes.query.value=query;
  nodes.searchBtn.dispatch('click');
  assert.equal(nodes.results.children.length,0,query);
 }
 nodes.query.value='Union des Comores';
 nodes.countrySelect.value='مصر';
 nodes.countrySelect.dispatch('change');
 assert.equal(nodes.results.children.length,0);
 assert.deepEqual(requests,['/.netlify/functions/archive?page=1']);
});

test('year-first dates with unpadded month and day resolve actual archive dates rather than title numbers',async()=>{
 const entries=[['sa','السعودية'],['eg','مصر'],['sd','السودان'],['so','الصومال'],['dj','جيبوتي'],['km','جزر القمر']];
 const rows=entries.flatMap(([code,name])=>['2026-01-03','2026-01-04','2026-11-26'].map(date=>
  item(code+'-search-'+date,date==='2026-01-04'?'حصيلة 2026 1 3':'حصيلة الأسواق',name)));
 const {nodes,requests}=setup([page(1,rows,false)]);
 await flush();
 const search=(query,expected)=>{
  nodes.query.value=query;
  nodes.searchBtn.dispatch('click');
  assert.deepEqual(nodes.results.children.map(n=>n.href),expected,query);
 };
 for(const [,name] of entries){
  const expected=rows.filter(row=>row.country===name&&row.date==='2026-01-03').map(row=>row.link);
  for(const query of ['2026/1/3','2026-1-3','٢٠٢٦/١/٣','۲۰۲۶-۱-۳','2026/01/3','2026-1-03','2026-01-03','3/1/2026'])search(name+' '+query,expected);
  search(name+' 2026-11-26',rows.filter(row=>row.country===name&&row.date==='2026-11-26').map(row=>row.link));
  search(name+' 2026-1-32',[]);
 }
 search('2026/1/3 2026/1/4',[]);
 assert.deepEqual(requests,['/.netlify/functions/archive?page=1']);
});

test('standalone regional Arabia words do not masquerade as Saudi archive country aliases',async()=>{
 const countries=[['sa','السعودية'],['eg','مصر'],['sd','السودان'],['so','الصومال'],['dj','جيبوتي'],['km','جزر القمر']];
 const rows=countries.map(([code,name])=>item(code+'-search-2026-11-26','مؤشرات الأسواق',name));
 const regional=item('topic-ab12','Arabia and Arabie — regional markets','','topic');
 const {nodes,requests}=setup([page(1,[...rows,regional],false)]);
 await flush();
 const search=(query,expected)=>{
  nodes.query.value=query;
  nodes.searchBtn.dispatch('click');
  assert.deepEqual(nodes.results.children.map(n=>n.href),expected,query);
 };
 for(const query of ['Arabia','Arabie','arabia regional','Arabie markets'])search(query,[regional.link]);
 for(const query of ['Saudi Arabia','Arabie saoudite','Saudi','saoudite','Saudi-Arabia','Kingdom of Saudi Arabia','Royaume d’Arabie saoudite','Saudi Arabia مؤشرات الأسواق','Arabie saoudite في 26/11/2026'])search(query,[rows[0].link]);
 for(const row of rows.slice(1))search(row.country+' مؤشرات الأسواق',[row.link]);
 assert.deepEqual(requests,['/.netlify/functions/archive?page=1']);
});

test('dot-separated dates select archive dates instead of matching unrelated headline numbers',async()=>{
 const entries=[['sa','السعودية'],['eg','مصر'],['sd','السودان'],['so','الصومال'],['dj','جيبوتي'],['km','جزر القمر']];
 const rows=entries.flatMap(([code,name])=>['2026-01-03','2026-01-04'].map(date=>
  item(code+'-search-'+date,date==='2026-01-04'?'حصيلة 2026 1 3':'حصيلة الأسواق',name)));
 const {nodes,requests}=setup([page(1,rows,false)]);
 await flush();
 for(const [,name] of entries){
  const expected=rows.filter(row=>row.country===name&&row.date==='2026-01-03').map(row=>row.link);
  for(const query of ['2026.1.3','2026.01.03','3.1.2026','03.01.2026','٢٠٢٦.١.٣','۳.۱.۲۰۲۶','2026/1/3','3-1-2026']){
   nodes.query.value=name+' '+query;
   nodes.searchBtn.dispatch('click');
   assert.deepEqual(nodes.results.children.map(n=>n.href),expected,query);
  }
  nodes.query.value=name+' 2026.1.32';
  nodes.searchBtn.dispatch('click');
  assert.deepEqual(nodes.results.children.map(n=>n.href),[],name);
 }
 assert.deepEqual(requests,['/.netlify/functions/archive?page=1']);
});

test('attached Arabic country prepositions preserve original six-country archive links without requests',async()=>{
 const entries=[['sa','السعودية','بالسعودية','للسعودية'],['eg','مصر','بمصر','لمصر'],['sd','السودان','بالسودان','للسودان'],['so','الصومال','بالصومال','للصومال'],['dj','جيبوتي','بجيبوتي','لجيبوتي'],['km','جزر القمر','بجزر القمر','لجزر القمر']];
 const rows=entries.map(([code,name])=>item(code+'-search-2026-11-26','مؤشرات الأسواق',name));
 const {nodes,requests}=setup([page(1,rows,false)]);
 await flush();
 for(const [i,[,,...forms]] of entries.entries()){
  for(const form of forms){
   for(const query of [form,'مؤشرات الأسواق '+form,form+' في 26/11/2026']){
    nodes.query.value=query;
    nodes.searchBtn.dispatch('click');
    assert.deepEqual(nodes.results.children.map(n=>n.href),[rows[i].link],query);
   }
  }
 }
 for(const query of ['وبمصرية','بمصراتة','بالسوداني','لجيبوتيين']){
  nodes.query.value=query;
  nodes.searchBtn.dispatch('click');
  assert.equal(nodes.results.children.length,0,query);
 }
 nodes.query.value='بجزر القمر';
 nodes.countrySelect.value='مصر';
 nodes.countrySelect.dispatch('change');
 assert.equal(nodes.results.children.length,0);
 assert.deepEqual(requests,['/.netlify/functions/archive?page=1']);
});

test('Arabic conjunction attached to country prepositions keeps six-country original destinations',async()=>{
 const entries=[['sa','السعودية','وبالسعودية','وللسعودية'],['eg','مصر','وبمصر','ولمصر'],['sd','السودان','وبالسودان','وللسودان'],['so','الصومال','وبالصومال','وللصومال'],['dj','جيبوتي','وبجيبوتي','ولجيبوتي'],['km','جزر القمر','وبجزر القمر','ولجزر القمر']];
 const rows=entries.map(([code,name])=>item(code+'-search-2026-11-26','مؤشرات الأسواق',name));
 const {nodes,requests}=setup([page(1,rows,false)]);
 await flush();
 for(const [i,[,,...forms]] of entries.entries()){
  for(const form of forms){
   for(const query of [form,'مؤشرات الأسواق '+form,form+' في 26/11/2026']){
    nodes.query.value=query;
    nodes.searchBtn.dispatch('click');
    assert.deepEqual(nodes.results.children.map(n=>n.href),[rows[i].link],query);
   }
  }
 }
 for(const query of ['وبمصرية','ولمصراتة','وبالسوداني','ولجيبوتيين']){
  nodes.query.value=query;
  nodes.searchBtn.dispatch('click');
  assert.equal(nodes.results.children.length,0,query);
 }
 assert.deepEqual(requests,['/.netlify/functions/archive?page=1']);
});

test('attached Arabic conjunctions and official country labels preserve six-country links',async()=>{
 const entries=[['sa','السعودية','المملكة العربية السعودية'],['eg','مصر','جمهورية مصر العربية'],['sd','السودان','جمهورية السودان'],['so','الصومال','جمهورية الصومال الفيدرالية'],['dj','جيبوتي','جمهورية جيبوتي'],['km','جزر القمر','اتحاد جزر القمر']];
 const rows=entries.map(([code,name])=>item(code+'-search-2026-11-26','مؤشرات الأسواق',name));
 const {nodes,requests}=setup([page(1,rows,false)]);
 await flush();
 for(const [i,[,name,official]] of entries.entries()){
  const forms=['و'+name,'و'+official,'ب'+official,'وب'+official,'ل'+(official.startsWith('ال')?official.slice(1):official),'ول'+(official.startsWith('ال')?official.slice(1):official)];
  for(const form of forms)for(const query of [form,'مؤشرات الأسواق '+form,form+' في 26/11/2026']){
   nodes.query.value=query;
   nodes.searchBtn.dispatch('click');
   assert.deepEqual(nodes.results.children.map(n=>n.href),[rows[i].link],query);
  }
 }
 for(const query of ['ومصرية','وبجمهورية السوداني','ولجمهورية جيبوتيين','وجمهورية','وباتحاد','وللمملكة']){
  nodes.query.value=query;nodes.searchBtn.dispatch('click');assert.equal(nodes.results.children.length,0,query);
 }
 nodes.query.value='وباتحاد جزر القمر';nodes.countrySelect.value='مصر';nodes.countrySelect.dispatch('change');
 assert.equal(nodes.results.children.length,0);
 assert.deepEqual(requests,['/.netlify/functions/archive?page=1']);
});


test('attached Arabic alternate country spellings preserve original archive destinations',async()=>{
 const entries=[['so','الصومال',['صوماليا','سوماليا']],['dj','جيبوتي',['جیبوتی','دجيبوتي']],['km','جزر القمر',['جزرالقمر']],['sy','سوريا',['سورية']],['sa','السعودية',[]],['eg','مصر',[]],['sd','السودان',[]]];
 const rows=entries.map(([code,name])=>item(code+'-search-2026-11-26','مؤشرات الأسواق',name));
 const {nodes,requests}=setup([page(1,rows,false)]);
 await flush();
 for(const [i,[,,aliases]] of entries.entries())for(const alias of aliases){
  for(const form of ['و'+alias,'ب'+alias,'ل'+alias,'وب'+alias,'ول'+alias])
   for(const query of [form,'مؤشرات الأسواق '+form,form+' في 26/11/2026']){
    nodes.query.value=query;nodes.searchBtn.dispatch('click');
    assert.deepEqual(nodes.results.children.map(n=>n.href),[rows[i].link],query);
   }
 }
 for(const query of ['بصوماليانا','ودجيبوتيين','وبجزرالقمري','ولسوريةنا']){
  nodes.query.value=query;nodes.searchBtn.dispatch('click');assert.equal(nodes.results.children.length,0,query);
 }
 nodes.query.value='وبصوماليا';nodes.countrySelect.value='مصر';nodes.countrySelect.dispatch('change');
 assert.equal(nodes.results.children.length,0);
 assert.deepEqual(requests,['/.netlify/functions/archive?page=1']);
});

test('Arabic Gregorian month names search archive dates without changing six-country links',async()=>{
 const entries=[['sa','السعودية'],['eg','مصر'],['sd','السودان'],['so','الصومال'],['dj','جيبوتي'],['km','جزر القمر']];
 const rows=entries.flatMap(([code,name])=>['2026-11-26','2026-11-27'].map(day=>item(code+'-search-'+day,'مؤشرات الأسواق',name)));
 const {nodes,requests}=setup([page(1,rows,false)]);
 await flush();
 for(const [i,[,name]] of entries.entries())for(const month of ['نوفمبر','تشرين الثاني','نونبر','تشرين   الثاني'])
  for(const date of ['26 '+month+' 2026','٢٦ '+month+' ٢٠٢٦','۲۶ '+month+' ۲۰۲۶']){
   nodes.query.value='مؤشرات الأسواق '+name+' في '+date;nodes.searchBtn.dispatch('click');
   assert.deepEqual(nodes.results.children.map(n=>n.href),[rows[i*2].link],nodes.query.value);
  }
 for(const query of ['31 نوفمبر 2026','26 نوفمبر 2025','26 نوفمبر 2026 و27 نوفمبر 2026','126 نوفمبر 2026','26 نوفمبر 20260']){
  nodes.query.value=query;nodes.searchBtn.dispatch('click');assert.equal(nodes.results.children.length,0,query);
 }
 assert.deepEqual(requests,['/.netlify/functions/archive?page=1']);
});
test('regional month names cover all twelve Gregorian months without interpreting standalone month words as dates',async()=>{
 const months=['جانفي','فيفري','آذار','أفريل','ماي','جوان','يوليوز','غشت','شتنبر','تشرين الأول','نونبر','دجنبر'];
 const rows=months.map((_,i)=>item('eg-search-2026-'+String(i+1).padStart(2,'0')+'-05','مؤشرات الأسواق','مصر'));
 const titleRow=item('eg-search-2026-03-06','فعاليات نوفمبر','مصر');
 const {nodes,requests}=setup([page(1,[...rows,titleRow],false)]);
 await flush();
 for(const [i,month] of months.entries()){
  nodes.query.value='5 '+month+' 2026';nodes.searchBtn.dispatch('click');
  assert.deepEqual(nodes.results.children.map(n=>n.href),[rows[i].link],month);
 }
 nodes.query.value='نوفمبر';nodes.searchBtn.dispatch('click');
 assert.deepEqual(nodes.results.children.map(n=>n.href),[titleRow.link]);
 assert.deepEqual(requests,['/.netlify/functions/archive?page=1']);
});

test('date connectors match the archive day while retaining ordinary headline terms and links',async()=>{
 const entries=[['sa','السعودية'],['eg','مصر'],['sd','السودان'],['so','الصومال'],['dj','جيبوتي'],['km','جزر القمر']];
 const rows=entries.flatMap(([code,name])=>['2026-11-26','2026-11-27'].map(day=>item(code+'-search-'+day,'مؤشرات الأسواق',name)));
 const titleRow=item('topic-ab12','يوم السوق','','topic');
 const {nodes,requests}=setup([page(1,[...rows,titleRow],false)]);
 await flush();
 for(const [i,[,name]] of entries.entries())for(const connector of ['يوم','بتاريخ','تاريخ','بتاريخ:'])for(const date of ['26 نوفمبر 2026','٢٦/١١/٢٠٢٦','2026-11-26']){
  nodes.query.value=name+' '+connector+' '+date;nodes.searchBtn.dispatch('click');
  assert.deepEqual(nodes.results.children.map(n=>n.href),[rows[i*2].link],nodes.query.value);
 }
 nodes.query.value='يوم السوق';nodes.searchBtn.dispatch('click');
 assert.deepEqual(nodes.results.children.map(n=>n.href),[titleRow.link]);
 assert.deepEqual(requests,['/.netlify/functions/archive?page=1']);
});

test('punctuated Arabic archive date expressions retain the six original country links',async()=>{
 const entries=[['sa','السعودية'],['eg','مصر'],['sd','السودان'],['so','الصومال'],['dj','جيبوتي'],['km','جزر القمر']];
 const rows=entries.flatMap(([code,name])=>['2026-11-26','2026-11-27'].map(day=>item(code+'-search-'+day,'مؤشرات الأسواق',name)));
 const titleRow=item('topic-ab12','تاريخ الأسواق','','topic');
 const {nodes,requests}=setup([page(1,[...rows,titleRow],false)]);
 await flush();
 for(const [i,[,name]] of entries.entries())for(const connector of ['بتاريخ،','يوم,','بتاريخ:',''])for(const date of ['26 نوفمبر، 2026','٢٦ تشرين الثاني،٢٠٢٦','26 نونبر, 2026','26 نوفمبر 2026']){
  nodes.query.value=[name,connector,date].filter(Boolean).join(' ');nodes.searchBtn.dispatch('click');
  assert.deepEqual(nodes.results.children.map(n=>n.href),[rows[i*2].link],nodes.query.value);
 }
 nodes.query.value='تاريخ الأسواق';nodes.searchBtn.dispatch('click');
 assert.deepEqual(nodes.results.children.map(n=>n.href),[titleRow.link]);
 assert.deepEqual(requests,['/.netlify/functions/archive?page=1']);
});

test('Arabic day-month punctuation preserves the original six country detail links',async()=>{
 const entries=[['sa','السعودية'],['eg','مصر'],['sd','السودان'],['so','الصومال'],['dj','جيبوتي'],['km','جزر القمر']];
 const rows=entries.flatMap(([code,name])=>['2026-11-26','2026-11-27'].map(day=>item(code+'-search-'+day,'مؤشرات الأسواق',name)));
 const {nodes,requests}=setup([page(1,rows,false)]);
 await flush();
 for(const [i,[,name]] of entries.entries())for(const date of ['26، نوفمبر 2026','٢٦،تشرين الثاني،٢٠٢٦','26, نونبر, 2026','۲۶,نوفمبر ۲۰۲۶']){
  nodes.query.value=name+' بتاريخ '+date;nodes.searchBtn.dispatch('click');
  assert.deepEqual(nodes.results.children.map(n=>n.href),[rows[i*2].link],nodes.query.value);
 }
 for(const date of ['31، نوفمبر 2026','26، نوفمبر 2025','126، نوفمبر 2026']){
  nodes.query.value=date;nodes.searchBtn.dispatch('click');assert.equal(nodes.results.children.length,0,date);
 }
 assert.deepEqual(requests,['/.netlify/functions/archive?page=1']);
});

test('complete country searches use validated geography rather than overlapping headline words',async()=>{
 const entries=[['sa','السعودية','Saudi Arabia'],['eg','مصر','Egypt'],['sd','السودان','Soudan'],['so','الصومال','Somalia'],['dj','جيبوتي','Djibouti'],['km','جزر القمر','Comores']];
 const rows=entries.map(([code,name],i)=>item(code+'-search-2026-11-26','مؤشرات الأسواق في '+entries[(i+1)%entries.length][1]+' '+entries[(i+1)%entries.length][2],name));
 const bank=item('sd-week-2026-11-26','مصرف محلي ومؤشرات الأسواق','السودان','weekly');
 const topic=item('topic-ab12','مؤشرات الأسواق في مصر والسعودية','','topic');
 const {nodes,requests}=setup([page(1,[...rows,bank,topic],false)]);
 await flush();
 const search=(query,expected)=>{
  nodes.query.value=query;nodes.searchBtn.dispatch('click');
  assert.deepEqual(nodes.results.children.map(n=>n.href),expected,query);
 };
 for(const [i,[,name,alias]] of entries.entries()){
  for(const query of [name,alias,name+' مؤشرات الأسواق',alias+' 26/11/2026','مؤشرات الأسواق في '+name]){
   const expected=[rows[i].link];
   if(name==='السودان')expected.push(bank.link);
   search(query,expected);
  }
 }
 search('مصرف',[bank.link]);
 search('مصر السعودية',[rows[0].link,topic.link]);
 nodes.query.value='مصر';nodes.typeSelect.value='topic';nodes.typeSelect.dispatch('change');
 assert.deepEqual(nodes.results.children.map(n=>n.href),[topic.link]);
 nodes.typeSelect.value='';nodes.countrySelect.value='السودان';nodes.countrySelect.dispatch('change');
 assert.equal(nodes.results.children.length,0);
 assert.deepEqual(requests,['/.netlify/functions/archive?page=1']);
});

test('topic and multi-country searches reject partial country words without changing detail links',async()=>{
 const sa=item('sa-search-2026-11-26','مؤشرات مصرف محلي','السعودية');
 const valid=item('topic-ab12','مؤشرات الأسواق في مصر والسعودية','','topic');
 const invalid=item('topic-ab13','مؤشرات مصرف محلي في السعودية','','topic');
 const other=item('topic-ab14','مؤشرات جزر القمر وجيبوتي','','topic');
 const otherInvalid=item('topic-ab15','مؤشرات جزر القمرية وجيبوتي','','topic');
 const {nodes,requests}=setup([page(1,[sa,valid,invalid,other,otherInvalid],false)]);
 await flush();
 const search=(query,expected)=>{
  nodes.query.value=query;nodes.searchBtn.dispatch('click');
  assert.deepEqual(nodes.results.children.map(n=>n.href),expected,query);
 };
 search('مصر السعودية',[valid.link]);
 search('جزر القمر جيبوتي',[other.link]);
 nodes.typeSelect.value='topic';nodes.typeSelect.dispatch('change');
 search('مصر',[valid.link]);
 search('جزر القمر',[other.link]);
 search('مصرف',[invalid.link]);
 search('القمرية',[otherInvalid.link]);
 assert.deepEqual(requests,['/.netlify/functions/archive?page=1']);
});

test('complete geographic aliases match topic headlines across languages without substring collisions',async()=>{
 const entries=[['السعودية','Saudi Arabia','saoudite'],['مصر','Egypt','Égypte'],['السودان','Sudan','Soudan'],['الصومال','Somalia','Somalie'],['جيبوتي','Djibouti','جمهورية جيبوتي'],['جزر القمر','Comoros','Comores']];
 const rows=entries.flatMap(([name,en],i)=>[
  item('topic-'+(100+i).toString(16),'مؤشرات '+en+' الأسواق','','topic'),
  item('topic-'+(200+i).toString(16),'مؤشرات '+name+' الاقتصاد','','topic')
 ]);
 const wrong=item('topic-aaa','مؤشرات Egyptian ومصرف والقمرية','','topic');
 const {nodes,requests}=setup([page(1,[...rows,wrong],false)]);
 await flush();
 nodes.typeSelect.value='topic';
 const search=(query,expected)=>{
  nodes.query.value=query;nodes.searchBtn.dispatch('click');
  assert.deepEqual(nodes.results.children.map(n=>n.href),expected,query);
 };
 for(const [i,[name,en,alias]] of entries.entries()){
  for(const query of [name,en,alias]){
   search(query,[rows[2*i].link,rows[2*i+1].link]);
   search(query+' الأسواق',[rows[2*i].link]);
   search(query+' الاقتصاد',[rows[2*i+1].link]);
  }
 }
 search('Egypt القمرية',[]);
 search('مصرف',[wrong.link]);
 search('Egyptian',[wrong.link]);
 assert.deepEqual(requests,['/.netlify/functions/archive?page=1']);
});


test('short official country names resolve to original detail links across six countries',async()=>{
 const entries=[['sa','السعودية','المملكة السعودية'],['eg','مصر','جمهورية مصر'],['sd','السودان','Republic of Sudan'],['so','الصومال','Republic of Somalia'],['dj','جيبوتي','جمهورية دجيبوتي'],['km','جزر القمر','Union of Comoros']];
 const rows=entries.map(([code,name])=>item(code+'-search-2026-11-26','مؤشرات الأسواق',name));
 const topics=entries.map(([,name,alias],i)=>item('topic-'+(100+i).toString(16),'مؤشرات '+alias+' الأسواق','','topic'));
 const {nodes,requests}=setup([page(1,[...rows,...topics],false)]);
 await flush();
 const search=(query,expected)=>{
  nodes.query.value=query;nodes.searchBtn.dispatch('click');
  assert.deepEqual(nodes.results.children.map(n=>n.href),expected,query);
 };
 for(const [i,[,name,alias]] of entries.entries()){
  search(alias,[rows[i].link]);
  search(alias+' الأسواق 26/11/2026',[rows[i].link]);
 }
 nodes.typeSelect.value='topic';
 for(const [i,[,name,alias]] of entries.entries()){
  search(name,[topics[i].link]);
  search(alias,[topics[i].link]);
 }
 search('جمهورية',[topics[1].link,topics[4].link]);
 search('Republic',[topics[2].link,topics[3].link]);
 assert.deepEqual(requests,['/.netlify/functions/archive?page=1']);
});

test('full UAE names match both query and topic headline without changing URLs',async()=>{
 const uae=item('ae-search-2026-11-26','مؤشرات الأسواق','الإمارات');
 const egypt=item('eg-search-2026-11-26','مؤشرات الأسواق','مصر');
 const combined=item('topic-ac12','مؤشرات Egypt و United Arab Emirates','','topic');
 const french=item('topic-ac13','مؤشرات Émirats arabes unis','','topic');
 const arabic=item('topic-ac14','مؤشرات الإمارات العربية المتحدة','','topic');
 const unrelated=item('topic-ac15','مؤشرات United Arab Markets','','topic');
 const {nodes,requests}=setup([page(1,[uae,egypt,combined,french,arabic,unrelated],false)]);
 await flush();
 const search=(query,expected)=>{
  nodes.query.value=query;nodes.searchBtn.dispatch('click');
  assert.deepEqual(nodes.results.children.map(n=>n.href),expected,query);
 };
 for(const query of ['United Arab Emirates','Émirats arabes unis','الإمارات العربية المتحدة'])search(query,[uae.link]);
 nodes.typeSelect.value='topic';
 for(const query of ['الإمارات','United Arab Emirates','Émirats arabes unis','الإمارات العربية المتحدة'])search(query,[combined.link,french.link,arabic.link]);
 search('مصر الإمارات',[combined.link]);
 search('United Arab Markets',[unrelated.link]);
 assert.deepEqual(requests,['/.netlify/functions/archive?page=1']);
});


test('official names for remaining Arab countries resolve original archive URLs in three languages',async()=>{
 const entries=[["kw","الكويت","دولة الكويت","State of Kuwait","État du Koweït"],["qa","قطر","دولة قطر","State of Qatar","État du Qatar"],["bh","البحرين","مملكة البحرين","Kingdom of Bahrain","Royaume de Bahreïn"],["om","عُمان","سلطنة عمان","Sultanate of Oman","Sultanat d’Oman"],["jo","الأردن","المملكة الأردنية الهاشمية","Hashemite Kingdom of Jordan","Royaume hachémite de Jordanie"],["lb","لبنان","الجمهورية اللبنانية","Lebanese Republic","République libanaise"],["iq","العراق","جمهورية العراق","Republic of Iraq","République d’Irak"],["sy","سوريا","الجمهورية العربية السورية","Syrian Arab Republic","République arabe syrienne"],["ps","فلسطين","دولة فلسطين","State of Palestine","État de Palestine"],["ye","اليمن","الجمهورية اليمنية","Republic of Yemen","République du Yémen"],["ly","ليبيا","دولة ليبيا","State of Libya","État de Libye"],["tn","تونس","الجمهورية التونسية","Tunisian Republic","République tunisienne"],["dz","الجزائر","الجمهورية الجزائرية الديمقراطية الشعبية","People’s Democratic Republic of Algeria","République algérienne démocratique et populaire"],["ma","المغرب","المملكة المغربية","Kingdom of Morocco","Royaume du Maroc"],["mr","موريتانيا","الجمهورية الإسلامية الموريتانية","Islamic Republic of Mauritania","République islamique de Mauritanie"]];
 const rows=entries.map(([code,name])=>item(code+'-search-2026-11-26','مؤشرات الأسواق',name));
 const topics=entries.flatMap(([,name,...aliases],i)=>aliases.map((alias,j)=>item('topic-'+(1000+i*3+j).toString(16),'مؤشرات '+alias+' الأسواق','','topic')));
 const {nodes,requests}=setup([page(1,[...rows,...topics],false)]);
 await flush();
 const search=(query,expected)=>{nodes.query.value=query;nodes.searchBtn.dispatch('click');assert.deepEqual(nodes.results.children.map(n=>n.href),expected,query);};
 for(const [i,[,name,...aliases]] of entries.entries())for(const alias of aliases){search(alias,[rows[i].link]);search(alias+' الأسواق 26/11/2026',[rows[i].link]);}
 nodes.typeSelect.value='topic';
 for(const [i,[,name,...aliases]] of entries.entries())for(const query of [name,...aliases])search(query,topics.slice(i*3,i*3+3).map(row=>row.link));
 assert.deepEqual(requests,['/.netlify/functions/archive?page=1']);
});

test('explicit topic category and country search works with all types selected',async()=>{
 const entries=[['sa','السعودية','Saudi Arabia'],['eg','مصر','Egypt'],['sd','السودان','Soudan'],['so','الصومال','Somalia'],['dj','جيبوتي','Djibouti'],['km','جزر القمر','Comores']];
 const topics=entries.map(([,name,alias],i)=>item('topic-'+(1100+i).toString(16),'مؤشرات '+alias+' الأسواق','','topic'));
 const rows=entries.map(([code,name])=>item(code+'-search-2026-11-26','ملف موضوع مؤشرات الأسواق '+name,name));
 const unrelated=item('topic-abcd','مؤشرات مصرف محلي والقمرية','','topic');
 const {nodes,requests}=setup([page(1,[...rows,...topics,unrelated],false)]);
 await flush();
 const search=(query,expected)=>{nodes.query.value=query;nodes.searchBtn.dispatch('click');assert.deepEqual(nodes.results.children.map(n=>n.href),expected,query);};
 for(const [i,[,name,alias]] of entries.entries()){
  search(name,[rows[i].link]);
  search('ملف موضوع، '+name+' الأسواق',[topics[i].link]);
  search(alias+' ملف موضوع',[topics[i].link]);
 }
 nodes.typeSelect.value='search';
 search('ملف موضوع مصر',[rows[1].link]);
 nodes.typeSelect.value='topic';
 search('مصر',[topics[1].link]);
 assert.deepEqual(requests,['/.netlify/functions/archive?page=1']);
});

test('explicit topic category searches without a country exclude other archive kinds',async()=>{
 const entries=[['sa','السعودية'],['eg','مصر'],['sd','السودان'],['so','الصومال'],['dj','جيبوتي'],['km','جزر القمر']];
 const rows=entries.map(([code,name])=>item(code+'-search-2026-11-26','ملف موضوع مؤشرات الأسواق '+name,name));
 const topics=entries.map(([,name],i)=>item('topic-'+(1200+i).toString(16),'مؤشرات الأسواق '+name,'','topic'));
 const {nodes,requests}=setup([page(1,[...rows,...topics],false)]);
 await flush();
 const search=(query,kind,expected)=>{nodes.query.value=query;nodes.typeSelect.value=kind;nodes.searchBtn.dispatch('click');assert.deepEqual(nodes.results.children.map(n=>n.href),expected.map(row=>row.link),query);};
 for(const query of ['ملف موضوع','ملف موضوع، الأسواق','الأسواق ملف موضوع'])search(query,'',topics);
 search('ملف موضوع','search',rows);
 search('ملف موضوع','topic',topics);
 search('الأسواق','',[...rows,...topics]);
 for(const [i,[,name]] of entries.entries()){
  search(name,'',[rows[i]]);
  search('ملف موضوع '+name,'',[topics[i]]);
 }
 assert.deepEqual(requests,['/.netlify/functions/archive?page=1']);
});

test('complete archive category labels select the intended kind even when other headlines contain them',async()=>{
 const entries=[['sa','السعودية'],['eg','مصر'],['sd','السودان'],['so','الصومال'],['dj','جيبوتي'],['km','جزر القمر']];
 const labels={search:'كلمات البحث',music:'الأغاني الأكثر تشغيلًا',weekly:'حصيلة أسبوعية'};
 const title='مؤشرات الأسواق '+Object.values(labels).join(' ');
 const rows=entries.flatMap(([code,name])=>Object.keys(labels).map(kind=>
  item(code+'-'+(kind==='weekly'?'week':kind)+'-2026-11-26',title,name,kind)));
 const topic=item('topic-a123',title,'','topic');
 const {nodes,requests}=setup([page(1,[...rows,topic],false)]);
 await flush();
 const search=(query,kind,expected)=>{nodes.query.value=query;nodes.typeSelect.value=kind;nodes.searchBtn.dispatch('click');assert.deepEqual(nodes.results.children.map(n=>n.href),expected.map(row=>row.link),query);};
 for(const [kind,label] of Object.entries(labels)){
  search(label,'',rows.filter(row=>row.kind===kind));
  for(const [,name] of entries){
   const expected=rows.filter(row=>row.country===name&&row.kind===kind);
   search(label+'، '+name,'',expected);
   search(name+' - '+label+' الأسواق','',expected);
  }
 }
 search('الأسواق','',[...rows,topic]);
 search('حصيلة أسبوعية','search',rows.filter(row=>row.kind==='search'));
 search('كلمات البحث','weekly',rows.filter(row=>row.kind==='weekly'));
 assert.deepEqual(requests,['/.netlify/functions/archive?page=1']);
});

test('ambiguous category searches do not silently prioritize topic files',async()=>{
 const entries=[['sa','السعودية'],['eg','مصر'],['sd','السودان'],['so','الصومال'],['dj','جيبوتي'],['km','جزر القمر']];
 const labels=['ملف موضوع','كلمات البحث','حصيلة أسبوعية'];
 const title='مؤشرات الأسواق '+labels.join(' ');
 const rows=entries.flatMap(([code,name])=>[
  item(code+'-search-2026-11-26',title+' '+name,name),
  item(code+'-week-2026-11-26',title+' '+name,name,'weekly')
 ]);
 const topics=entries.map(([,name],i)=>item('topic-'+(1500+i).toString(16),title+' '+name,'','topic'));
 const {nodes,requests}=setup([page(1,[...rows,...topics],false)]);
 await flush();
 const search=(query,kind,expected)=>{nodes.query.value=query;nodes.typeSelect.value=kind;nodes.searchBtn.dispatch('click');assert.deepEqual(nodes.results.children.map(n=>n.href),expected.map(row=>row.link),query);};
 search(labels[0]+'، '+labels[1],'',[...rows,...topics]);
 search(labels[1]+' - '+labels[0],'',[...rows,...topics]);
 search(labels.join(' '),'',[...rows,...topics]);
 search(labels[0],'',topics);
 search(labels[1],'',rows.filter(row=>row.kind==='search'));
 search(labels[2],'',rows.filter(row=>row.kind==='weekly'));
 for(const [i,[,name]] of entries.entries()){
  const local=rows.filter(row=>row.country===name);
  search(name+' '+labels[0]+' '+labels[1],'',local);
  search(name+' '+labels[0]+' '+labels[2],'',local);
  search(name+' '+labels[0]+' '+labels[1],'search',local.filter(row=>row.kind==='search'));
  search(name+' '+labels[0]+' '+labels[1],'topic',[topics[i]]);
  search(name+' '+labels[0],'',[topics[i]]);
 }
 assert.deepEqual(requests,['/.netlify/functions/archive?page=1']);
});

test('explicit topic searches respect selected country via complete headline geography',async()=>{
 const entries=[['sa','السعودية','Saudi Arabia','السعوديةون'],['eg','مصر','Egypt','مصرف'],['sd','السودان','Soudan','السوداني'],['so','الصومال','Somalia','الصومالي'],['dj','جيبوتي','Djibouti','جيبوتيين'],['km','جزر القمر','Comores','جزر القمرية']];
 const topics=entries.map(([,name,alias],i)=>item('topic-'+(1700+i).toString(16),'مؤشرات الأسواق '+alias,'','topic'));
 const falseTopics=entries.map(([,name,alias,partial],i)=>item('topic-'+(1800+i).toString(16),'مؤشرات الأسواق '+partial,'','topic'));
 const rows=entries.map(([code,name])=>item(code+'-search-2026-11-26','مؤشرات الأسواق',name));
 const joint=item('topic-fedc','مؤشرات الأسواق في مصر والسعودية','','topic');
 const {nodes,requests}=setup([page(1,[...topics,...falseTopics,...rows,joint],false)]);
 await flush();
 const links=()=>nodes.results.children.map(n=>n.href);
 for(const [i,[,name]] of entries.entries()){
  const expected=[topics[i].link,...(i<2?[joint.link]:[])];
  nodes.typeSelect.value='topic';nodes.query.value='مؤشرات الأسواق';
  nodes.countrySelect.value=name;nodes.countrySelect.dispatch('change');
  assert.deepEqual(links(),expected,name);
  nodes.typeSelect.value='';nodes.query.value='ملف موضوع مؤشرات الأسواق';
  nodes.searchBtn.dispatch('click');
  assert.deepEqual(links(),expected,name);
  nodes.query.value='';nodes.searchBtn.dispatch('click');
  assert.deepEqual(links(),[rows[i].link],name);
 }
 nodes.typeSelect.value='topic';nodes.query.value='مصر';
 nodes.countrySelect.value='السعودية';nodes.countrySelect.dispatch('change');
 assert.deepEqual(links(),[joint.link]);
 nodes.countrySelect.value='جيبوتي';nodes.countrySelect.dispatch('change');
 assert.deepEqual(links(),[]);
 assert.deepEqual(requests,['/.netlify/functions/archive?page=1']);
});

test('exact plural and definite category labels work across six countries without extra requests',async()=>{
 const entries=[['sa','السعودية'],['eg','مصر'],['sd','السودان'],['so','الصومال'],['dj','جيبوتي'],['km','جزر القمر']];
 const topics=entries.map(([,name],i)=>item('topic-'+(1900+i).toString(16),'مؤشرات الأسواق '+name,'','topic'));
 const weekly=entries.map(([code,name])=>item(code+'-week-2026-11-26','مؤشرات الأسواق '+name,name,'weekly'));
 const rows=entries.map(([code,name])=>item(code+'-search-2026-11-26','مؤشرات الأسواق '+name,name));
 const mixed=item('eg-search-2026-11-25','ملفات الموضوعات والحصائل الأسبوعية في مصر','مصر');
 const {nodes,requests}=setup([page(1,[...topics,...weekly,...rows,mixed],false)]);
 await flush();
 const search=(query,kind,expected)=>{
  nodes.query.value=query;nodes.typeSelect.value=kind;nodes.searchBtn.dispatch('click');
  assert.deepEqual(nodes.results.children.map(n=>n.href),expected.map(row=>row.link),query);
 };
 for(const label of ['ملفات الموضوعات','ملفات المواضيع','ملفات موضوعات','ملفات مواضيع','ملف الموضوع']){
  search(label,'',topics);
  for(const [i,[,name]] of entries.entries())search(label+'، '+name+' الأسواق','',[topics[i]]);
 }
 for(const label of ['حصائل أسبوعية','الحصائل الأسبوعية','الحصيلة الأسبوعية']){
  search(label,'',weekly);
  for(const [i,[,name]] of entries.entries())search(label+' - '+name+' الأسواق','',[weekly[i]]);
 }
 search('ملفات، الموضوعات مصر','',[topics[1]]);
 search('ملفات الموضوعات والحصائل الأسبوعية','search',[mixed]);
 search('ملفات الموضوعاتية','',[]);
 search('الأسواق','',[...topics,...weekly,...rows]);
 assert.deepEqual(requests,['/.netlify/functions/archive?page=1']);
});

test('attached Arabic category labels retain exact category and internal links across six countries',async()=>{
 const entries=[['sa','السعودية'],['eg','مصر'],['sd','السودان'],['so','الصومال'],['dj','جيبوتي'],['km','جزر القمر']];
 const topics=entries.map(([,name],i)=>item('topic-'+(2100+i).toString(16),'مؤشرات الأسواق '+name,'','topic'));
 const weekly=entries.map(([code,name])=>item(code+'-week-2026-11-26','مؤشرات الأسواق '+name,name,'weekly'));
 const rows=entries.map(([code,name])=>item(code+'-search-2026-11-26','مؤشرات الأسواق '+name,name));
 const music=entries.map(([code,name])=>item(code+'-music-2026-11-26','مؤشرات الأسواق '+name,name,'music'));
 const {nodes,requests}=setup([page(1,[...topics,...weekly,...rows,...music],false)]);
 await flush();
 const search=(query,expected)=>{
  nodes.query.value=query;nodes.searchBtn.dispatch('click');
  assert.deepEqual(nodes.results.children.map(n=>n.href),expected.map(row=>row.link),query);
 };
 for(const [labels,group] of [
  [['وملف موضوع','بملفات الموضوعات','ولملف الموضوع'],topics],
  [['وحصيلة أسبوعية','بالحصيلة الأسبوعية','وللحصائل الأسبوعية'],weekly],
  [['وكلمات البحث','بكلمات البحث','ولكلمات البحث'],rows],
  [['والأغاني الأكثر تشغيلًا','بالأغاني الأكثر تشغيلًا','وللأغاني الأكثر تشغيلًا'],music]
 ]){
  for(const label of labels){
   search(label,group);
   for(const [i,[,name]] of entries.entries())search(label+'، '+name+' الأسواق',[group[i]]);
  }
 }
 search('بملفات الموضوعاتية',[]);
 search('الأسواق',[...topics,...weekly,...rows,...music]);
 assert.deepEqual(requests,['/.netlify/functions/archive?page=1']);
});

test('French and English complete dates search existing archive links without extra requests',async()=>{
 const entries=[['sa','السعودية','Saudi Arabia'],['eg','مصر','Egypt'],['sd','السودان','Soudan'],['so','الصومال','Somalie'],['dj','جيبوتي','Djibouti'],['km','جزر القمر','Comores']];
 const months=[['January','janvier'],['February','février'],['March','mars'],['April','avril'],['May','mai'],['June','juin'],['July','juillet'],['August','août'],['September','septembre'],['October','octobre'],['November','novembre'],['December','décembre']];
 const rows=entries.map(([code,name])=>item(code+'-search-2026-11-26','مؤشرات الأسواق',name));
 const monthly=months.map((_,i)=>item('eg-search-2026-'+String(i+1).padStart(2,'0')+'-05','مؤشرات الأسواق','مصر'));
 const titleRows=[item('dj-search-2026-03-06','فعاليات novembre','جيبوتي'),item('km-search-2026-03-07','فعاليات May','جزر القمر')];
 const {nodes,requests}=setup([page(1,[...rows,...monthly,...titleRows],false)]);
 await flush();
 const search=(query,expected)=>{
  nodes.query.value=query;nodes.searchBtn.dispatch('click');
  assert.deepEqual(nodes.results.children.map(n=>n.href),expected.map(row=>row.link),query);
 };
 for(const [i,[,name,alias]] of entries.entries()){
  for(const query of [alias+' le 26 novembre 2026',alias+' on November 26, 2026',name+' ٢٦ novembre ٢٠٢٦',name+' 26 November 2026',name+' 26 نوفمبر 2026'])search(query,[rows[i]]);
 }
 for(const [i,[en,fr]] of months.entries()){
  for(const date of ['5 '+en+' 2026','5 '+fr+' 2026',en+' 5, 2026'])search('مصر '+date,[monthly[i]]);
 }
 for(const query of ['جيبوتي 31 novembre 2026','مصر 5 February 2025','مصر November 26, 20260','مصر 26 November 2026 27 novembre 2026'])search(query,[]);
 search('novembre',[titleRows[0]]);
 search('May',[titleRows[1]]);
 assert.deepEqual(requests,['/.netlify/functions/archive?page=1']);
});

test('English and French geographic connectors preserve internal archive links',async()=>{
 const entries=[['sa','السعودية','Saudi Arabia','en Arabie saoudite'],['eg','مصر','Egypt','en Égypte'],['sd','السودان','Sudan','au Soudan'],['so','الصومال','Somalia','en Somalie'],['dj','جيبوتي','Djibouti','à Djibouti'],['km','جزر القمر','Comoros','aux Comores']];
 const rows=entries.map(([code,name])=>item(code+'-search-2026-11-26','Markets marchés',name));
 const literal=item('eg-search-2026-11-25','Made in Cairo','مصر');
 const {nodes,requests}=setup([page(1,[...rows,literal],false)]);
 await flush();
 const search=(query,expected)=>{
  nodes.query.value=query;nodes.searchBtn.dispatch('click');
  assert.deepEqual(nodes.results.children.map(n=>n.href),expected.map(row=>row.link),query);
 };
 for(const [i,[,name,en,fr]] of entries.entries()){
  search('Markets in '+en,[rows[i]]);
  search('marchés '+fr,[rows[i]]);
  search('Markets in '+name+' on November 26, 2026',[rows[i]]);
 }
 search('marchés du Soudan',[rows[2]]);
 search('marchés des Comores',[rows[5]]);
 search('Made in Cairo',[literal]);
 search('in',[literal]);
 search('Markets in Atlantis',[]);
 assert.deepEqual(requests,['/.netlify/functions/archive?page=1']);
});

test('French country elision matches archive details without swallowing literal apostrophes',async()=>{
 const entries=[['eg','مصر','Égypte'],['sa','السعودية','Arabie saoudite'],['ae','الإمارات','Émirats arabes unis'],['dz','الجزائر','Algérie'],['om','عُمان','Oman'],['iq','العراق','Irak'],['dj','جيبوتي','à Djibouti'],['km','جزر القمر','aux Comores'],['sd','السودان','du Soudan'],['so','الصومال','en Somalie']];
 const rows=entries.map(([code,name])=>item(code+'-search-2026-11-26','marchés',name));
 const literal=item('eg-search-2026-11-25',"Festival d'Atlantis",'مصر');
 const {nodes,requests}=setup([page(1,[...rows,literal],false)]);
 await flush();
 const search=(query,expected)=>{
  nodes.query.value=query;nodes.searchBtn.dispatch('click');
  assert.deepEqual(nodes.results.children.map(n=>n.href),expected.map(row=>row.link),query);
 };
 for(const [i,[,,alias]] of entries.entries()){
  if(i<6){
   for(const prefix of ["d'","d’","l'","l’"])search('marchés '+prefix+alias,[rows[i]]);
  }else search('marchés '+alias,[rows[i]]);
 }
 search("Festival d’Atlantis",[literal]);
 search('marchés d Égypte',[]);
 search("marchés d'Égyptien",[]);
 assert.deepEqual(requests,['/.netlify/functions/archive?page=1']);
});

test('source and destination country connectors preserve details without dropping literal prepositions',async()=>{
 const entries=[['sa','السعودية','Saudi Arabia'],['eg','مصر','Egypt'],['sd','السودان','Sudan'],['so','الصومال','Somalia'],['dj','جيبوتي','Djibouti'],['km','جزر القمر','Comoros']];
 const rows=entries.map(([code,name])=>item(code+'-search-2026-11-26','الأسواق Markets marchés',name));
 const literal=item('eg-search-2026-11-25','From Cairo من القاهرة','مصر');
 const plain=item('eg-search-2026-11-24','Cairo القاهرة','مصر');
 const {nodes,requests}=setup([page(1,[...rows,literal,plain],false)]);
 await flush();
 const search=(query,expected)=>{
  nodes.query.value=query;nodes.searchBtn.dispatch('click');
  assert.deepEqual(nodes.results.children.map(n=>n.href),expected.map(row=>row.link),query);
 };
 for(const [i,[,name,alias]] of entries.entries()){
  search('الأسواق من '+name,[rows[i]]);
  search('الأسواق عن '+name,[rows[i]]);
  search('Markets from '+alias,[rows[i]]);
 }
 search('marchés dans les Comores',[rows[5]]);
 search('marchés pour Djibouti',[rows[4]]);
 search('From Cairo',[literal]);
 search('من القاهرة',[literal]);
 search('Markets from Atlantis',[]);
 search('الأسواق من السودان مصر',[]);
 assert.deepEqual(requests,['/.netlify/functions/archive?page=1']);
});

test('Arabic fi is a country or date connector only when geographically contextual',async()=>{
 const a=item('eg-search-2026-11-26','الأسواق في القاهرة','مصر');
 const b=item('eg-search-2026-11-25','الأسواق القاهرة','مصر');
 const c=item('sd-search-2026-11-26','الأسواق','السودان');
 const d=item('eg-search-2026-11-24','الأسواق القاهرة فيلم','مصر');
 const {nodes,requests}=setup([page(1,[a,b,c,d],false)]);
 await flush();
 const search=(query,expected)=>{
  nodes.query.value=query;nodes.searchBtn.dispatch('click');
  assert.deepEqual(nodes.results.children.map(n=>n.href),expected.map(row=>row.link),query);
 };
 search('الأسواق في القاهرة',[a]);
 search('الأسواق القاهرة',[a,b,d]);
 search('الأسواق في مصر',[a,b,d]);
 search('الأسواق في السودان',[c]);
 search('الأسواق في 26 نوفمبر 2026',[a,c]);
 search('26/11/2026 في',[a,c]);
 assert.deepEqual(requests,['/.netlify/functions/archive?page=1']);
});


test('unconsumed geographic connectors match complete headline words, not substrings',async()=>{
 const entries=[['sa','السعودية'],['eg','مصر'],['sd','السودان'],['so','الصومال'],['dj','جيبوتي'],['km','جزر القمر']];
 const pairs=[['من','منحة'],['عن','عنصر'],['في','فيلم'],['in','winter'],['from','fromage'],['en','energy'],['au','automobile'],['aux','auxiliary'],['dans','dansant'],['de','delight'],['du','durable'],['des','design'],['a','market'],['pour','pourquoi']];
 const rows=pairs.map(([word,fragment],i)=>{
  const [code,name]=entries[i%entries.length],label='case'+String(i).padStart(2,'0');
  const yes=item(code+'-search-2026-11-26-'+label+'-yes',label+' ('+word+') Cairo',name);
  const no=item(code+'-search-2026-11-26-'+label+'-no',label+' '+fragment+' Cairo',name);
  return {word,label,yes,no,name};
 });
 const {nodes,requests}=setup([page(1,rows.flatMap(row=>[row.yes,row.no]),false)]);
 await flush();
 for(const {word,label,yes,no,name} of rows){
  nodes.query.value=label+' '+word;nodes.searchBtn.dispatch('click');
  assert.deepEqual(nodes.results.children.map(n=>n.href),[yes.link],word);
  nodes.query.value=label;nodes.searchBtn.dispatch('click');
  assert.deepEqual(nodes.results.children.map(n=>n.href),[yes.link,no.link],label);
  nodes.query.value=label+' '+word+' '+name;nodes.searchBtn.dispatch('click');
  assert.deepEqual(nodes.results.children.map(n=>n.href),[yes.link,no.link],word+' geographic');
 }
 assert.deepEqual(requests,['/.netlify/functions/archive?page=1']);
});


test('country articles in natural French and English preserve internal detail links',async()=>{
 const entries=[['sa','السعودية'],['eg','مصر'],['sd','السودان'],['so','الصومال'],['dj','جيبوتي'],['km','جزر القمر']];
 const rows=entries.map(([code,name])=>item(code+'-search-2026-11-26','Markets',name));
 const literal=item('eg-search-2026-11-25','Coast de la mer','مصر');
 const {nodes,requests}=setup([page(1,[...rows,literal],false)]);
 await flush();
 const cases=[['Markets in the Sudan',2],['Markets from the Sudan',2],['Markets le Soudan',2],['Markets dans le Soudan',2],['Markets la Somalie',3],['Markets de la Somalie',3],['Markets dans la Somalie',3],['Markets les Comores',5],['Markets dans les Comores',5],['Markets in Saudi Arabia',0],['Markets in Egypt',1],['Markets de Djibouti',4]];
 for(const [query,index] of cases){
  nodes.query.value=query;nodes.searchBtn.dispatch('click');
  assert.deepEqual(nodes.results.children.map(n=>n.href),[rows[index].link],query);
 }
 nodes.query.value='Coast de la mer';nodes.searchBtn.dispatch('click');
 assert.deepEqual(nodes.results.children.map(n=>n.href),[literal.link]);
 assert.deepEqual(requests,['/.netlify/functions/archive?page=1']);
});

test('French dated country queries and English dated forms preserve archive permalinks',async()=>{
 const entries=[['sa','السعودية','Arabie saoudite'],['eg','مصر','Égypte'],['sd','السودان','Soudan'],['so','الصومال','Somalie'],['dj','جيبوتي','Djibouti'],['km','جزر القمر','Comores']];
 const rows=entries.map(([code,name])=>item(code+'-search-2026-11-26','Markets',name));
 const older=entries.map(([code,name])=>item(code+'-search-2026-11-25','Markets',name));
 const literal=item('eg-search-2026-11-24','Marché du port','مصر');
 const {nodes,requests}=setup([page(1,[...rows,...older,literal],false)]);
 await flush();
 for(const [i,[code,name,label]] of entries.entries()){
  for(const query of ['Markets '+label+' du 26 novembre 2026','Markets '+label+' du 26/11/2026','Markets '+name+' dated November 26, 2026','Markets '+name+' بتاريخ 26 نوفمبر 2026']){
   nodes.query.value=query;nodes.searchBtn.dispatch('click');
   assert.deepEqual(nodes.results.children.map(n=>n.href),[rows[i].link],query);
  }
 }
 nodes.query.value='Marché du port';nodes.searchBtn.dispatch('click');
 assert.deepEqual(nodes.results.children.map(n=>n.href),[literal.link]);
 assert.deepEqual(requests,['/.netlify/functions/archive?page=1']);
});

test('French first day and English ordinal dates preserve exact country archive links',async()=>{
 const entries=[['sa','السعودية','Arabie saoudite'],['eg','مصر','Égypte'],['sd','السودان','Soudan'],['so','الصومال','Somalie'],['dj','جيبوتي','Djibouti'],['km','جزر القمر','Comores']];
 const days=['01','02','03','11','12','13','21','22','23','26'];
 const rows=entries.flatMap(([code,name])=>days.map(day=>item(code+'-search-2026-11-'+day,'Markets',name)));
 const literal=item('eg-search-2026-11-24','21st Century Markets','مصر');
 const {nodes,requests}=setup([page(1,[...rows,literal],false)]);
 await flush();
 for(const [code,name,label] of entries){
  for(const [day,suffix] of [['01','st'],['02','nd'],['03','rd'],['11','th'],['12','th'],['13','th'],['21','st'],['22','nd'],['23','rd'],['26','th']]){
   const expected=rows.find(row=>row.link.endsWith(code+'-search-2026-11-'+day)).link;
   nodes.query.value='Markets '+name+' on November '+Number(day)+suffix+', 2026';
   nodes.searchBtn.dispatch('click');
   assert.deepEqual(nodes.results.children.map(n=>n.href),[expected],nodes.query.value);
  }
  nodes.query.value='Markets '+label+' le 1er novembre 2026';
  nodes.searchBtn.dispatch('click');
  assert.deepEqual(nodes.results.children.map(n=>n.href),[rows.find(row=>row.link.endsWith(code+'-search-2026-11-01')).link]);
 }
 nodes.query.value='Markets مصر on November 11st, 2026';
 nodes.searchBtn.dispatch('click');
 assert.deepEqual(nodes.results.children.map(n=>n.href),[]);
 nodes.query.value='21st Century Markets';
 nodes.searchBtn.dispatch('click');
 assert.deepEqual(nodes.results.children.map(n=>n.href),[literal.link]);
 assert.deepEqual(requests,['/.netlify/functions/archive?page=1']);
});

test('English day-first ordinal dates preserve country links and literal headlines',async()=>{
 const entries=[['sa','السعودية'],['eg','مصر'],['sd','السودان'],['so','الصومال'],['dj','جيبوتي'],['km','جزر القمر']];
 const days=['01','02','03','11','12','13','21','22','23','26'];
 const rows=entries.flatMap(([code,name])=>days.map(day=>item(code+'-search-2026-11-'+day,'Markets',name)));
 const literal=item('eg-search-2026-11-24','21st Century Markets','مصر');
 const {nodes,requests}=setup([page(1,[...rows,literal],false)]);
 await flush();
 for(const [code,name] of entries){
  for(const [day,suffix] of [['01','st'],['02','nd'],['03','rd'],['11','th'],['12','th'],['13','th'],['21','st'],['22','nd'],['23','rd'],['26','th']]){
   const expected=rows.find(row=>row.link.endsWith(code+'-search-2026-11-'+day)).link;
   for(const date of [Number(day)+suffix+' November 2026','the '+Number(day)+suffix+' of November 2026']){
    nodes.query.value='Markets '+name+' on '+date;
    nodes.searchBtn.dispatch('click');
    assert.deepEqual(nodes.results.children.map(n=>n.href),[expected],nodes.query.value);
   }
  }
 }
 nodes.query.value='Markets مصر on the 11st of November 2026';
 nodes.searchBtn.dispatch('click');
 assert.deepEqual(nodes.results.children.map(n=>n.href),[]);
 nodes.query.value='21st Century Markets';
 nodes.searchBtn.dispatch('click');
 assert.deepEqual(nodes.results.children.map(n=>n.href),[literal.link]);
 assert.deepEqual(requests,['/.netlify/functions/archive?page=1']);
});

test('English and French category phrases resolve exact country detail links without extra requests',async()=>{
 const entries=[['sa','السعودية'],['eg','مصر'],['sd','السودان'],['so','الصومال'],['dj','جيبوتي'],['km','جزر القمر']];
 const rows=entries.flatMap(([code,name])=>[
  item(code+'-search-2026-11-25','حصيلة الأسواق',name),
  item(code+'-week-2026-11-25','حصيلة الأسواق',name,'weekly'),
  item(code+'-music-2026-11-25','حصيلة الأسواق',name,'music')
 ]);
 const literal=item('eg-search-2026-11-26','Weekly market analysis','مصر');
 const topic={...item('topic-ab12','الأسواق في السودان','','topic'),date:'2026-11-25'};
 const {nodes,requests}=setup([page(1,[...rows,literal,topic],false)]);
 await flush();
 for(const [code,name] of entries){
  for(const [kind,labels] of [['search',['search trends','tendances de recherche']],['week',['weekly roundup','bilan hebdomadaire']],['music',['most-played songs','chansons les plus jouées']]]){
   for(const label of labels){
    nodes.query.value=label+' '+name+' 2026-11-25';
    nodes.searchBtn.dispatch('click');
    assert.deepEqual(nodes.results.children.map(n=>n.href),[rows.find(row=>row.link.endsWith(code+'-'+kind+'-2026-11-25')).link],nodes.query.value);
   }
  }
 }
 for(const label of ['topic file','dossier thématique']){
  nodes.query.value=label+' السودان';
  nodes.searchBtn.dispatch('click');
  assert.deepEqual(nodes.results.children.map(n=>n.href),[topic.link]);
 }
 nodes.query.value='weekly market';
 nodes.searchBtn.dispatch('click');
 assert.deepEqual(nodes.results.children.map(n=>n.href),[literal.link]);
 assert.deepEqual(requests,['/.netlify/functions/archive?page=1']);
});

test('multilingual country conjunctions join complete geographic labels without changing topic URLs',async()=>{
 const both=item('topic-ac01','الأسواق في السودان والصومال','','topic');
 const three=item('topic-ac02','الأسواق في السودان والصومال وجيبوتي','','topic');
 const islands=item('topic-ac03','الأسواق في مصر والسعودية وجزر القمر','','topic');
 const partial=item('topic-ac04','الأسواق في السودان','','topic');
 const literal=item('eg-search-2026-11-26','Research and markets','مصر');
 const unrelated=item('eg-search-2026-11-25','Research markets','مصر');
 const {nodes,requests}=setup([page(1,[both,three,islands,partial,literal,unrelated],false)]);
 await flush();
 for(const [query,expected] of [
  ['topic file Sudan and Somalia',[both,three]],
  ['dossier thématique Soudan et Somalie',[both,three]],
  ['topic file Sudan and Somalia and Djibouti',[three]],
  ['dossier thématique Soudan et Somalie et Djibouti',[three]],
  ['topic file Saudi Arabia and Egypt and Comoros',[islands]],
  ['dossier thématique Arabie saoudite et Égypte et Comores',[islands]],
  ['research and markets Egypt',[literal]],
  ['research et Egypt',[]]
 ]){
  nodes.query.value=query;
  nodes.searchBtn.dispatch('click');
  assert.deepEqual(nodes.results.children.map(n=>n.href),expected.map(row=>row.link),query);
 }
 assert.deepEqual(requests,['/.netlify/functions/archive?page=1']);
});

test('standalone Arabic country conjunctions join geographic constraints only',async()=>{
 const pair=item('topic-ad01','مؤشرات مصر قطر','','topic');
 const triple=item('topic-ad02','مؤشرات مصر قطر جيبوتي','','topic');
 const partial=item('topic-ad03','مؤشرات مصر','','topic');
 const east=item('topic-ad04','مؤشرات السودان الصومال جزر القمر','','topic');
 const literal=item('eg-search-2026-11-26','سوق و تجارة','مصر');
 const unrelated=item('eg-search-2026-11-25','سوق تجارة','مصر');
 const {nodes,requests}=setup([page(1,[pair,triple,partial,east,literal,unrelated],false)]);
 await flush();
 for(const [query,expected] of [
  ['ملف موضوع مصر و قطر',[pair,triple]],
  ['ملف موضوع مصر و قطر و جيبوتي',[triple]],
  ['ملف موضوع السودان و الصومال و جزر القمر',[east]],
  ['ملف موضوع مصر و قطر و السودان',[]],
  ['سوق و تجارة مصر',[literal]]
 ]){
  nodes.query.value=query;
  nodes.searchBtn.dispatch('click');
  assert.deepEqual(nodes.results.children.map(n=>n.href),expected.map(row=>row.link),query);
 }
 assert.deepEqual(requests,['/.netlify/functions/archive?page=1']);
});

test('ampersands join complete country labels without rewriting literal headlines',async()=>{
 const east=item('topic-af01','مؤشرات السودان الصومال جزر القمر','','topic');
 const horn=item('topic-af02','مؤشرات جيبوتي الصومال','','topic');
 const north=item('topic-af03','مؤشرات السعودية مصر','','topic');
 const partial=item('topic-af04','مؤشرات السودان','','topic');
 const literal=item('eg-search-2026-11-26','Research & markets','مصر');
 const unrelated=item('eg-search-2026-11-25','Research markets','مصر');
 const {nodes,requests}=setup([page(1,[east,horn,north,partial,literal,unrelated],false)]);
 await flush();
 for(const [query,expected] of [
  ['topic file Sudan&Somalia&Comoros',[east]],
  ['dossier thématique Djibouti & Somalie',[horn]],
  ['topic file Saudi Arabia & Egypt',[north]],
  ['ملف موضوع السودان & الصومال & جيبوتي',[]],
  ['research & markets Egypt',[literal]]
 ]){
  nodes.query.value=query;
  nodes.searchBtn.dispatch('click');
  assert.deepEqual(nodes.results.children.map(n=>n.href),expected.map(row=>row.link),query);
 }
 assert.deepEqual(requests,['/.netlify/functions/archive?page=1']);
});

test('repeated country aliases are one geographic constraint, not a literal conjunction',async()=>{
 const rows=[
  item('sd-search-2026-11-26','حصيلة السودان','السودان'),
  item('so-search-2026-11-26','حصيلة الصومال','الصومال'),
  item('km-search-2026-11-26','حصيلة جزر القمر','جزر القمر'),
  item('topic-ab12','مؤشرات جيبوتي والصومال','','topic'),
  item('sa-search-2026-11-26','Research and markets','السعودية'),
  item('eg-search-2026-11-26','Research markets','مصر')
 ];
 const {nodes,requests}=setup([page(1,rows,false)]);
 await flush();
 for(const [query,expected] of [
  ['Sudan and Soudan',[rows[0]]],
  ['Somalia & Somalie',[rows[1]]],
  ['Comores et جزر القمر',[rows[2]]],
  ['topic file Djibouti and جيبوتي',[rows[3]]],
  ['research and markets Saudi Arabia',[rows[4]]],
  ['research and markets Egypt',[]]
 ]){
  nodes.query.value=query;
  nodes.searchBtn.dispatch('click');
  assert.deepEqual(nodes.results.children.map(n=>n.href),expected.map(row=>row.link),query);
 }
 assert.deepEqual(requests,['/.netlify/functions/archive?page=1']);
});

test('geographic conjunctions accept repeated prepositions without dropping headline connectors',async()=>{
 const rows=[
  item('topic-ab12','مؤشرات السودان والصومال','','topic'),
  item('topic-bc23','جيبوتي وجزر القمر','','topic'),
  item('topic-cd34','مؤشرات السعودية ومصر','','topic'),
  item('sa-search-2026-11-26','Research and in markets','السعودية'),
  item('eg-search-2026-11-26','Research markets','مصر')
 ];
 const {nodes,requests}=setup([page(1,rows,false)]);
 await flush();
 for(const [query,expected] of [
  ['topic file in Sudan and in Somalia',[rows[0]]],
  ['dossier thématique au Soudan et en Somalie',[rows[0]]],
  ['topic file Djibouti & in Comoros',[rows[1]]],
  ['topic file in Saudi Arabia and in Egypt',[rows[2]]],
  ['research and in markets Egypt',[]]
 ]){
  nodes.query.value=query;
  nodes.searchBtn.dispatch('click');
  assert.deepEqual(nodes.results.children.map(n=>n.href),expected.map(row=>row.link),query);
 }
 assert.deepEqual(requests,['/.netlify/functions/archive?page=1']);
});

for(const stage of ['headers','body'])for(const initialPage of [0,1])test('archive '+stage+' deadline keeps page '+(initialPage+1)+' retryable',async()=>{
 const rows=[['sa','السعودية'],['eg','مصر'],['sd','السودان'],['so','الصومال'],['dj','جيبوتي'],['km','جزر القمر']].map(([code,name],i)=>{
  const row=item(code+'-search-2026-11-30','حصيلة '+name,name);
  return i%2?{...row,link:row.link+'/'}:row;
 });
 const existing=initialPage?rows.slice(0,2):[],remaining=initialPage?rows.slice(2):rows;
 const calls:string[]=[];let deadline:()=>void,reads=0,late=!initialPage;
 const {nodes}=setup([],{
  setTimeout(fn:()=>void,ms:number){assert.equal(ms,8500);deadline=fn;return 1;},
  clearTimeout(){},
  async fetch(url:string,options:{signal:AbortSignal}){
   calls.push(url);
   const n=Number(new URL(url,'https://preview.example').searchParams.get('page'));
   const expiring=late;
   if(expiring&&stage==='headers')deadline();
   return {ok:true,status:200,headers:new Headers(),async json(){
    reads++;
    if(expiring&&stage==='body')deadline();
    return initialPage&&n===1?page(1,existing,true):page(initialPage+1,remaining,false);
   }};
  }
 });
 await flush();
 if(initialPage){
  assert.deepEqual(nodes.results.children.map(n=>n.href),existing.map(row=>row.link));
  late=true;
  await nodes.loadMore.dispatch('click');
  await flush();
 }
 assert.deepEqual(nodes.results.children.map(n=>n.href),existing.map(row=>row.link));
 assert.match(nodes.status.textContent,/تعذر تحميل/);
 assert.equal(nodes.loadMore.hidden,false);
 assert.equal(nodes.loadMore.disabled,false);
 assert.equal(reads,initialPage+(stage==='headers'?0:1));
 late=false;
 await nodes.loadMore.dispatch('click');
 await flush();
 assert.deepEqual(nodes.results.children.map(n=>n.href),rows.map(row=>row.link));
 assert.equal(nodes.loadMore.hidden,true);
 assert.doesNotMatch(nodes.status.textContent,/تعذر تحميل/);
 const target='/.netlify/functions/archive?page='+(initialPage+1);
 assert.deepEqual(calls,initialPage?['/.netlify/functions/archive?page=1',target,target]:[target,target]);
});

for(const stage of ['error','late'])for(const behavior of ['pending','rejected'])for(const initialPage of [0,1])test('archive '+stage+' body cancellation '+behavior+' keeps page '+(initialPage+1)+' retryable',{timeout:1000},async()=>{
 const rows=[['sa','السعودية'],['eg','مصر'],['sd','السودان'],['so','الصومال'],['dj','جيبوتي'],['km','جزر القمر']].map(([code,name],i)=>{
  const row=item(code+'-search-2026-11-30','حصيلة '+name,name);
  return i%2?{...row,link:row.link+'/'}:row;
 });
 const existing=initialPage?rows.slice(0,2):[],remaining=initialPage?rows.slice(2):rows;
 const calls:string[]=[];let deadline:()=>void,reads=0,cancellations=0,failed=!initialPage;
 const {nodes}=setup([],{
  setTimeout(fn:()=>void,ms:number){assert.equal(ms,8500);deadline=fn;return 1;},
  clearTimeout(){},
  async fetch(url:string){
   calls.push(url);
   const n=Number(new URL(url,'https://preview.example').searchParams.get('page'));
   if(failed){
    if(stage==='late')deadline();
    return {ok:stage==='late',status:stage==='late'?200:503,headers:new Headers(),body:new ReadableStream({cancel(){
     cancellations++;
     return behavior==='pending'?new Promise<void>(()=>{}):Promise.reject(new Error('cancel rejected'));
    }}),async json(){reads++;throw new Error('unexpected body read');}};
   }
   return {ok:true,status:200,headers:new Headers(),async json(){reads++;return initialPage&&n===1?page(1,existing,true):page(initialPage+1,remaining,false);}};
  }
 });
 await flush();
 if(initialPage){
  assert.deepEqual(nodes.results.children.map(n=>n.href),existing.map(row=>row.link));
  failed=true;await nodes.loadMore.dispatch('click');await flush();
 }
 assert.equal(cancellations,1);
 assert.equal(reads,initialPage);
 assert.deepEqual(nodes.results.children.map(n=>n.href),existing.map(row=>row.link));
 assert.match(nodes.status.textContent,/تعذر تحميل/);
 assert.equal(nodes.loadMore.hidden,false);
 assert.equal(nodes.loadMore.disabled,false);
 failed=false;await nodes.loadMore.dispatch('click');await flush();
 assert.deepEqual(nodes.results.children.map(n=>n.href),rows.map(row=>row.link));
 assert.equal(nodes.loadMore.hidden,true);
 assert.doesNotMatch(nodes.status.textContent,/تعذر تحميل/);
 assert.equal(reads,initialPage+1);
 const target='/.netlify/functions/archive?page='+(initialPage+1);
 assert.deepEqual(calls,initialPage?['/.netlify/functions/archive?page=1',target,target]:[target,target]);
});


for(const [label,alter] of [
 ['count',p=>({...p,available_in_window:p.items.length+1})],
 ['total',p=>({...p,total_public_pages:100})],
 ['has_more',p=>({...p,has_more:false})],
 ['noninteger',p=>({...p,total_public_pages:205.5})]
])test('contradictory archive '+label+' metadata keeps the next page retryable',async()=>{
 const rows=[['sa','السعودية'],['eg','مصر'],['sd','السودان'],['so','الصومال'],['dj','جيبوتي'],['km','جزر القمر']].map(([code,name],i)=>{
  const row=item(code+'-search-2026-11-30','حصيلة '+name,name);
  return i%2?{...row,link:row.link+'/'}:row;
 });
 const enriched=(n,items,total)=>({...page(n,items,n<10&&n*100<total),available_in_window:items.length,total_public_pages:total});
 const first=enriched(1,rows.slice(0,2),205),second=enriched(2,rows.slice(2),205),third=enriched(3,[],205);
 const pages=[first,alter(second),second,third],calls=[];
 const {nodes}=setup([], {async fetch(url){calls.push(url);return {ok:true,status:200,headers:new Headers(),json:async()=>pages.shift()};}});
 await flush();
 await nodes.loadMore.dispatch('click');await flush();
 assert.deepEqual(nodes.results.children.map(n=>n.href),rows.slice(0,2).map(r=>r.link));
 assert.match(nodes.status.textContent,/تعذر تحميل/);
 assert.equal(nodes.loadMore.hidden,false);
 await nodes.loadMore.dispatch('click');await flush();
 assert.deepEqual(nodes.results.children.map(n=>n.href),rows.map(r=>r.link));
 assert.doesNotMatch(nodes.status.textContent,/تعذر تحميل/);
 await nodes.loadMore.dispatch('click');await flush();
 assert.equal(nodes.loadMore.hidden,true);
 assert.deepEqual(calls,['/.netlify/functions/archive?page=1','/.netlify/functions/archive?page=2','/.netlify/functions/archive?page=2','/.netlify/functions/archive?page=3']);
});


for(const [label,alter] of [
 ['page size',p=>({...p,per_page:50})],
 ['candidate window',p=>({...p,max_candidates:500})],
 ['wrong truncation',p=>({...p,window_truncated:true})],
 ['nonboolean truncation',p=>({...p,window_truncated:'false'})]
])test('contradictory archive '+label+' does not skip the next slice',async()=>{
 const rows=[['sa','السعودية'],['eg','مصر'],['sd','السودان'],['so','الصومال'],['dj','جيبوتي'],['km','جزر القمر']].map(([code,name],i)=>{
  const row=item(code+'-search-2026-11-30','حصيلة '+name,name);
  return i%2?{...row,link:row.link+'/'}:row;
 });
 const enriched=(n,items,total)=>({...page(n,items,n<10&&n*100<total),per_page:100,max_candidates:1000,window_truncated:total>1000,total_public_pages:total,available_in_window:items.length});
 const first=enriched(1,rows.slice(0,2),205),second=enriched(2,rows.slice(2),205),third=enriched(3,[],205);
 const pages=[first,alter(second),second,third],calls=[];
 const {nodes}=setup([], {async fetch(url){calls.push(url);return {ok:true,status:200,headers:new Headers(),json:async()=>pages.shift()};}});
 await flush();
 await nodes.loadMore.dispatch('click');await flush();
 assert.deepEqual(nodes.results.children.map(n=>n.href),rows.slice(0,2).map(r=>r.link));
 assert.match(nodes.status.textContent,/تعذر تحميل/);
 assert.equal(nodes.loadMore.hidden,false);
 await nodes.loadMore.dispatch('click');await flush();
 assert.deepEqual(nodes.results.children.map(n=>n.href),rows.map(r=>r.link));
 await nodes.loadMore.dispatch('click');await flush();
 assert.equal(nodes.loadMore.hidden,true);
 assert.deepEqual(calls,['/.netlify/functions/archive?page=1','/.netlify/functions/archive?page=2','/.netlify/functions/archive?page=2','/.netlify/functions/archive?page=3']);
});

for(const [status,headers] of [[202,{}],[206,{}],[200,{'content-range':'bytes 0-99/200'}]]){
 test('incomplete archive HTTP representation retains the retry cursor '+status+' '+JSON.stringify(headers),async()=>{
  const rows=[['sa','السعودية'],['eg','مصر'],['sd','السودان'],['so','الصومال'],['dj','جيبوتي'],['km','جزر القمر']].map(([code,name])=>item(code+'-search-2026-11-26','حصيلة '+name,name));
  const calls=[];let reads=0,cancels=0;
  const {nodes}=setup([], {async fetch(url){
   calls.push(url);
   const bad=calls.length===2;
   const payload=calls.length===1?page(1,rows.slice(0,1),true):page(2,rows.slice(1),false);
   return {ok:true,status:bad?status:200,headers:new Headers(bad?headers:{}),body:{cancel(){cancels++;return Promise.resolve();}},async json(){reads++;return payload;}};
  }});
  await flush();
  assert.deepEqual(nodes.results.children.map(n=>n.href),[rows[0].link]);
  await nodes.loadMore.dispatch('click');await flush();
  assert.equal(reads,1);assert.equal(cancels,1);
  assert.deepEqual(nodes.results.children.map(n=>n.href),[rows[0].link]);
  assert.match(nodes.status.textContent,/تعذر تحميل/);
  assert.equal(nodes.loadMore.hidden,false);
  await nodes.loadMore.dispatch('click');await flush();
  assert.equal(reads,2);
  assert.deepEqual(nodes.results.children.map(n=>n.href),rows.map(r=>r.link));
  assert.equal(nodes.loadMore.hidden,true);
  assert.deepEqual(calls,['/.netlify/functions/archive?page=1','/.netlify/functions/archive?page=2','/.netlify/functions/archive?page=2']);
 });
}


test('isolated UTF-16 surrogates cannot reserve valid archive detail links',async()=>{
 const rows=[['sa','السعودية'],['eg','مصر'],['sd','السودان'],['so','الصومال'],['dj','جيبوتي'],['km','جزر القمر']]
  .map(([code,name])=>item(code+'-search-2026-11-26','Économie '+name+' 👩‍💻',name));
 const malformed=rows.flatMap(row=>['\uD800','حصيلة\uDC00','\uD800أ\uDC00'].map(title=>({...row,title})));
 const {nodes}=setup([page(1,[...malformed,...rows],false)]);
 await flush();
 assert.deepEqual(nodes.results.children.map(n=>n.href),rows.map(r=>r.link));
 assert.deepEqual(nodes.results.children.map(n=>n.children[1].textContent),rows.map(r=>r.title));
});

test('attached Arabic conjunctions with repeated geographic prepositions preserve topic links',async()=>{
 const rows=[
  item('topic-ac21','مؤشرات السودان والصومال','','topic'),
  item('topic-ac22','مؤشرات جيبوتي وجزر القمر','','topic'),
  item('topic-ac23','مؤشرات السعودية ومصر','','topic'),
  item('eg-search-2026-11-26','الأسواق وفي تطور جديد','مصر'),
  item('eg-search-2026-11-27','الأسواق في تطور جديد','مصر')
 ];
 const pairs=[['السودان','الصومال'],['جيبوتي','جزر القمر'],['السعودية','مصر']];
 const {nodes,requests}=setup([page(1,rows,false)]);
 await flush();
 for(const [i,[first,second]] of pairs.entries())for(const prep of ['في','من','عن']){
  const query='ملف موضوع '+prep+' '+first+' و'+prep+' '+second;
  nodes.query.value=query;nodes.searchBtn.dispatch('click');
  assert.deepEqual(nodes.results.children.map(n=>n.href),[rows[i].link],query);
 }
 nodes.query.value='الأسواق وفي تطور مصر';nodes.searchBtn.dispatch('click');
 assert.deepEqual(nodes.results.children.map(n=>n.href),[rows[3].link]);
 assert.deepEqual(requests,['/.netlify/functions/archive?page=1']);
});

test('natural Arabic day-month-year connectors preserve country archive links',async()=>{
 const entries=[['sa','السعودية'],['eg','مصر'],['sd','السودان'],['so','الصومال'],['dj','جيبوتي'],['km','جزر القمر']];
 const rows=entries.flatMap(([code,name])=>[
  item(code+'-search-2026-11-26','حصيلة '+name,name),
  item(code+'-search-2026-11-27','حصيلة '+name,name)
 ]);
 rows.push(item('eg-search-2026-11-28','نتائج من القاهرة عام جديد','مصر'));
 const {nodes,requests}=setup([page(1,rows,false)]);
 await flush();
 for(const [i,[code,name]] of entries.entries()){
  for(const date of ['٢٦ من نوفمبر ٢٠٢٦','26 نوفمبر عام 2026','٢٦ من نوفمبر من سنة ٢٠٢٦','26 من نوفمبر من عام 2026']){
   const query='كلمات البحث في '+name+' يوم '+date;
   nodes.query.value=query;nodes.searchBtn.dispatch('click');
   assert.deepEqual(nodes.results.children.map(n=>n.href),[rows[i*2].link],query);
  }
 }
 nodes.query.value='نتائج من القاهرة عام جديد مصر';nodes.searchBtn.dispatch('click');
 assert.deepEqual(nodes.results.children.map(n=>n.href),[rows[12].link]);
 assert.deepEqual(requests,['/.netlify/functions/archive?page=1']);
});

test('compound Arabic date connectors preserve six-country archive links',async()=>{
 const entries=[['sa','السعودية'],['eg','مصر'],['sd','السودان'],['so','الصومال'],['dj','جيبوتي'],['km','جزر القمر']];
 const rows=entries.flatMap(([code,name])=>[
  item(code+'-search-2026-11-26','حصيلة '+name,name),
  item(code+'-search-2026-11-27','حصيلة '+name,name)
 ]);
 rows.push(item('eg-search-2026-11-28','نتائج في يوم جديد','مصر'));
 const {nodes,requests}=setup([page(1,rows,false)]);
 await flush();
 for(const [i,[code,name]] of entries.entries()){
  for(const date of ['في يوم ٢٦ نوفمبر ٢٠٢٦','في تاريخ 26/11/2026','يوم ٢٦ من شهر نوفمبر ٢٠٢٦','في يوم 26 من شهر نوفمبر عام 2026','يوم ٢٦ من نوفمبر ٢٠٢٦']){
   const query='كلمات البحث في '+name+' '+date;
   nodes.query.value=query;nodes.searchBtn.dispatch('click');
   assert.deepEqual(nodes.results.children.map(n=>n.href),[rows[i*2].link],query);
  }
 }
 nodes.query.value='نتائج في يوم جديد مصر';nodes.searchBtn.dispatch('click');
 assert.deepEqual(nodes.results.children.map(n=>n.href),[rows[12].link]);
 assert.deepEqual(requests,['/.netlify/functions/archive?page=1']);
});


for(const [badPage,truncated] of [[2,true],[10,undefined],[10,true]])test('legacy archive pagination contradiction at '+badPage+' truncated '+truncated+' keeps retry cursor',async()=>{
 const rows=[['sa','السعودية'],['eg','مصر'],['sd','السودان'],['so','الصومال'],['dj','جيبوتي'],['km','جزر القمر']].map(([code,name],i)=>{
  const row=item(code+'-search-2026-11-30','حصيلة '+name,name);
  return i%2?{...row,link:row.link+'/'}:row;
 });
 const calls=[];let rejected=false;
 const {nodes}=setup([], {async fetch(url){
  calls.push(url);
  const n=Number(url.split('=')[1]);
  const items=n===1?rows.slice(0,2):n===badPage?rows.slice(2):[];
  let payload=page(n,items,n<10);
  if(n===badPage&&!rejected){
   rejected=true;
   payload={...payload,has_more:n===10};
   if(truncated!==undefined)payload.window_truncated=truncated;
  }else if(truncated===true)payload.window_truncated=true;
  return {ok:true,status:200,headers:new Headers(),json:async()=>payload};
 }});
 await flush();
 for(let n=2;n<badPage;n++)await nodes.loadMore.dispatch('click');
 await nodes.loadMore.dispatch('click');await flush();
 assert.deepEqual(nodes.results.children.map(n=>n.href),rows.slice(0,2).map(r=>r.link));
 assert.match(nodes.status.textContent,/تعذر تحميل/);
 assert.equal(nodes.loadMore.hidden,false);
 await nodes.loadMore.dispatch('click');await flush();
 assert.deepEqual(nodes.results.children.map(n=>n.href),rows.map(r=>r.link));
 assert.doesNotMatch(nodes.status.textContent,/تعذر تحميل/);
 assert.equal(nodes.loadMore.hidden,badPage===10);
 assert.equal(calls[calls.length-1],'/.netlify/functions/archive?page='+badPage);
 assert.equal(calls[calls.length-2],calls[calls.length-1]);
});


test('publication timestamps cannot reserve valid archive destinations before deduplication',async()=>{
 const entries=[['sa','السعودية'],['eg','مصر'],['sd','السودان'],['so','الصومال'],['dj','جيبوتي'],['km','جزر القمر']];
 const rows=entries.flatMap(([code,name])=>[
  {...item(code+'-search-2026-11-26','حصيلة '+name,name),date_iso:'2026-11-27T00:00:00+03:00'},
  {...item(code+'-search-legacy','حصيلة سابقة '+name,name),date_iso:'2026-11-16T23:59:59.123+03:00'}
 ]);
 rows.push({...item('topic-ab12','ملف موضوع','','topic'),date_iso:'2026-11-16T00:00:00Z'});
 const invalid=rows.flatMap(row=>[
  null,'2026-02-30T00:00:00Z','2026-11-26T24:00:00Z',
  '2026-11-26T00:00:00Z\n','2026-11-26T00:00:00','2026-11-26T00:00:00+24:00',
  ...(!row.link.includes('2026-11-26')?['2026-11-27T00:00:00Z']:[])
 ].map(date_iso=>({...row,date_iso,title:'بيانات تالفة',link:row.link+'/'})));
 const {nodes,requests}=setup([page(1,[...invalid,...rows],false)]);
 await flush();
 assert.deepEqual(nodes.results.children.map(n=>n.href),rows.map(row=>row.link));
 assert.deepEqual(nodes.results.children.map(n=>n.children[1].textContent),rows.map(row=>row.title));
 assert.deepEqual(nodes.results.children.map(n=>n.children[2].textContent),rows.map(row=>row.date));
 assert.equal(requests.length,1);
});


for(const badPage of [1,2])test('redirected archive response cannot advance page '+badPage,async()=>{
 const entries=[['sa','السعودية'],['eg','مصر'],['sd','السودان'],['so','الصومال'],['dj','جيبوتي'],['km','جزر القمر']];
 const rows=entries.map(([code,name])=>item(code+'-search-2026-11-26','حصيلة '+name,name));
 const calls=[],modes=[];let attempts=0,reads=0,cancels=0;
 const {nodes}=setup([],{fetch:async(url,options)=>{
  calls.push(url);modes.push(options.redirect);
  const n=Number(url.split('=')[1]);
  if(n===badPage&&attempts++===0)return {
   status:200,redirected:true,headers:new Headers(),
   body:{cancel:async()=>{cancels++;}},
   json:async()=>{reads++;return page(n,rows,false);}
  };
  return {status:200,redirected:false,headers:new Headers(),
   json:async()=>page(n,badPage===2&&n===1?rows.slice(0,1):rows,n<badPage)};
 }});
 await flush();
 if(badPage===2){await nodes.loadMore.dispatch('click');await flush();}
 assert.equal(reads,0);
 assert.equal(cancels,1);
 assert.deepEqual(nodes.results.children.map(n=>n.href),badPage===1?[]:[rows[0].link]);
 assert.match(nodes.status.textContent,/تعذر تحميل/);
 assert.equal(nodes.loadMore.hidden,false);
 assert.equal(nodes.loadMore.disabled,false);
 await nodes.loadMore.dispatch('click');await flush();
 assert.deepEqual(nodes.results.children.map(n=>n.href),rows.map(r=>r.link));
 assert.equal(calls.at(-1),calls.at(-2));
 assert.ok(modes.every(mode=>mode==='error'));
 assert.equal(nodes.loadMore.hidden,true);
});


for(const badPage of [1,2])for(const mediaType of ['text/html','text/plain','application/problem+json','application/json, text/html','',"application/json; charset=UTF-8, text/html","application/json; charset=UTF-8, application/json","application/json; charset=UTF-8, application/problem+json"])test('incompatible archive media type does not advance page '+badPage+' '+mediaType,async()=>{
 const entries=[['sa','السعودية'],['eg','مصر'],['sd','السودان'],['so','الصومال'],['dj','جيبوتي'],['km','جزر القمر']];
 const rows=entries.map(([code,name])=>item(code+'-search-2026-11-26','حصيلة '+name,name));
 const calls=[];let rejected=false,reads=0,cancels=0;
 const {nodes}=setup([],{fetch:async(url)=>{
  calls.push(url);
  const n=Number(url.split('=')[1]);
  if(n===badPage&&!rejected){rejected=true;return {
   status:200,headers:new Headers({'content-type':mediaType}),
   body:{cancel:async()=>{cancels++;}},
   json:async()=>{reads++;return page(n,rows,false);}
  };}
  return {status:200,headers:new Headers({'content-type':'application/json; charset=UTF-8'}),
   json:async()=>page(n,badPage===2&&n===1?rows.slice(0,1):rows,n<badPage)};
 }});
 await flush();
 if(badPage===2){await nodes.loadMore.dispatch('click');await flush();}
 assert.equal(reads,0);
 assert.equal(cancels,1);
 assert.deepEqual(nodes.results.children.map(n=>n.href),badPage===1?[]:[rows[0].link]);
 assert.match(nodes.status.textContent,/تعذر تحميل/);
 assert.equal(nodes.loadMore.hidden,false);
 assert.equal(nodes.loadMore.disabled,false);
 await nodes.loadMore.dispatch('click');await flush();
 assert.deepEqual(nodes.results.children.map(n=>n.href),rows.map(row=>row.link));
 assert.equal(calls.at(-1),calls.at(-2));
 assert.equal(nodes.loadMore.hidden,true);
});


test('verified Somali and Shikomor country names find existing archive links without extra requests',async()=>{
 const entries=[['sa','السعودية'],['eg','مصر'],['sd','السودان'],['so','الصومال'],['dj','جيبوتي'],['km','جزر القمر']];
 const rows=entries.map(([code,name])=>item(code+'-search-2026-12-03','حصيلة '+name,name));
 const topic=item('topic-abcd','الأسواق في Soomaaliya و Komori','','topic');
 const other=item('topic-abce','Soomaaliyaan و Komorian','','topic');
 const {nodes,requests}=setup([page(1,[...rows,topic,other],false)]);
 await flush();
 for(const [query,code] of [
  ['Soomaaliya','so'],['Jamhuuriyadda Federaalka Soomaaliya','so'],['جمهورية الصومال الاتحادية','so'],
  ['Komori','km'],['Udzima wa Komori','km'],['Soomaaliya 2026-12-03','so'],['Komori كلمات البحث','km'],
  ['السعودية','sa'],['مصر','eg'],['السودان','sd'],['جيبوتي','dj']
 ]){
  nodes.query.value=query;nodes.searchBtn.dispatch('click');
  assert.deepEqual(nodes.results.children.map(n=>n.href),[rows.find(r=>r.link.includes('/'+code+'-search-')).link],query);
 }
 nodes.typeSelect.value='topic';
 for(const query of ['Soomaaliya','Komori','Jamhuuriyadda Federaalka Soomaaliya','Udzima wa Komori']){
  nodes.query.value=query;nodes.searchBtn.dispatch('click');
  assert.deepEqual(nodes.results.children.map(n=>n.href),[topic.link],query);
 }
 assert.equal(requests.length,1);
});


for(const failure of ['declared','stream','utf8'])test('bounded browser archive response preserves six-country links and retry cursor: '+failure,async()=>{
 const entries=[['sa','السعودية'],['eg','مصر'],['sd','السودان'],['so','الصومال'],['dj','جيبوتي'],['km','جزر القمر']];
 const rows=entries.map(([code,name])=>item(code+'-search-2026-12-03','حصيلة '+name,name));
 const calls=[];let failed=false,cancelled=0,pulled=0;
 const encoder=new TextEncoder();
 const {nodes}=setup([],{TextDecoder,fetch:async(url)=>{
  calls.push(url);
  const n=Number(url.split('=')[1]);
  if(n===2&&!failed){
   failed=true;
   const headers=new Headers({'content-type':'application/json'});
   if(failure==='declared')headers.set('content-length','1048577');
   if(failure==='stream')headers.set('content-length','1');
   return {status:200,headers,body:new ReadableStream({
    pull(controller){
     pulled++;
     controller.enqueue(failure==='utf8'?Uint8Array.of(0xff):new Uint8Array(262144));
    },
    cancel(){cancelled++;}
   },{highWaterMark:0}),json:async()=>{throw Error('unbounded parsing');}};
  }
  const bytes=encoder.encode(JSON.stringify(page(n,n===1?rows.slice(0,2):rows.slice(2),n===1)));
  return {status:200,headers:new Headers({'content-type':'application/json'}),body:new ReadableStream({
   start(controller){for(let i=0;i<bytes.length;i+=7)controller.enqueue(bytes.slice(i,i+7));controller.close();}
  }),json:async()=>{throw Error('unbounded parsing');}};
 }});
 // Await actual asynchronous stream consumption rather than a fixed microtask count.
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(nodes.results.children.map(n=>n.href),rows.slice(0,2).map(r=>r.link));
 await nodes.loadMore.dispatch('click');
 assert.deepEqual(nodes.results.children.map(n=>n.href),rows.slice(0,2).map(r=>r.link));
 assert.match(nodes.status.textContent,/تعذر تحميل/);
 assert.equal(cancelled,1);
 assert.equal(pulled,failure==='declared'?0:failure==='stream'?5:1);
 assert.equal(nodes.loadMore.disabled,false);
 await nodes.loadMore.dispatch('click');
 assert.deepEqual(nodes.results.children.map(n=>n.href),rows.map(r=>r.link));
 assert.deepEqual(nodes.results.children.map(n=>n.children[1].textContent),rows.map(r=>r.title));
 assert.deepEqual(calls,['/.netlify/functions/archive?page=1','/.netlify/functions/archive?page=2','/.netlify/functions/archive?page=2']);
 assert.equal(nodes.loadMore.hidden,true);
});


for(const mode of ['empty_chunks','stalled_read'])test('browser archive deadline cancels '+mode+' without losing six-country links',async()=>{
 const rows=[['sa','السعودية'],['eg','مصر'],['sd','السودان'],['so','الصومال'],['dj','جيبوتي'],['km','جزر القمر']].map(([code,name])=>item(code+'-search-2026-12-03','حصيلة '+name,name));
 const calls=[];let failed=false,cancelled=0,pulled=0;
 const {nodes}=setup([],{TextDecoder,
  setTimeout:(fn,ms)=>setTimeout(fn,ms===8500&&calls.length===1?0:ms),
  fetch:async(url)=>{
   calls.push(url);
   const n=Number(url.split('=')[1]);
   if(n===2&&!failed){
    failed=true;
    return {status:200,headers:new Headers({'content-type':'application/json'}),body:new ReadableStream({
     pull(controller){
      pulled++;
      if(mode==='empty_chunks')controller.enqueue(new Uint8Array(0));
      else return new Promise(()=>{});
     },
     cancel(){cancelled++;}
    },{highWaterMark:0})};
   }
   return {status:200,headers:new Headers(),json:async()=>page(n,n===1?rows.slice(0,2):rows.slice(2),n===1)};
  }
 });
 await flush();
 assert.deepEqual(nodes.results.children.map(n=>n.href),rows.slice(0,2).map(r=>r.link));
 await nodes.loadMore.dispatch('click');
 assert.equal(cancelled,1);
 assert.ok(pulled>0&&pulled<=1024);
 assert.deepEqual(nodes.results.children.map(n=>n.href),rows.slice(0,2).map(r=>r.link));
 assert.match(nodes.status.textContent,/تعذر تحميل/);
 assert.equal(nodes.loadMore.disabled,false);
 await nodes.loadMore.dispatch('click');await flush();
 assert.deepEqual(nodes.results.children.map(n=>n.href),rows.map(r=>r.link));
 assert.deepEqual(calls,['/.netlify/functions/archive?page=1','/.netlify/functions/archive?page=2','/.netlify/functions/archive?page=2']);
 assert.equal(nodes.loadMore.hidden,true);
});
