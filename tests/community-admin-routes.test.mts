import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const file=fileURLToPath(new URL('../community/admin-routes.php',import.meta.url));
const fixture=`
class DB {
 public $prefix='wp_';public $last_error='';public $calls=[];public $audit=[];public $snapshot;
 public $row=['id'=>'7','country'=>'SA','level'=>'reader','joined_on'=>'2026-12-05','expires_on'=>'2027-12-05','suspended'=>'0','revision'=>'1','verification_token'=>'secret','email'=>'private@example.com'];
 function prepare($q,...$a){$this->calls[]=[$q,$a];return json_encode([$q,$a]);}
 function get_results($p,$mode){[$q,$a]=json_decode($p,true);if(strpos($q,'community_audit')!==false)return $this->audit;
  if(strpos($q,'WHERE id =')!==false)return $a[0]===$this->row['id']?[$this->row]:[];
  return $a[0]==='0'?[$this->row]:[];}
 function get_row($p,$mode){[$q,$a]=json_decode($p,true);return $a[0]==='7'?$this->row:null;}
 function query($q){$this->calls[]=$q;if($q==='START TRANSACTION')$this->snapshot=[$this->row,$this->audit];if($q==='ROLLBACK')[$this->row,$this->audit]=$this->snapshot;return 0;}
 function update($t,$data,$where,$formats,$whereFormats){$this->row=array_merge($this->row,$data);return 1;}
 function insert($t,$data,$formats){$this->audit[]=$data;return 1;}
}
$db=new DB();$logged=true;$session='cookie';$cap=true;$routes=[];
function is_user_logged_in(){return $GLOBALS['logged'];}
function wp_get_session_token(){return $GLOBALS['session'];}
function current_user_can($cap){return $cap==='manage_options'&&$GLOBALS['cap'];}
function get_current_user_id(){return 9;}
function wp_verify_nonce($n,$a){return $n===$a.'-nonce';}
function wp_create_nonce($a){return $a.'-nonce';}
function register_rest_route($ns,$path,$args){$GLOBALS['routes'][$path]=[$ns,$args];}
class WP_REST_Request {
 public $rawBody=null;
 function __construct(private $method='GET',private $query=[],private $url=[],private $data=null,private $nonce='wp_rest-nonce',private $json=true,private $override=null,$transport=null){
  $_SERVER['REQUEST_METHOD']=$transport??$method;
 }
 function get_header($n){return $n==='X-WP-Nonce'?$this->nonce:($n==='X-HTTP-Method-Override'?$this->override:null);}
 function get_method(){return $this->method;}
 function get_query_params(){return $this->query;}
 function get_url_params(){return $this->url;}
 function get_body(){return $this->rawBody??($this->data===null?'':json_encode($this->data));}
 function is_json_content_type(){return $this->json;}
 function get_json_params(){return $this->data;}
}
class WP_REST_Response {
 public $headers=[];
 function __construct(public $data,public $status){}
 function header($k,$v){$this->headers[$k]=$v;}
}
$c=new ATN_Community_Admin_Routes($db,strtotime('2026-12-05T00:00:00Z'));
function payload($rev=1){return ['nonce'=>'atn_community_admin_decision-nonce','number'=>'AT-000007','revision'=>$rev,'action'=>'suspend'];}
`;
function run(body:string){
 const r=spawnSync('php',['-r','require $argv[1]; '+fixture+body,file],{encoding:'utf8'});
 assert.ifError(r.error);assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);
}
test('administrator routes are opt-in and enforce REST nonce, cookie and existing capability before storage',()=>{
 const [before,paths,methods,status,calls]=run("$before=count($routes);$c->register();$methods=[];foreach($routes as $r)$methods[]=$r[1]['methods'];$cap=false;$a=$c->handle('members',new WP_REST_Request());$cap=true;$session='';$b=$c->handle('members',new WP_REST_Request());$session='cookie';$d=$c->handle('members',new WP_REST_Request('GET',[],[],null,'bad'));echo json_encode([$before,array_keys($routes),$methods,[$a->status,$b->status,$d->status],$db->calls]);");
 assert.equal(before,0);assert.equal(paths.length,4);assert.deepEqual(methods,['GET','GET','GET','POST']);assert.deepEqual(status,[403,403,403]);assert.deepEqual(calls,[]);
});
test('bounded member list and exact lookup expose only administrative projection and no-store headers',()=>{
 const [a,b,missing,calls]=run("$a=$c->handle('members',new WP_REST_Request('GET',['limit'=>'2']));$b=$c->handle('find',new WP_REST_Request('GET',[],['number'=>'AT-000007']));$missing=$c->handle('find',new WP_REST_Request('GET',[],['number'=>'AT-000008']));echo json_encode([$a,$b,$missing,$db->calls]);");
 assert.equal(a.status,200);assert.equal(a.data.items[0].number,'AT-000007');assert.equal(a.data.decision_nonce,'atn_community_admin_decision-nonce');assert.deepEqual(calls[0][1],['0',3]);assert.equal(b.data.member.status,'active');assert.equal(b.data.decision_nonce,'atn_community_admin_decision-nonce');assert.equal(missing.status,404);assert.equal('decision_nonce' in missing.data,false);
 for(const r of [a,b,missing])assert.equal(r.headers['Cache-Control'],'private, no-store, max-age=0');
 assert.doesNotMatch(JSON.stringify([a,b]),/secret|private@example|verification_token/);
});
test('admin decision requires separate nonce and revision, records history, and maps stale writes',()=>{
 const [bad,a,b,h,logs]=run("$p=payload();$p['nonce']='wp_rest-nonce';$bad=$c->handle('decision',new WP_REST_Request('POST',[],[],$p));$a=$c->handle('decision',new WP_REST_Request('POST',[],[],payload()));$b=$c->handle('decision',new WP_REST_Request('POST',[],[],payload()));$h=$c->handle('history',new WP_REST_Request('GET',[],['number'=>'AT-000007']));echo json_encode([$bad,$a,$b,$h,$db->audit]);");
 assert.equal(bad.status,403);assert.equal(a.status,200);assert.equal(a.data.revision,2);assert.equal(b.status,409);assert.equal(h.data.items[0].actor_user_id,9);assert.equal(logs.length,1);
});
test('malformed or ambiguous input fails before storage and internal errors remain private',()=>{
 const [out,before,error]=run("$out=[];foreach([['GET',['limit'=>'21']],['GET',['limit'=>['2']]],['GET',['user_id'=>'3']],['POST',[]]] as [$method,$query])$out[]=$c->handle('members',new WP_REST_Request($method,$query))->status;$p=payload();$p['revision']='1';$out[]=$c->handle('decision',new WP_REST_Request('POST',[],[],$p))->status;$p=payload();$p['actor_user_id']=1;$out[]=$c->handle('decision',new WP_REST_Request('POST',[],[],$p))->status;$before=$db->calls;$db->last_error='private SQL';$error=$c->handle('members',new WP_REST_Request());echo json_encode([$out,$before,$error]);");
 assert.deepEqual(out,[400,400,400,405,400,400]);assert.deepEqual(before,[]);assert.equal(error.status,503);assert.deepEqual(error.data,{error:'community_unavailable'});
});

test('admin routes reject method override and mismatched transport before any database access',()=>{
 const [status,calls,audit]=run("$out=[];$out[]=$c->handle('decision',new WP_REST_Request('POST',[],[],payload(),'wp_rest-nonce',true,null,'GET'))->status;$out[]=$c->handle('decision',new WP_REST_Request('POST',[],[],payload(),'wp_rest-nonce',true,'POST'))->status;$out[]=$c->handle('members',new WP_REST_Request('GET',['_method'=>'POST']))->status;echo json_encode([$out,$db->calls,$db->audit]);");
 assert.deepEqual(status,[405,400,400]);assert.deepEqual(calls,[]);assert.deepEqual(audit,[]);
});
test('admin plain-permalink routing accepts only the exact route including the member identity',()=>{
 const [status,valid,calls]=run("$out=[];$out[]=$c->handle('members',new WP_REST_Request('GET',['rest_route'=>'/wrong']))->status;$out[]=$c->handle('find',new WP_REST_Request('GET',['rest_route'=>'/atn-community/v1/admin/members/AT-000008'],['number'=>'AT-000007']))->status;$out[]=$c->handle('decision',new WP_REST_Request('POST',['rest_route'=>['/atn-community/v1/admin/decision']],[],payload()))->status;$before=$db->calls;$valid=[];$valid[]=$c->handle('members',new WP_REST_Request('GET',['rest_route'=>'/atn-community/v1/admin/members','limit'=>'2']))->status;$valid[]=$c->handle('find',new WP_REST_Request('GET',['rest_route'=>'/atn-community/v1/admin/members/AT-000007'],['number'=>'AT-000007']))->status;$valid[]=$c->handle('history',new WP_REST_Request('GET',['rest_route'=>'/atn-community/v1/admin/members/AT-000007/history'],['number'=>'AT-000007']))->status;$valid[]=$c->handle('decision',new WP_REST_Request('POST',['rest_route'=>'/atn-community/v1/admin/decision'],[],payload()))->status;echo json_encode([$out,$valid,$before]);");
 assert.deepEqual(status,[400,400,400]);assert.deepEqual(valid,[200,200,200,200]);assert.deepEqual(calls,[]);
});

test('admin decisions reject duplicate and escaped JSON fields without opening a transaction or writing history',()=>{
 const [statuses,calls,audit,row]=run(String.raw`
 $cases=[];$p=payload();$base=json_encode($p);
 foreach($p as $key=>$value){
   $alias='\\u'.sprintf('%04x',ord($key[0])).substr($key,1);
   $cases[]=substr($base,0,-1).','.json_encode($key).':'.json_encode($value).'}';
   $cases[]=substr($base,0,-1).',"'.$alias.'":'.json_encode($value).'}';
   $cases[]=str_replace(json_encode($key),'"'.$alias.'"',$base);
 }
 $p['action']='level';$p['level']='participant';$base=json_encode($p);
 $cases[]=substr($base,0,-1).',"level":"honorary"}';
 $cases[]=substr($base,0,-1).',"\\u006cevel":"honorary"}';
 $out=[];foreach($cases as $raw){$req=new WP_REST_Request('POST',[],[],json_decode($raw,true));$req->rawBody=$raw;$out[]=$c->handle('decision',$req)->status;}
 echo json_encode([$out,$db->calls,$db->audit,$db->row]);
 `);
 assert.deepEqual(statuses,Array(14).fill(400));assert.deepEqual(calls,[]);assert.deepEqual(audit,[]);assert.equal(row.revision,'1');assert.equal(row.level,'reader');
});
test('admin decision accepts reordered literal keys and optional level for a valid promotion',()=>{
 const [status,body,audit]=run(String.raw`
 $raw=' { "level":"participant", "action":"level", "revision":1, "number":"AT-000007", "nonce":"atn_community_admin_decision-nonce" } ';
 $req=new WP_REST_Request('POST',[],[],json_decode($raw,true));$req->rawBody=$raw;$out=$c->handle('decision',$req);echo json_encode([$out->status,$out->data,$db->audit]);
 `);
 assert.equal(status,200);assert.equal(body.level,'participant');assert.equal(body.revision,2);assert.equal(audit.length,1);
});

test('admin decision on a corrupt stored validity period fails privately without mutation',()=>{
 const [r,row,audit,calls]=run("$db->row['joined_on']='2026-12-06';$r=$c->handle('decision',new WP_REST_Request('POST',[],[],payload()));echo json_encode([$r,$db->row,$db->audit,$db->calls]);");
 assert.equal(r.status,503);assert.deepEqual(r.data,{error:'community_unavailable'});
 assert.equal(row.revision,'1');assert.equal(row.suspended,'0');assert.deepEqual(audit,[]);
 assert.ok(calls.includes('ROLLBACK'));assert.ok(!calls.includes('COMMIT'));
});

test('exact administrator lookup alone returns a decision nonce and uses one indexed member query',()=>{
 const [r,calls]=run("$r=$c->handle('find',new WP_REST_Request('GET',[],['number'=>'AT-000007']));echo json_encode([$r,$db->calls]);");
 assert.equal(r.status,200);assert.equal(r.data.decision_nonce,'atn_community_admin_decision-nonce');assert.equal(calls.length,1);assert.match(calls[0][0],/WHERE id = %d LIMIT 1/);assert.deepEqual(calls[0][1],['7']);
});

test('administrator route preserves adjacent large permanent identities and grants a nonce only for an exact match',()=>{
 const [found,missing,calls]=run("$db->row['id']='9007199254740993';$found=$c->handle('find',new WP_REST_Request('GET',[],['number'=>'AT-9007199254740993']));$missing=$c->handle('find',new WP_REST_Request('GET',[],['number'=>'AT-9007199254740992']));echo json_encode([$found,$missing,$db->calls]);");
 assert.equal(found.status,200);assert.equal(found.data.member.number,'AT-9007199254740993');assert.equal(found.data.decision_nonce,'atn_community_admin_decision-nonce');
 assert.equal(missing.status,404);assert.equal('decision_nonce' in missing.data,false);
 assert.equal(calls.length,2);for(const [sql] of calls)assert.match(sql,/WHERE id = %d LIMIT 1/);
 assert.deepEqual(calls.map((call:any)=>call[1]),[['9007199254740993'],['9007199254740992']]);
});
