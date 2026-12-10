import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const file=fileURLToPath(new URL('../community/owner-routes.php',import.meta.url));
// WordPress function and wpdb contract doubles, with no live mail or database.
const fixture=`
class WP_User {
 public $ID=7;public $user_email='member@example.com';
 function exists(){return $this->ID>0;}
}
$user=new WP_User();$session='session-token';$logged=true;$salt=str_repeat('s',64);$mail=[];$send=true;$nonces=[];
function is_user_logged_in(){global $logged;return $logged;}
function wp_get_session_token(){global $session;return $session;}
function wp_get_current_user(){global $user;return $user;}
function wp_salt($scheme){global $salt;return $salt;}
function wp_verify_nonce($nonce,$action){global $nonces;$nonces[]=$action;return $nonce===$action.'-nonce'?1:false;}
function wp_mail($email,$subject,$body,$headers){global $mail,$send;$mail[]=[$email,$subject,$body,$headers];return $send;}
class WiringDB {
 public $prefix='wp_';public $last_error='';public $rows=[];public $quota=[];public $calls=[];
 function prepare($sql,...$args){return json_encode([$sql,$args]);}
 function get_row($p,$mode){[$sql,$a]=json_decode($p,true);$this->calls[]=[$sql,$a];
  if(strpos($sql,'WHERE user_id')!==false)return $this->rows[$a[0]]??null;
  foreach($this->rows as $r)if($r['verification_token']===$a[0])return $r;
  return null;
 }
 function query($p){[$sql,$a]=json_decode($p,true);$this->calls[]=[$sql,$a];
  if(strpos($sql,'INSERT INTO wp_atn_community_quota')===0){[$action,$bucket,$window]=$a;$k=$action.':'.$bucket;if(isset($this->quota[$k]))return 0;$this->quota[$k]=[$window,0];return 1;}
  if(strpos($sql,'UPDATE wp_atn_community_quota')===0){[$w,$w2,$action,$bucket,$w3,$w4,$limit]=$a;$k=$action.':'.$bucket;[$old,$hits]=$this->quota[$k];if(!($old<$w3||($old===$w4&&$hits<$limit)))return 0;$this->quota[$k]=[$w2,$old<$w?1:$hits+1];return 1;}
  [$u,$c,$l,$j,$e,$t]=$a;if(isset($this->rows[$u]))return 0;
  $this->rows[$u]=['id'=>(string)(count($this->rows)+1),'country'=>$c,'level'=>$l,'joined_on'=>$j,'expires_on'=>$e,'suspended'=>0,'verification_token'=>$t,'revision'=>1];return 1;
 }
}
$db=new WiringDB();$now=strtotime('2026-12-05T00:21:00+03:00');$w=new ATN_Community_WordPress($db,$now);
$r=$w->requests();
class WP_REST_Request {
 public $rawBody=null;private $method;private $data;private $nonce;private $type;private $query;private $override;
 function __construct($method,$data=[],$nonce='wp_rest-nonce',$type=true,$query=[],$override=null){
  $this->method=$method;$this->data=$data;$this->nonce=$nonce;$this->type=$type;$this->query=$query;$this->override=$override;
  $_SERVER['REQUEST_METHOD']=$method;
 }
 function get_header($name){return $name==='X-WP-Nonce'?$this->nonce:($name==='X-HTTP-Method-Override'?$this->override:null);}
 function get_method(){return $this->method;}
 function get_query_params(){return $this->query;}
 function is_json_content_type(){return $this->type;}
 function get_body(){if($this->rawBody!==null)return $this->rawBody;return $this->method==='GET'&&$this->data===[]?'':json_encode($this->data);}
 function get_json_params(){return $this->data;}
}
class WP_REST_Response {
 public $data;public $status;public $headers=[];
 function __construct($data,$status){$this->data=$data;$this->status=$status;}
 function header($name,$value){$this->headers[$name]=$value;}
}
$routes=[];
function register_rest_route($ns,$path,$args){global $routes;$routes[$path]=[$ns,$args];}
function wp_create_nonce($action){return $action.'-nonce';}
$controller=new ATN_Community_Owner_Routes($w);
function fail($fn){try{$fn();return 'unexpected';}catch(Throwable $e){return $e->getMessage();}}
`;
function run(body:string){
 const r=spawnSync('php',['-r','require $argv[1]; '+fixture+body,file],{encoding:'utf8'});
 assert.ifError(r.error);assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);
}
test('constructing WordPress community wiring performs no queries or mail',()=>{
 assert.deepEqual(run('echo json_encode([$db->calls,$mail,$nonces]);'),[[],[],[]]);
});
test('session and action-specific nonce are required before quota or delivery',()=>{
 const x=run("$session='';$a=fail(fn()=>$r->requestProof('POST','atn_community_enrollment_request-nonce','SA'));$session='session-token';$b=fail(fn()=>$r->requestProof('POST','atn_community_membership_renew-nonce','SA'));$logged=false;$c=fail(fn()=>$r->view());echo json_encode([$a,$b,$c,$db->calls,$mail,$nonces]);");
 assert.deepEqual(x,['authentication_required','invalid_csrf','authentication_required',[],[],['atn_community_enrollment_request']]);
});
test('approved request delivers plain text to session email and confirms through independently constructed adapter',()=>{
 const [response,mail,a,publicView,rows]=run("$response=$r->requestProof('POST','atn_community_enrollment_request-nonce','SA');$proof=explode(\"\\n\\n\",$mail[0][2])[1];$r=(new ATN_Community_WordPress($db,$now+1))->requests();$a=$r->confirm('POST','atn_community_enrollment_confirm-nonce','SA',$proof);$public=$w->verification('192.0.2.7')->verify('GET',$a['verification_token']);echo json_encode([$response,$mail,$a,$public,$db->rows]);");
 assert.deepEqual(response,{status:'verification_requested'});assert.equal(mail.length,1);assert.equal(mail[0][0],'member@example.com');assert.deepEqual(mail[0][3],['Content-Type: text/plain; charset=UTF-8']);
 assert.equal(a.level,'reader');assert.equal(a.number,'AT-000001');assert.equal(a.joined_on,'2026-12-05');assert.equal(Object.keys(rows).length,1);
 assert.deepEqual(publicView.body,{level:'reader',status:'active',expires_on:'2027-12-05'});
});
test('WordPress adapter enforces persistent quota and never sends mail after exhaustion',()=>{
 const [responses,mail,rows]=run("$out=[];for($i=0;$i<4;$i++){ $r=(new ATN_Community_WordPress($db,$now))->requests();$out[]=fail(fn()=>$r->requestProof('POST','atn_community_enrollment_request-nonce','SA'));}echo json_encode([$out,count($mail),$db->rows]);");
 assert.deepEqual(responses,['unexpected','unexpected','unexpected','rate_limited']);assert.equal(mail,3);assert.deepEqual(rows,[]);
});
test('weak secrets, failed mail and untrusted peer syntax fail closed',()=>{
 const [weak,delivery,verify,rows]=run("$salt='short';$a=fail(fn()=>new ATN_Community_WordPress($db,$now));$send=false;$b=fail(fn()=>$r->requestProof('POST','atn_community_enrollment_request-nonce','SA'));$c=$w->verification('192.0.2.7, 192.0.2.8')->verify('GET',str_repeat('a',64));echo json_encode([$a,$b,$c,$db->rows]);");
 assert.equal(weak,'community_secret_unavailable');assert.equal(delivery,'delivery_failed');assert.equal(verify.status,503);assert.deepEqual(rows,[]);
});

test('owner routes register only explicitly, with distinct methods and permission callbacks',()=>{
 const [before,paths,methods,permissions,calls]=run("$before=count($routes);$controller->register();$paths=array_keys($routes);$methods=[];$permissions=[];foreach($routes as $route){$methods[]=$route[1]['methods'];$permissions[]=call_user_func($route[1]['permission_callback'],new WP_REST_Request('GET'));}echo json_encode([$before,$paths,$methods,$permissions,$db->calls]);");
 assert.equal(before,0);
 assert.deepEqual(paths,['/membership','/enrollment-request','/enrollment-confirm','/membership-renew']);
 assert.deepEqual(methods,['GET','POST','POST','POST']);assert.deepEqual(permissions,[true,true,true,true]);assert.deepEqual(calls,[]);
});
test('owner routes reject missing REST nonce and invalid session before database or mail',()=>{
 const [a,b,c,calls,mail]=run("$a=$controller->handle('view',new WP_REST_Request('GET',[],'bad'));$session='';$b=$controller->handle('view',new WP_REST_Request('GET'));$session='session-token';$c=$controller->handle('enrollment_request',new WP_REST_Request('GET'));echo json_encode([$a,$b,$c,$db->calls,$mail]);");
 assert.equal(a.status,403);assert.equal(b.status,403);assert.equal(c.status,405);
 for(const r of [a,b,c])assert.equal(r.headers['Cache-Control'],'private, no-store, max-age=0');
 assert.deepEqual(calls,[]);assert.deepEqual(mail,[]);
});
test('owner routes reject extra identity, malformed payload, oversized proof and non-JSON before service calls',()=>{
 const [out,calls,mail]=run("$out=[];foreach([new WP_REST_Request('POST',['nonce'=>'n','country'=>'SA','user_id'=>9]),new WP_REST_Request('POST',['nonce'=>[],'country'=>'SA']),new WP_REST_Request('POST',['nonce'=>'n','country'=>'SA'],'wp_rest-nonce',false),new WP_REST_Request('POST',['nonce'=>'n','country'=>null])] as $req){$out[]=$controller->handle('enrollment_request',$req)->status;}$out[]=$controller->handle('enrollment_confirm',new WP_REST_Request('POST',['nonce'=>'n','country'=>'SA','proof'=>str_repeat('x',3000)]))->status;$out[]=$controller->handle('membership_renew',new WP_REST_Request('POST',['nonce'=>'n','revision'=>'1']))->status;echo json_encode([$out,$db->calls,$mail]);");
 assert.deepEqual(out,[400,400,400,400,400,400]);assert.deepEqual(calls,[]);assert.deepEqual(mail,[]);
});
test('owner REST flow issues action nonces, sends proof only to account email and returns private owner state',()=>{
 const [view,send,confirm,other,mail]=run("$view=$controller->handle('view',new WP_REST_Request('GET'));$n=$view->data['nonces'];$send=$controller->handle('enrollment_request',new WP_REST_Request('POST',['nonce'=>$n['enrollment_request'],'country'=>'SA']));$proof=explode(\"\\n\\n\",$mail[0][2])[1];$confirm=$controller->handle('enrollment_confirm',new WP_REST_Request('POST',['nonce'=>$n['enrollment_confirm'],'country'=>'SA','proof'=>$proof]));$user->ID=9;$other=$controller->handle('view',new WP_REST_Request('GET'));echo json_encode([$view,$send,$confirm,$other,count($mail)]);");
 assert.equal(view.data.member,null);assert.equal(send.status,200);assert.deepEqual(send.data,{status:'verification_requested'});
 assert.equal(confirm.status,200);assert.equal(confirm.data.level,'reader');assert.equal(confirm.data.number,'AT-000001');assert.equal(other.data.member,null);assert.equal(mail,1);
 for(const r of [view,send,confirm,other]){assert.equal(r.headers['Cache-Control'],'private, no-store, max-age=0');assert.equal(r.headers['X-Robots-Tag'],'noindex, nofollow, noarchive');}
 assert.ok(!('email' in confirm.data));assert.ok(!('user_id' in confirm.data));
});
test('owner REST routes map expected failures without revealing internal errors',()=>{
 const [csrf,delivery,proof,missing]=run("$csrf=$controller->handle('enrollment_request',new WP_REST_Request('POST',['nonce'=>'bad','country'=>'SA']));$send=false;$delivery=$controller->handle('enrollment_request',new WP_REST_Request('POST',['nonce'=>'atn_community_enrollment_request-nonce','country'=>'SA']));$proof=$controller->handle('enrollment_confirm',new WP_REST_Request('POST',['nonce'=>'atn_community_enrollment_confirm-nonce','country'=>'SA','proof'=>'bad']));$missing=$controller->handle('membership_renew',new WP_REST_Request('POST',['nonce'=>'atn_community_membership_renew-nonce','revision'=>1]));echo json_encode([$csrf,$delivery,$proof,$missing]);");
 assert.deepEqual([csrf.status,delivery.status,proof.status,missing.status],[403,503,400,404]);assert.deepEqual(delivery.data,{error:'community_unavailable'});
});

test('owner REST rejects URL-carried proofs, JSONP, embedding and method overrides before queries or mail',()=>{
 const [statuses,calls,mail]=run("$out=[];foreach([['proof'=>'secret'],['_jsonp'=>'callback'],['_embed'=>'1'],['_method'=>'POST'],['rest_route'=>'/atn-community/v1/verify']] as $q){$out[]=$controller->handle('enrollment_request',new WP_REST_Request('POST',['nonce'=>'atn_community_enrollment_request-nonce','country'=>'SA'],'wp_rest-nonce',true,$q))->status;}$out[]=$controller->handle('enrollment_request',new WP_REST_Request('POST',['nonce'=>'atn_community_enrollment_request-nonce','country'=>'SA'],'wp_rest-nonce',true,[],'POST'))->status;$req=new WP_REST_Request('POST');$_SERVER['REQUEST_METHOD']='GET';$out[]=$controller->handle('enrollment_request',$req)->status;$out[]=$controller->handle('view',new WP_REST_Request('GET',['proof'=>'secret']))->status;echo json_encode([$out,$db->calls,$mail]);");
 assert.deepEqual(statuses,[400,400,400,400,400,400,405,400]);assert.deepEqual(calls,[]);assert.deepEqual(mail,[]);
});
test('owner REST preserves exact WordPress plain-permalink routing without exposing URL credentials',()=>{
 const [view,send,mail]=run("$view=$controller->handle('view',new WP_REST_Request('GET',[],'wp_rest-nonce',true,['rest_route'=>'/atn-community/v1/membership']));$send=$controller->handle('enrollment_request',new WP_REST_Request('POST',['nonce'=>$view->data['nonces']['enrollment_request'],'country'=>'KM'],'wp_rest-nonce',true,['rest_route'=>'/atn-community/v1/enrollment-request']));echo json_encode([$view,$send,count($mail)]);");
 assert.equal(view.status,200);assert.equal(send.status,200);assert.equal(mail,1);
 assert.equal(send.headers['Referrer-Policy'],'no-referrer');
});

test('owner REST lookup returns 429 without issuing action nonces after quota exhaustion',()=>{
 const [statuses,last,reads,mail]=run("$out=[];for($i=0;$i<21;$i++){ $controller=new ATN_Community_Owner_Routes(new ATN_Community_WordPress($db,$now));$last=$controller->handle('view',new WP_REST_Request('GET'));$out[]=$last->status;}$reads=count(array_filter($db->calls,fn($c)=>strpos($c[0],'SELECT')===0));echo json_encode([$out,$last,$reads,count($mail)]);");
 assert.deepEqual(statuses,[...Array(20).fill(200),429]);
 assert.deepEqual(last.data,{error:'rate_limited'});
 assert.equal(last.headers['Cache-Control'],'private, no-store, max-age=0');
 assert.equal(reads,20);assert.equal(mail,0);
});

test('owner mutations reject duplicate literal and escaped JSON fields before quota, mail or storage',()=>{
 const [statuses,calls,mail]=run(String.raw`
 $cases=[
 ['enrollment_request','{"nonce":"old","nonce":"atn_community_enrollment_request-nonce","country":"SA"}'],
 ['enrollment_request','{"nonce":"atn_community_enrollment_request-nonce","country":"EG","\u0063ountry":"SA"}'],
 ['enrollment_request','{"nonce":"atn_community_enrollment_request-nonce","\u0063ountry":"SD"}'],
 ['enrollment_confirm','{"nonce":"atn_community_enrollment_confirm-nonce","country":"SO","proof":"old","proof":"new"}'],
 ['enrollment_confirm','{"nonce":"atn_community_enrollment_confirm-nonce","country":"DJ","proof":"old","\u0070roof":"new"}'],
 ['membership_renew','{"nonce":"atn_community_membership_renew-nonce","revision":1,"revision":2}'],
 ['membership_renew','{"nonce":"atn_community_membership_renew-nonce","revision":1,"\u0072evision":2}']
 ];
 $statuses=[];foreach($cases as [$action,$raw]){$req=new WP_REST_Request('POST',json_decode($raw,true));$req->rawBody=$raw;$statuses[]=$controller->handle($action,$req)->status;}
 echo json_encode([$statuses,$db->calls,$mail]);
 `);
 assert.deepEqual(statuses,Array(7).fill(400));assert.deepEqual(calls,[]);assert.deepEqual(mail,[]);
});
test('owner mutation permits reordered literal fields and JSON whitespace',()=>{
 const [status,mail]=run(String.raw`
 $raw=' { "country" : "KM" , "nonce" : "atn_community_enrollment_request-nonce" } ';
 $req=new WP_REST_Request('POST',json_decode($raw,true));$req->rawBody=$raw;
 echo json_encode([$controller->handle('enrollment_request',$req)->status,count($mail)]);
 `);
 assert.equal(status,200);assert.equal(mail,1);
});
