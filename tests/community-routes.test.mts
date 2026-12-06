import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const file=fileURLToPath(new URL('../community/routes.php',import.meta.url));
const fixture=`
class RouteDB {
 public $prefix='wp_';
 function __call($name,$args){throw new RuntimeException('unexpected_database_call');}
}
$db=new RouteDB();$hook=false;$salt=str_repeat('s',64);$routes=[];$resolved=0;
function doing_action($name){return $name==='rest_api_init'&&$GLOBALS['hook'];}
function wp_salt($name){return $GLOBALS['salt'];}
function register_rest_route($ns,$path,$args){
 if(isset($GLOBALS['routes'][$path]))throw new RuntimeException('duplicate_route');
 $GLOBALS['routes'][$path]=[$ns,$args['methods'],$args['permission_callback']==='__return_true'];
}
function wp_mail(...$args){throw new RuntimeException('unexpected_mail');}
function fail($fn){try{$fn();return 'unexpected';}catch(Throwable $e){return $e->getMessage();}}
$c=new ATN_Community_Routes($db,1796515200);
`;
function run(body:string){
 const r=spawnSync('php',['-r','require $argv[1]; '+fixture+body,file],{encoding:'utf8'});
 assert.ifError(r.error);assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);
}
test('community route composition stays inert until approved REST initialization',()=>{
 const [before,denied,wrongHook,after]=run("$before=$routes;$denied=fail(fn()=>$c->register(false));$wrong=fail(fn()=>$c->register(true));echo json_encode([$before,$denied,$wrong,$routes]);");
 assert.deepEqual(before,[]);assert.equal(denied,'community_routes_not_authorized');assert.equal(wrongHook,'community_routes_not_authorized');assert.deepEqual(after,[]);
});
test('approved private composition registers only eight owner and administrator endpoints once',()=>{
 const [routes,duplicate]=run("$hook=true;$c->register(true);$duplicate=fail(fn()=>$c->register(true));echo json_encode([$routes,$duplicate]);");
 assert.equal(Object.keys(routes).length,8);assert.equal(duplicate,'community_routes_already_registered');
 assert.deepEqual(routes['/membership'],['atn-community/v1','GET',false]);
 assert.deepEqual(routes['/admin/decision'],['atn-community/v1','POST',false]);
 assert.ok(!('/verify' in routes));assert.ok(Object.values(routes).every((x:any)=>x[2]===false));
});
test('public card verification is registered only with explicit trusted address resolver',()=>{
 const [routes,resolved]=run("$hook=true;$c->register(true,function($server){$GLOBALS['resolved']++;return '192.0.2.1';});echo json_encode([$routes,$resolved]);");
 assert.equal(Object.keys(routes).length,9);assert.deepEqual(routes['/verify'],['atn-community/v1','POST',true]);assert.equal(resolved,0);
});
test('invalid adapter configuration cannot register any partial namespace',()=>{
 const [error,routes]=run("$hook=true;$salt='short';$error=fail(fn()=>$c->register(true));echo json_encode([$error,$routes]);");
 assert.equal(error,'community_secret_unavailable');assert.deepEqual(routes,[]);
});
