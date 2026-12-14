import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const file=fileURLToPath(new URL('../community/admin.php',import.meta.url));
const fixture=`
class AdminDB {
 public $prefix='wp_';public $last_error='';public $calls=[];public $audit=[];public $snapshot;
 public $row=['level'=>'reader','suspended'=>'0','revision'=>'1','joined_on'=>'2026-12-05','expires_on'=>'2027-12-05','verification_token'=>'private'];
 public $failAudit=false;public $race=false;
 function get_charset_collate(){return 'DEFAULT CHARACTER SET utf8mb4';}
 function query($sql){$this->calls[]=$sql;if($sql==='START TRANSACTION')$this->snapshot=[$this->row,$this->audit];if($sql==='ROLLBACK')[$this->row,$this->audit]=$this->snapshot;return 0;}
 function prepare($sql,...$args){$this->calls[]=[$sql,$args];return json_encode($args);}
 function get_row($sql,$mode){return in_array(json_decode($sql,true)[0],['7','9007199254740993'],true)?$this->row:null;}
 function update($table,$data,$where,$formats,$whereFormats){$this->calls[]=['update',$where,$whereFormats];if($this->race)return 0;$this->row=array_merge($this->row,$data);return 1;}
 function insert($table,$data,$formats){if($this->failAudit)return false;$this->audit[]=$data;$this->calls[]=['insert_formats',$formats];return 1;}
}
$db=new AdminDB();$actor=9;$csrf=true;$logged=true;$session='cookie';$cap=true;
function is_user_logged_in(){return $GLOBALS['logged'];}
function wp_get_session_token(){return $GLOBALS['session'];}
function current_user_can($cap){return $cap==='manage_options'&&$GLOBALS['cap'];}
function get_current_user_id(){return 9;}
function wp_verify_nonce($nonce,$action){return $nonce==='ok'&&$action==='atn_community_admin_decision';}
$a=new ATN_Community_Admin($db,function()use(&$actor){return $actor;},function($nonce)use(&$csrf){return $csrf&&$nonce==='ok';},fn()=>1796428800);
function failure($fn){try{$fn();return 'unexpected';}catch(Throwable $e){return $e->getMessage();}}
`;
function run(body:string){
 const r=spawnSync('php',['-r','require $argv[1]; '+fixture+body,file],{encoding:'utf8'});
 assert.ifError(r.error);assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);
}
test('admin authorization, nonce and POST are required before any storage access',()=>{
 const x=run("$actor=null;$x=failure(fn()=>$a->decide('POST','ok','AT-000007',1,'suspend'));$actor=9;$y=failure(fn()=>$a->decide('GET','ok','AT-000007',1,'suspend'));$z=failure(fn()=>$a->decide('POST','wrong','AT-000007',1,'suspend'));echo json_encode([$x,$y,$z,$db->calls]);");
 assert.deepEqual(x,['administrator_required','method_not_allowed','invalid_csrf',[]]);
});
test('admin level, suspend and reactivate decisions preserve identity and log each change atomically',()=>{
 const [a,b,c,row,audit,calls]=run("$x=$a->decide('POST','ok','AT-000007',1,'level','contributor');$y=$a->decide('POST','ok','AT-000007',2,'suspend');$z=$a->decide('POST','ok','AT-000007',3,'reactivate');echo json_encode([$x,$y,$z,$db->row,$db->audit,$db->calls]);");
 assert.deepEqual(a,{number:'AT-000007',level:'contributor',suspended:false,revision:2,changed:true});
 assert.equal(b.suspended,true);assert.equal(c.suspended,false);assert.equal(c.revision,4);
 assert.equal(row.expires_on,'2027-12-05');assert.equal(row.verification_token,'private');
 assert.deepEqual(audit.map((x:any)=>[x.actor_user_id,x.revision,x.old_suspended,x.new_suspended]),[[9,2,0,0],[9,3,0,1],[9,4,1,0]]);
 assert.equal(calls.filter((x:any)=>x==='COMMIT').length,3);assert.match(calls[1][0],/FOR UPDATE/);
 assert.ok(!JSON.stringify(audit).includes('private'));
});
test('stale decisions, unknown members, malformed numbers and unsupported levels do not mutate data',()=>{
 const x=run("$out=[];foreach([fn()=>$a->decide('POST','ok','AT-000007',2,'suspend'),fn()=>$a->decide('POST','ok','AT-000008',1,'suspend'),fn()=>$a->decide('POST','ok','AT-0000007',1,'suspend'),fn()=>$a->decide('POST','ok','AT-000007',1,'level','administrator')] as $f)$out[]=failure($f);echo json_encode([$out,$db->row,$db->audit]);");
 assert.deepEqual(x[0],['stale_revision','membership_not_found','invalid_membership_identity','invalid_admin_decision']);assert.equal(x[1].revision,'1');assert.deepEqual(x[2],[]);
});
test('audit failure rolls back membership changes and concurrent write failure cannot log success',()=>{
 const [audit,race,row,logs,calls]=run("$db->failAudit=true;$x=failure(fn()=>$a->decide('POST','ok','AT-000007',1,'suspend'));$db->failAudit=false;$db->race=true;$y=failure(fn()=>$a->decide('POST','ok','AT-000007',1,'level','honorary'));echo json_encode([$x,$y,$db->row,$db->audit,$db->calls]);");
 assert.equal(audit,'membership_audit_error');assert.equal(race,'stale_revision');assert.equal(row.revision,'1');assert.deepEqual(logs,[]);
 assert.equal(calls.filter((x:any)=>x==='ROLLBACK').length,2);assert.ok(!calls.includes('COMMIT'));
});
test('no-op decision leaves revision and history unchanged and schema is explicit only',()=>{
 const [sql,before,r,audit]=run("$sql=$a->schemaSql();$before=$db->calls;$r=$a->decide('POST','ok','AT-000007',1,'reactivate');echo json_encode([$sql,$before,$r,$db->audit]);");
 assert.match(sql,/UNIQUE KEY member_revision/);assert.match(sql,/ENGINE=InnoDB/);assert.deepEqual(before,[]);
 assert.equal(r.changed,false);assert.equal(r.revision,1);assert.deepEqual(audit,[]);
});
test('WordPress admin adapter requires cookie session and manage_options independently of membership',()=>{
 const x=run("$w=ATN_Community_Admin::wordpress($db,1796428800);$cap=false;$a=failure(fn()=>$w->decide('POST','ok','AT-000007',1,'suspend'));$cap=true;$session='';$b=failure(fn()=>$w->decide('POST','ok','AT-000007',1,'suspend'));$session='cookie';$c=failure(fn()=>$w->decide('POST','bad','AT-000007',1,'suspend'));echo json_encode([$a,$b,$c,$db->calls]);");
 assert.deepEqual(x,['administrator_required','administrator_required','invalid_csrf',[]]);
});

test('admin revision ceiling preserves browser-safe revisions and refuses overflowing writes',()=>{
 const [first,overflow,noop,invalid,logs,calls]=run("$db->row['revision']='9007199254740990';$first=$a->decide('POST','ok','AT-000007',9007199254740990,'suspend');$overflow=failure(fn()=>$a->decide('POST','ok','AT-000007',9007199254740991,'reactivate'));$noop=$a->decide('POST','ok','AT-000007',9007199254740991,'suspend');$invalid=failure(fn()=>$a->decide('POST','ok','AT-000007',9007199254740992,'suspend'));echo json_encode([$first,$overflow,$noop,$invalid,$db->audit,$db->calls]);");
 assert.equal(first.revision,9007199254740991);assert.equal(overflow,'membership_revision_out_of_range');
 assert.equal(noop.changed,false);assert.equal(noop.revision,9007199254740991);assert.equal(invalid,'invalid_membership_identity');
 assert.equal(logs.length,1);assert.equal(logs[0].revision,9007199254740991);
 assert.equal(calls.filter((x:any)=>Array.isArray(x)&&x[0]==='update').length,1);
 assert.equal(calls.filter((x:any)=>x==='ROLLBACK').length,1);
});
test('corrupt persisted revisions are not coerced into authorized decisions',()=>{
 const [errors,logs,calls]=run("$out=[];foreach(['1bad','01',true,1.0,null,'9007199254740992'] as $v){$db->row['revision']=$v;$out[]=failure(fn()=>$a->decide('POST','ok','AT-000007',1,'suspend'));}echo json_encode([$out,$db->audit,$db->calls]);");
 assert.deepEqual(errors,Array(6).fill('membership_storage_error'));assert.deepEqual(logs,[]);
 assert.equal(calls.filter((x:any)=>x==='ROLLBACK').length,6);
 assert.ok(!calls.some((x:any)=>Array.isArray(x)&&x[0]==='update'));assert.ok(!calls.includes('COMMIT'));
});

test('admin refuses invalid validity dates and suspension flags under row lock before writing history',()=>{
 const [errors,logs,calls]=run(String.raw`
 $original=$db->row;$errors=[];
 $cases=['joined_on'=>[null,'2026-12-06','2027-12-05','2027-02-29','2026-2-05'],
 'expires_on'=>[null,'2026-12-05','2026-12-04','2027-02-29'],
 'suspended'=>[null,0.0,1.0,'01','1.0','',2,[]]];
 foreach($cases as $field=>$values){foreach($values as $value){foreach(['suspend','reactivate','level'] as $action){
 $db->row=$original;$db->row[$field]=$value;
 $errors[]=failure(fn()=>$a->decide('POST','ok','AT-000007',1,$action,$action==='level'?'contributor':null));
 }}}
 echo json_encode([$errors,$db->audit,$db->calls]);`);
 assert.deepEqual(errors,Array(51).fill('membership_storage_error'));assert.deepEqual(logs,[]);
 assert.equal(calls.filter((x:any)=>x==='ROLLBACK').length,51);
 assert.ok(!calls.some((x:any)=>Array.isArray(x)&&x[0]==='update'));assert.ok(!calls.includes('COMMIT'));
});
test('valid expired or suspended records remain manageable and use the Riyadh joining day',()=>{
 const [expired,suspended,sameDay]=run(String.raw`
 $db->row['joined_on']='2024-12-05';$db->row['expires_on']='2025-12-05';
 $expired=$a->decide('POST','ok','AT-000007',1,'level','participant');
 $db->row['suspended']=true;$suspended=$a->decide('POST','ok','AT-000007',2,'reactivate');
 $db->row['joined_on']='2026-12-05';$db->row['expires_on']='2027-12-05';
 $b=new ATN_Community_Admin($db,fn()=>9,fn($nonce)=>true,fn()=>strtotime('2026-12-04T21:00:00Z'));
 $sameDay=$b->decide('POST','ok','AT-000007',3,'suspend');
 echo json_encode([$expired,$suspended,$sameDay]);`);
 assert.equal(expired.level,'participant');assert.equal(suspended.suspended,false);assert.equal(sameDay.suspended,true);
});

test('admin binds the full permanent BIGINT ID as an integer for lock, update and audit',()=>{
 const [result,calls,audit]=run("$result=$a->decide('POST','ok','AT-9007199254740993',1,'suspend');echo json_encode([$result,$db->calls,$db->audit]);");
 assert.equal(result.number,'AT-9007199254740993');
 const lock=calls.find((x:any)=>Array.isArray(x)&&String(x[0]).includes('FOR UPDATE'));
 assert.match(lock[0],/WHERE id = %d LIMIT 1/);assert.deepEqual(lock[1],['9007199254740993']);
 const update=calls.find((x:any)=>Array.isArray(x)&&x[0]==='update');
 assert.equal(update[1].id,'9007199254740993');assert.deepEqual(update[2],['%d','%d']);
 assert.equal(audit[0].member_id,'9007199254740993');assert.equal(calls.find((x:any)=>Array.isArray(x)&&x[0]==='insert_formats')[1][0],'%d');
});

test('administrator decisions cannot persist an audit actor outside the exact browser integer range',()=>{
 const [errors,before,result,audit]=run(String.raw`
 $errors=[];foreach([9007199254740992,PHP_INT_MAX] as $actor){
 $errors[]=failure(fn()=>$a->decide('POST','ok','AT-000007',1,'suspend'));}
 $before=$db->calls;$actor=9007199254740991;
 $result=$a->decide('POST','ok','AT-000007',1,'suspend');
 echo json_encode([$errors,$before,$result,$db->audit]);`);
 assert.deepEqual(errors,['administrator_required','administrator_required']);
 assert.deepEqual(before,[]);assert.equal(result.changed,true);
 assert.equal(audit[0].actor_user_id,Number.MAX_SAFE_INTEGER);
});

test('administration cannot legitimize an impossible initial state by recording another decision',()=>{
 const [errors,logs]=run(`$base=$db->row;$out=[];
 foreach([['level'=>'participant'],['suspended'=>'1'],['expires_on'=>'2028-12-05']] as $bad){
  $db->row=array_replace($base,$bad);
  $out[]=failure(fn()=>$a->decide('POST','ok','AT-000007',1,'level','honorary'));
 }
 echo json_encode([$out,$db->audit]);`);
 assert.deepEqual(errors,Array(3).fill('membership_storage_error'));assert.deepEqual(logs,[]);
});
