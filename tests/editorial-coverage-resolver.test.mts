import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const file=fileURLToPath(new URL('../editorial/coverage-resolver.php',import.meta.url));
const fixture=String.raw`
$x=json_decode(stream_get_contents(STDIN),true);
$root=sys_get_temp_dir().'/atn-resolver-'.bin2hex(random_bytes(8));mkdir($root,0700);mkdir($root.'/wp',0700);
define('ABSPATH',$root.'/wp/');
$_SERVER['DOCUMENT_ROOT']=$root.'/wp';
$path=$root.'/plan.json';
if($x['inside']??false)$path=$root.'/wp/plan.json';
file_put_contents($path,$x['rawPlan']??json_encode($x['plan']));chmod($path,($x['public']??false)?0644:0600);
if($x['hardlink']??false){if(!link($path,$root.'/wp/alias.json'))throw new RuntimeException('fixture_link_failed');}
class WP_Post {public $post_password='';}
function is_user_logged_in(){global $x;return !($x['deny']??false);}
function wp_get_session_token(){return 'session';}
function current_user_can($cap,...$args){return true;}
function get_post($id){return new WP_Post();}
function get_permalink($post){global $x;return $x['page'];}
function atn_lightview_archive_focus_post($p){return $p instanceof WP_Post;}
function atn_lightview_archive_title_allowed($s){return trim($s)!=='';}
class DB {public $posts='wp_posts',$postmeta='wp_postmeta',$last_error='',$calls=0;
 function prepare($s,...$args){if($args!==[262144,'_atn_reviewed_coverage_v1',10,'_atn_reviewed_coverage_v1']||strpos($s,'LIMIT 2')===false||strpos($s,'BINARY meta_key = BINARY %s')===false)throw new Exception('unbounded');return $s;}
 function get_results($s,$mode){global $x;$this->calls++;return $x['rows'];}}
$db=new DB();
try {$r=new ATN_Reviewed_Coverage_Resolver($db,$path);$out=['value'=>$r(10)];}
catch(Throwable $e){$out=['error'=>$e->getMessage()];}
finally{if($x['hardlink']??false)unlink($root.'/wp/alias.json');unlink($path);rmdir($root.'/wp');rmdir($root);}
echo json_encode([$out,$db->calls]);
`;
const page='https://arabiatrend.com/trend-archive/sd-search-2026-12-06/';
const old=JSON.stringify({version:1,scope:'offline_reviewed_coverage_only',blocks:[]});
const next=JSON.stringify({version:1,scope:'offline_reviewed_coverage_only',blocks:[{detailUrl:page+'?atn_item=1234567890abcdef',detailTitle:'السودان',country:'sd',articles:[{url:'https://arabiatrend.com/archives/100',title:'خبر السودان'}]}]});
const update={pageUrl:page,metaKey:'_atn_reviewed_coverage_v1',expectedMetaValue:old,metaValue:next};
const plan={version:1,scope:'offline_wordpress_coverage_preflight_only',updates:[update]};
function run(x:Record<string,unknown>={}){
 const r=spawnSync('php',['-r','require $argv[1]; '+fixture,file],{input:JSON.stringify({page,plan,rows:[{meta_value:old}],...x}),encoding:'utf8'});
 assert.ifError(r.error);assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);
}
test('resolver returns selected preflight proposal with exact current bytes',()=>{
 assert.deepEqual(run(),[{value:{page,expected:old,next}},1]);
 assert.deepEqual(run({plan:{...plan,updates:[{...update,expectedMetaValue:null}]},rows:[]}),[{value:{page,expected:null,next}},1]);
});
test('stale, duplicate or oversized baseline fails closed; applied proposal is not replayed',()=>{
 for(const rows of [[],[{meta_value:old+' '}],[{meta_value:old},{meta_value:old}],[{meta_value:null}]])
  assert.deepEqual(run({rows}),[{error:'stale_metadata'},1]);
 assert.deepEqual(run({rows:[{meta_value:next}]}),[{value:null},1]);
});
test('reject untrusted plan and never query database without permission or a matching page',()=>{
 for(const x of [{inside:true},{public:true},{plan:{...plan,scope:'offline_wordpress_coverage_merge_only'}},{plan:{...plan,updates:[update,update]}}])
  assert.deepEqual(run(x),[{error:'invalid_plan'},0]);
 assert.deepEqual(run({deny:true}),[{error:'editor_required'},0]);
 assert.deepEqual(run({page:page.replace('/sd-','/eg-')}),[{value:null},0]);
});

test('resolver distinguishes JSON update lists from numeric-key objects before any metadata read',()=>{
 for(const updates of [{},{'0':update},{'0':update,'1':{...update,pageUrl:page.replace('/sd-','/eg-')}},{'1':update},null,true,'', [null], [[]]]){
  assert.deepEqual(run({rawPlan:JSON.stringify({...plan,updates})}),[{error:'invalid_plan'},0]);
 }
 assert.deepEqual(run({rawPlan:JSON.stringify({...plan,updates:[]})}),[{value:null},0]);
 assert.deepEqual(run({rawPlan:JSON.stringify(plan)}),[{value:{page,expected:old,next}},1]);
});

test('resolver rejects repeated decoded plan keys before any metadata read',()=>{
 const raw=JSON.stringify(plan);
 const variants=[
  raw.replace('"version":1','"version":2,"version":1'),
  raw.replace('"version":1','"version":2,"versi\\u006fn":1'),
  raw.replace('"updates":','"updates":[],"updates":'),
  raw.replace('"pageUrl":','"pageUrl":"https://arabiatrend.com/trend-archive/eg-search-2026-12-06/","pageUrl":'),
  raw.replace('"expectedMetaValue":','"expectedMetaValue":null,"expectedMetaValue":'),
  raw.replace('"metaValue":','"metaValue":"invalid","meta\\u0056alue":'),
 ];
 for(const rawPlan of variants){
  assert.notEqual(rawPlan,raw);
  assert.deepEqual(run({rawPlan}),[{error:'invalid_plan'},0]);
 }
 // Repeated key names across independent objects are valid.
 const second=countryUpdate('eg',[101]);
 assert.deepEqual(run({rawPlan:JSON.stringify({...plan,updates:[update,second]})}),[{value:{page,expected:old,next}},1]);
});

function countryUpdate(country:string,ids:number[],existing:number[]=[]){
 const pageUrl=page.replace('/sd-','/'+country+'-');
 const snapshot=(list:number[])=>JSON.stringify({version:1,scope:'offline_reviewed_coverage_only',blocks:list.length?[{
  detailUrl:pageUrl+'?atn_item=1234567890abcdef',detailTitle:'الأسواق',country,
  articles:list.map(id=>({url:'https://arabiatrend.com/archives/'+id,title:'خبر '+id}))
 }]:[]});
 return {...update,pageUrl,expectedMetaValue:snapshot(existing),metaValue:snapshot([...existing,...ids])};
}

test('whole-plan distinct new article budget is enforced before any database read',()=>{
 for(const countries of [['sd','so'],['dj','km'],['sa','eg']]){
  const [first,second]=countries;
  const a=countryUpdate(first,[101,102,103]),b=countryUpdate(second,[104,105,106]);
  for(const updates of [[a,b],[b,a]]){
   assert.deepEqual(run({page:a.pageUrl,plan:{...plan,updates},rows:[{meta_value:a.expectedMetaValue}]}),[{error:'invalid_plan'},0]);
  }
  const shared=countryUpdate(second,[103,104,105]);
  assert.deepEqual(run({page:a.pageUrl,plan:{...plan,updates:[a,shared]},rows:[{meta_value:a.expectedMetaValue}]}),
   [{value:{page:a.pageUrl,expected:a.expectedMetaValue,next:a.metaValue}},1]);
 }
});
test('existing articles do not consume the shared addition budget; slash aliases count once',()=>{
 const a=countryUpdate('sd',[101,102,103],[900,901]);
 const b=countryUpdate('so',[103,104,105],[902,903]);
 const alias={...b,metaValue:b.metaValue.replace('/archives/103"','/archives/103/"')};
 const args={page:a.pageUrl,rows:[{meta_value:a.expectedMetaValue}]};
 assert.deepEqual(run({...args,plan:{...plan,updates:[a,alias]}}),
  [{value:{page:a.pageUrl,expected:a.expectedMetaValue,next:a.metaValue}},1]);
 const conflict={...b,metaValue:b.metaValue.replace('خبر 103','عنوان مختلف')};
 assert.deepEqual(run({...args,plan:{...plan,updates:[a,conflict]}}),[{error:'invalid_plan'},0]);
});
test('invalid non-selected snapshot cannot be concealed in an otherwise valid plan',()=>{
 const second={...update,pageUrl:page.replace('/sd-','/eg-')};
 assert.deepEqual(run({plan:{...plan,updates:[update,second]}}),[{error:'invalid_snapshot'},0]);
});


test('a private plan with a second hard link under the web root is refused before metadata access',()=>{
 assert.deepEqual(run({hardlink:true}),[{error:'invalid_plan'},0]);
 assert.deepEqual(run(),[{value:{page,expected:old,next}},1]);
});
