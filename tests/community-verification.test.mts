import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const file=fileURLToPath(new URL('../community/verification.php',import.meta.url));
const fixture=`
class VerifyDB {
 public $prefix='wp_';public $last_error='';public $reads=0;public $row=null;
 function prepare($sql,...$args){return json_encode([$sql,$args]);}
 function get_row($prepared,$mode){$this->reads++;[$sql,$args]=json_decode($prepared,true);
  if($args[0]!==str_repeat('a',64))return null;return $this->row;}
}
$db=new VerifyDB();$db->row=['level'=>'contributor','expires_on'=>'2027-12-04','suspended'=>0,'email'=>'private@example.com','user_id'=>9,'verification_token'=>str_repeat('a',64)];
$store=new ATN_Community_Store($db);$quotaCalls=0;$allow=true;$now=strtotime('2027-12-03T21:00:00Z');
$v=new ATN_Community_Verification($store,function()use(&$quotaCalls,&$allow){$quotaCalls++;if($allow===null)throw new RuntimeException('secret failure');return $allow;},function()use(&$now){return $now;});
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
test('public verification rejects non-GET and malformed tokens without database work',()=>{
 const [method,bad,oversized,reads,quota]=run("$a=$v->verify('POST',str_repeat('a',64));$b=$v->verify('GET','bad');$c=$v->verify('GET',str_repeat('a',65536));echo json_encode([$a,$b,$c,$db->reads,$quotaCalls]);");
 assert.equal(method.status,405);assert.equal(method.headers.Allow,'GET');
 assert.equal(bad.status,404);assert.deepEqual(oversized,bad);
 assert.equal(reads,0);assert.equal(quota,0);[method,bad,oversized].forEach(privacy);
});
test('public verification rate limit applies before lookup and fails closed on quota failure',()=>{
 const [a,b,reads,quota]=run("$allow=false;$a=$v->verify('GET',str_repeat('a',64));$allow=null;$b=$v->verify('GET',str_repeat('b',64));echo json_encode([$a,$b,$db->reads,$quotaCalls]);");
 assert.equal(a.status,429);assert.equal(b.status,503);assert.deepEqual(b.body,{error:'verification_unavailable'});
 assert.equal(reads,0);assert.equal(quota,2);[a,b].forEach(privacy);
});
test('public verification reports Riyadh-day expiry and suspension without private data',()=>{
 const [a,b,c,missing,reads,quota]=run("$now--; $a=$v->verify('GET',str_repeat('a',64));$now++;$b=$v->verify('GET',str_repeat('a',64));$db->row['suspended']=1;$c=$v->verify('GET',str_repeat('a',64));$missing=$v->verify('GET',str_repeat('b',64));echo json_encode([$a,$b,$c,$missing,$db->reads,$quotaCalls]);");
 assert.deepEqual(a.body,{level:'contributor',status:'expiring',expires_on:'2027-12-04'});
 assert.deepEqual(b.body,{...a.body,status:'expired'});assert.deepEqual(c.body,{...a.body,status:'suspended'});
 assert.equal(missing.status,404);assert.deepEqual(missing.body,{error:'membership_not_found'});
 assert.equal(reads,4);assert.equal(quota,4);[a,b,c,missing].forEach(privacy);
});
test('public verification suppresses storage and clock failure details',()=>{
 const [db,clock,reads]=run("$db->last_error='private sql';$a=$v->verify('GET',str_repeat('a',64));$now=0;$b=$v->verify('GET',str_repeat('a',64));echo json_encode([$a,$b,$db->reads]);");
 assert.deepEqual(db,clock);assert.equal(db.status,503);assert.deepEqual(db.body,{error:'verification_unavailable'});assert.equal(reads,1);privacy(db);
});
