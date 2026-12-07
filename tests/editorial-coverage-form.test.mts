import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const file=fileURLToPath(new URL('../editorial/coverage-form.php',import.meta.url));
const fixture=String.raw`
class WP_Post {public $ID=10,$post_name='sd-search-2026-12-06',$post_password='',$post_content='saved';}
function is_user_logged_in(){global $x;return !($x['deny']??false);}
function wp_get_session_token(){return 'session';}
function current_user_can($cap,...$args){global $x;return !($x['no_cap']??false);}
function wp_create_nonce($action){return hash('sha256',$action);}
function wp_verify_nonce($n,$action){return $n===wp_create_nonce($action)?1:false;}
function get_post($id){return new WP_Post();}
function get_permalink($p){return 'https://arabiatrend.com/trend-archive/sd-search-2026-12-06/';}
function atn_lightview_archive_focus_post($p){return $p instanceof WP_Post;}
function atn_lightview_archive_title_allowed($s){return trim($s)!=='';}
class DB {public $posts='wp_posts',$postmeta='wp_postmeta';}
$x=json_decode(stream_get_contents(STDIN),true);
$_SERVER['REQUEST_METHOD']=$x['actual']??'POST';
if($x['override']??false)$_SERVER['HTTP_X_HTTP_METHOD_OVERRIDE']='GET';
$id=$x['id']??10;$page=get_permalink(null);$raw=$x['raw'];
try {
 if($x['render']??false){echo json_encode(ATN_Reviewed_Coverage_Form::render($id,$page,null,$raw));return;}
 $p=['atn_coverage'=>'save_v1','archive'=>'10','page'=>$page,'baseline'=>base64_encode($raw),
 'candidate'=>base64_encode($raw),'nonce'=>wp_create_nonce(ATN_Reviewed_Coverage_Write::nonceAction(10,$raw,$raw)),'confirm'=>'yes'];
 foreach($x['fields']??[] as $k=>$v){if($v===null)unset($p[$k]);else $p[$k]=$v;}
 echo json_encode(ATN_Reviewed_Coverage_Form::submit(new ATN_Reviewed_Coverage_Write(new DB()),$x['method']??'POST',$id,$p));
} catch(Throwable $e){echo json_encode($e->getMessage());}
`;
const raw=JSON.stringify({version:1,scope:'offline_reviewed_coverage_only',blocks:[]});
function run(x:Record<string,unknown>={}){
 const r=spawnSync('php',['-r','require $argv[1]; '+fixture,file],{input:JSON.stringify({raw,...x}),encoding:'utf8'});
 assert.ifError(r.error);assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);
}
test('review form safely displays exact candidate and requires explicit confirmation',()=>{
 const hostile=JSON.stringify({name:'</pre><script>alert(1)</script>'});
 const html=run({render:true,raw:hostile});
 assert.match(html,/name="confirm" value="yes" required/);
 assert.ok(!html.includes('<script>'));
 assert.match(html,/&lt;script&gt;/);
 assert.ok(html.includes(Buffer.from(hostile).toString('base64')));
 assert.equal(run({render:true,no_cap:true}),'editor_required');
});
test('valid approved bytes reach real writer; altered bytes or forged nonce fail closed',()=>{
 assert.equal(run(),'unchanged');
 assert.equal(run({fields:{candidate:Buffer.from(raw+' ').toString('base64')}}),'invalid_review');
 assert.equal(run({fields:{nonce:'forged'}}),'invalid_review');
 assert.equal(run({fields:{baseline:'-'}}),'invalid_review');
});
test('reject unconfirmed, cross-archive, malformed or overridden requests before storage',()=>{
 for(const x of [{fields:{confirm:null}},{fields:{confirm:'no'}},{id:11},{fields:{candidate:['bad']}},{fields:{candidate:'!!!'}},{fields:{extra:'x'}},{actual:'GET'},{method:'GET'},{override:true}]){
  assert.equal(run(x),'invalid_payload',JSON.stringify(x));
 }
 assert.equal(run({deny:true}),'editor_required');
 assert.equal(run({no_cap:true}),'editor_required');
 assert.equal(run({fields:{page:'https://arabiatrend.com/trend-archive/eg-search-2026-12-06/'}}),'invalid_archive');
});
