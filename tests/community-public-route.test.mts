import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const file=fileURLToPath(new URL('../community/public-route.php',import.meta.url));
const fixture=`
function wp_salt($scheme){return str_repeat('s',64);}
class PublicDB {
 public $prefix='wp_';public $last_error='';public $reads=0;public $writes=0;public $allow=true;
 function prepare($sql,...$args){return json_encode([$sql,$args]);}
 function query($p){$this->writes++;[$sql,$args]=json_decode($p,true);return strpos($sql,'INSERT')===0?1:($this->allow?1:0);}
 function get_row($p,$mode){$this->reads++;[$sql,$args]=json_decode($p,true);return $args[0]===str_repeat('a',64)?['level'=>'reader','revision'=>'1','joined_on'=>'2026-12-05','expires_on'=>'2027-12-05','suspended'=>0,'email'=>'private@example.com']:null;}
}
class WP_REST_Request {
 private $method;private $data;private $query;private $type;private $override;private $raw;
 function __construct($method='POST',$data=null,$query=[],$type=true,$override='',$raw=null){$this->method=$method;$this->data=$data??['token'=>str_repeat('a',64)];$this->query=$query;$this->type=$type;$this->override=$override;$this->raw=$raw;}
 function get_method(){return $this->method;}
 function get_query_params(){return $this->query;}
 function get_header($name){return $this->override;}
 function is_json_content_type(){return $this->type;}
 function get_body(){return $this->raw??json_encode($this->data);}
 function get_json_params(){return $this->raw===null?$this->data:json_decode($this->raw,true);}
}
class WP_REST_Response {
 public $data;public $status;public $headers=[];
 function __construct($data,$status){$this->data=$data;$this->status=$status;}
 function header($name,$value){$this->headers[$name]=$value;}
}
$routes=[];function register_rest_route($ns,$path,$args){global $routes;$routes[]=[$ns,$path,$args['methods'],$args['permission_callback']];}
$db=new PublicDB();$w=new ATN_Community_WordPress($db,strtotime('2026-12-05T08:00:00+03:00'));
$_SERVER=['REQUEST_METHOD'=>'POST','REMOTE_ADDR'=>'192.0.2.7','HTTP_CF_CONNECTING_IP'=>'203.0.113.9'];
$calls=0;
$route=new ATN_Community_Public_Route($w,function($server)use(&$calls){$calls++;return ATN_Community_Client_Address::behindProxy($server,['192.0.2.7'],'HTTP_CF_CONNECTING_IP');});
`;
function run(body:string){
 const r=spawnSync('php',['-r','require $argv[1]; '+fixture+body,file],{encoding:'utf8'});
 assert.ifError(r.error);assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);
}
function privacy(r:any){
 assert.equal(r.headers['Cache-Control'],'private, no-store, max-age=0');
 assert.equal(r.headers['X-Robots-Tag'],'noindex, nofollow, noarchive');
 assert.equal(r.headers['Referrer-Policy'],'no-referrer');
 assert.equal(r.headers['X-Content-Type-Options'],'nosniff');
}
test('public route registration is explicit and POST only',()=>{
 assert.deepEqual(run('$before=count($routes);$route->register();echo json_encode([$before,$routes,$db->reads,$db->writes,$calls]);'),[0,[['atn-community/v1','/verify','POST','__return_true']],0,0,0]);
});
test('public route rejects URL tokens, method overrides and invalid JSON before any quota or lookup',()=>{
 const [out,reads,writes,calls]=run("$out=[];foreach([new WP_REST_Request('GET'),new WP_REST_Request('POST',null,['token'=>'a']),new WP_REST_Request('POST',null,['_method'=>'POST']),new WP_REST_Request('POST',null,[],true,'POST'),new WP_REST_Request('POST',null,[],true,'0'),new WP_REST_Request('POST',null,[],true,'GET'),new WP_REST_Request('POST',null,[],false),new WP_REST_Request('POST',['token'=>str_repeat('a',300)]),new WP_REST_Request('POST',['token'=>[]]),new WP_REST_Request('POST',['token'=>'bad'])] as $r){$out[]=$route->handle($r);}$_SERVER['REQUEST_METHOD']='GET';$out[]=$route->handle(new WP_REST_Request());echo json_encode([$out,$db->reads,$db->writes,$calls]);");
 assert.deepEqual(out.map((r:any)=>r.status),[405,400,400,400,400,400,400,400,400,404,405]);
 assert.equal(out[0].headers.Allow,'POST');out.forEach(privacy);assert.deepEqual([reads,writes,calls],[0,0,0]);
});
test('public route returns only the safe projection through a trusted resolver and supports plain permalinks',()=>{
 const [a,b,reads,writes,calls]=run("$a=$route->handle(new WP_REST_Request());$b=$route->handle(new WP_REST_Request('POST',null,['rest_route'=>'/atn-community/v1/verify']));echo json_encode([$a,$b,$db->reads,$db->writes,$calls]);");
 assert.equal(a.status,200);assert.deepEqual(a.data,{level:'reader',status:'active',expires_on:'2027-12-05'});assert.deepEqual(a,b);
 privacy(a);assert.deepEqual([reads,writes,calls],[2,4,2]);
});
test('untrusted proxy fails closed without quota or membership lookup',()=>{
 const [r,reads,writes,calls]=run("$_SERVER['REMOTE_ADDR']='192.0.2.99';$r=$route->handle(new WP_REST_Request());echo json_encode([$r,$db->reads,$db->writes,$calls]);");
 assert.equal(r.status,503);assert.deepEqual(r.data,{error:'verification_unavailable'});privacy(r);assert.deepEqual([reads,writes,calls],[0,0,1]);
});
test('quota rejection never reaches lookup and unknown card remains generic',()=>{
 const [a,b,reads,writes]=run("$db->allow=false;$a=$route->handle(new WP_REST_Request());$db->allow=true;$b=$route->handle(new WP_REST_Request('POST',['token'=>str_repeat('b',64)]));echo json_encode([$a,$b,$db->reads,$db->writes]);");
 assert.deepEqual([a.status,b.status],[429,404]);assert.deepEqual(b.data,{error:'membership_not_found'});[a,b].forEach(privacy);assert.deepEqual([reads,writes],[1,4]);
});

test('public verification rejects duplicate and escaped JSON token fields before quota or lookup',()=>{
 const a='a'.repeat(64), b='b'.repeat(64);
 const cases=[
  '{"token":"'+a+'","token":"'+a+'"}',
  '{"token":"'+b+'","token":"'+a+'"}',
  '{"token":"'+b+'","to\\u006ben":"'+a+'"}',
  '{"to\\u006ben":"'+a+'"}',
  '{"token":"\\u0061'+a.slice(1)+'"}',
 ];
 const phpString=(value:string)=>"'"+value.replace(/\\/g,'\\\\').replace(/'/g,"\\'")+"'";
 const [out,reads,writes,calls]=run("$out=[];foreach(["+cases.map(phpString).join(',')+"] as $raw){$out[]=$route->handle(new WP_REST_Request('POST',null,[],true,'',$raw));}echo json_encode([$out,$db->reads,$db->writes,$calls]);");
 assert.deepEqual(out.map((r:any)=>r.status),Array(cases.length).fill(400));
 out.forEach(privacy);assert.deepEqual([reads,writes,calls],[0,0,0]);
 const [good,r,w,c]=run("$raw=\" \\r\\n{\\t\\\"token\\\" : \\\"\".str_repeat('a',64).\"\\\"}\\n\";$out=$route->handle(new WP_REST_Request('POST',null,[],true,'',$raw));echo json_encode([$out,$db->reads,$db->writes,$calls]);");
 assert.equal(good.status,200);privacy(good);assert.deepEqual([r,w,c],[1,2,1]);
});
