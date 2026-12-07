import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const file=fileURLToPath(new URL('../editorial/coverage-screen.php',import.meta.url));
const fixture=String.raw`
class WP_Post {public $ID=10,$post_name='sd-search-2026-12-06',$post_password='',$post_content='saved';}
function is_user_logged_in(){global $x;return !($x['deny']??false);}
function wp_get_session_token(){return 'session';}
function current_user_can($cap,...$args){global $x;return !($cap==='edit_post'&&($x['no_post']??false));}
function wp_create_nonce($action){return hash('sha256',$action);}
function wp_verify_nonce($n,$action){return $n===wp_create_nonce($action)?1:false;}
function get_post($id){return new WP_Post();}
function get_permalink($p){return 'https://arabiatrend.com/trend-archive/sd-search-2026-12-06/';}
function atn_lightview_archive_focus_post($p){return $p instanceof WP_Post;}
function atn_lightview_archive_title_allowed($s){return trim($s)!=='';}
class DB {public $posts='wp_posts',$postmeta='wp_postmeta';}
$x=json_decode(stream_get_contents(STDIN),true);
$_SERVER['REQUEST_METHOD']=$x['actual']??($x['method']??'GET');
if($x['override']??false)$_SERVER['HTTP_X_HTTP_METHOD_OVERRIDE']='GET';
$raw=$x['raw'];$page=get_permalink(null);$calls=0;
$screen=new ATN_Reviewed_Coverage_Screen(new ATN_Reviewed_Coverage_Write(new DB()),function($id)use(&$calls,$x,$page,$raw){
 $calls++;
 if($x['missing']??false)return null;
 if($x['fail']??false)throw new RuntimeException('private database message');
 return ['page'=>$page,'expected'=>$raw,'next'=>($x['changed']??false)?$raw.' ':$raw];
});
$q=['page'=>'atn-reviewed-coverage','archive'=>'10'];
foreach($x['query']??[] as $k=>$v){if($v===null)unset($q[$k]);else $q[$k]=$v;}
$review=hash('sha256',json_encode(['sd-search-2026-12-06',hash('sha256','saved'),[]],JSON_THROW_ON_ERROR));
$p=($x['method']??'GET')==='POST'?['atn_coverage'=>'save_v1','archive'=>'10','page'=>$page,
'baseline'=>base64_encode($raw),'candidate'=>base64_encode($raw),
'review'=>$review,'nonce'=>wp_create_nonce(ATN_Reviewed_Coverage_Write::nonceAction(10,$raw,$raw,$review)),'confirm'=>'yes']:[];
foreach($x['fields']??[] as $k=>$v){if($v===null)unset($p[$k]);else $p[$k]=$v;}
$r=$screen->handle($x['method']??'GET',$q,$p);echo json_encode([$r,$calls]);
`;
const raw=JSON.stringify({version:1,scope:'offline_reviewed_coverage_only',blocks:[]});
function run(x:Record<string,unknown>={}){
 const r=spawnSync('php',['-r','require $argv[1]; '+fixture,file],{input:JSON.stringify({raw,...x}),encoding:'utf8'});
 assert.ifError(r.error);assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);
}
test('explicit screen opens only a selected server proposal and supports archive selector',()=>{
 const [r,calls]=run();assert.equal(r.status,200);assert.equal(calls,1);assert.match(r.html,/name="confirm"/);
 const [selector,n]=run({query:{archive:null}});assert.equal(selector.status,200);assert.equal(n,0);assert.match(selector.html,/name="archive"/);
 assert.equal(run({missing:true})[0].status,404);
});
test('screen denies unauthorized or malformed requests before resolving proposal',()=>{
 for(const [x,status] of [[{deny:true},403],[{no_post:true},403],[{query:{archive:['10']}},400],
 [{query:{extra:'x'}},400],[{query:{archive:'0'}},400],[{actual:'POST'},405],[{override:true},405]] as const){
  const [r,calls]=run(x);assert.equal(r.status,status);assert.equal(calls,0);
 }
});
test('POST passes exact server proposal to writer and rejects changed or unapproved bytes',()=>{
 const [r]=run({method:'POST'});assert.equal(r.status,200);assert.match(r.html,/لا توجد إضافات/);
 assert.equal(run({method:'POST',changed:true})[0].status,409);
 assert.equal(run({method:'POST',fields:{candidate:'fake'}})[0].status,409);
 assert.equal(run({method:'POST',fields:{nonce:'fake'}})[0].status,403);
 assert.equal(run({method:'POST',fields:{confirm:null}})[0].status,400);
});
test('screen hides storage and resolver errors',()=>{
 const [r]=run({fail:true});assert.equal(r.status,503);assert.ok(!r.html.includes('private database message'));
});
