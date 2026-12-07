import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {buildEditorialCoverageSnapshot} from '../src/editorial-coverage-snapshot.mts';
const php=readFileSync(new URL('../atn-lightview.php',import.meta.url),'utf8');
const helper=php.match(/function atn_lightview_reviewed_coverage_html\(\$snapshot, \$detail, \$name, \$country\) \{[\s\S]*?\n\}/)?.[0];
const root='https://arabiatrend.com';
const url=(c:string)=>root+'/trend-archive/'+c+'-search-2026-12-06/?atn_item='+'b'.repeat(16);
const name='الأسواق المحلية', title='تقرير عن الأسواق';
function sample(c:string){
 return buildEditorialCoverageSnapshot({details:[{url:url(c),title:name,checked:true,country:c}],coverage:[{
  url:root+'/archives/123',title,status:'publish',reviewed:true,hrefs:[url(c)],countries:[c],
  reviewedLinks:[{detailUrl:url(c),country:c,topicMatch:true}]
 }]});
}
const stub=String.raw`
class WP_Post {
 public $post_type='post'; public $post_status='publish'; public $post_password='';
 public $post_title='تقرير عن الأسواق'; public $ID=123;
}
function get_post($id){global $lookups,$state;$lookups++;if($id!==123)return null;$p=new WP_Post();
 foreach($state as $key=>$value){if($key!=='permalink')$p->$key=$value;}return $p;}
function get_permalink($p){global $state;return $state['permalink']??'https://arabiatrend.com/archives/123';}
function esc_html($s){return htmlspecialchars($s,ENT_QUOTES,'UTF-8');}
function esc_url($s){return esc_html($s);}
function atn_lightview_archive_title_allowed($s){return trim($s)!=='';}
`;
function render(snapshot:unknown,c='sd',detail=url(c),state:Record<string,string>={}){
 assert.ok(helper);
 const code=stub+helper+String.raw`
 $x=json_decode(stream_get_contents(STDIN),true);$lookups=0;$state=$x['state'];
 $out=atn_lightview_reviewed_coverage_html($x['snapshot'],$x['detail'],$x['name'],$x['country']);
 echo json_encode(array('html'=>$out,'lookups'=>$lookups));
 `;
 const r=spawnSync('php',['-r',code],{input:JSON.stringify({snapshot:typeof snapshot==='string'?snapshot:JSON.stringify(snapshot),detail,name,country:c,state}),encoding:'utf8'});
 assert.equal(r.status,0,r.stderr);
 return JSON.parse(r.stdout) as {html:string;lookups:number};
}
test('focused archive consumes reviewed snapshot across six countries, rechecks the article and ignores supplied HTML',()=>{
 for(const c of ['sa','eg','sd','so','dj','km']){
  const s=sample(c);s.blocks[0].html='<script>untrusted</script>';
  const r=render(s,c);
  assert.equal(r.lookups,1);assert.ok(r.html.includes('<a href="'+root+'/archives/123">'+title+'</a>'));
  assert.ok(!r.html.includes('untrusted'));
 }
});
test('missing, malformed, wrong country, wrong focus or conflicting snapshots do not query articles',()=>{
 const s=sample('sd');
 for(const r of [render(''),render('{'),render(sample('eg')),render(s,'sd',url('so')),
  render({...s,blocks:[...s.blocks,...s.blocks]}),render({...s,scope:'other'})]){
  assert.deepEqual(r,{html:'',lookups:0});
 }
});
test('unpublished, password-protected, changed title or changed permalink cannot produce a link',()=>{
 for(const state of [{post_status:'draft'},{post_password:'secret'},{post_title:'عنوان مختلف'},{permalink:root+'/archives/999'}]){
  assert.deepEqual(render(sample('sd'),'sd',url('sd'),state),{html:'',lookups:1});
 }
});
test('coverage snapshot is read only inside the recognized archive focus branch',()=>{
 const branch=php.indexOf('if ($requested && isset($cards[$requested]))');
 const meta=php.indexOf("get_post_meta($post->ID, '_atn_reviewed_coverage_v1', true)");
 const end=php.indexOf('// One sequential replacement',branch);
 assert.ok(branch>=0&&meta>branch&&meta<end);
 assert.doesNotMatch(php,/update_post_meta\([^;\n]*_atn_reviewed_coverage_v1/);
});

test('one verified slash alias resolves the same archive item across six countries without changing article links',()=>{
 for(const c of ['sa','eg','sd','so','dj','km']){
  const s=sample(c), alias=url(c).replace('/?','?');
  s.blocks[0].detailUrl=alias;
  const r=render(s,c,url(c));
  assert.equal(r.lookups,1);
  assert.ok(r.html.includes('<a href="'+root+'/archives/123">'+title+'</a>'));
  assert.equal(render(sample(c),c,alias).lookups,1);
 }
});
test('duplicate slash aliases, malformed query or foreign country fail closed before article lookups',()=>{
 const s=sample('sd'),alias=url('sd').replace('/?','?');
 for(const result of [
  render({...s,blocks:[...s.blocks,{...s.blocks[0],detailUrl:alias}]}),
  render(s,'sd',url('sd')+'&other=1'),
  render(s,'sd',url('sd').replace('https://','http://')),
  render(sample('so'),'sd',url('so')),
  render({...s,blocks:[{...s.blocks[0],detailUrl:alias+'#fragment'}]})
 ])assert.deepEqual(result,{html:'',lookups:0});
});
