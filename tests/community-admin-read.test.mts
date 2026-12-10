import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const file=fileURLToPath(new URL('../community/admin-read.php',import.meta.url));
const fixture=`
class ReadDB {
 public $prefix='wp_';public $last_error='';public $calls=[];public $members=[];public $audit=[];
 function prepare($sql,...$args){$this->calls[]=[$sql,$args];return json_encode([$sql,$args]);}
 function get_results($sql,$mode){
  [$q,$args]=json_decode($sql,true);
  if(strpos($q,'community_audit')!==false)return array_slice(array_values(array_filter($this->audit,fn($r)=>$r['member_id']===$args[0]&&$r['revision']>$args[1])),0,$args[2]);
  if(strpos($q,'WHERE id =')!==false)return array_values(array_filter($this->members,fn($r)=>$r['id']===$args[0]));
  return array_slice(array_values(array_filter($this->members,fn($r)=>$r['id']>$args[0])),0,$args[1]);
 }
}
$db=new ReadDB();
foreach(['7','9','12'] as $id)$db->members[]=['id'=>$id,'country'=>'SA','level'=>'reader','joined_on'=>'2026-12-05','expires_on'=>'2027-12-05','suspended'=>$id==='9'?'1':'0','revision'=>'4','verification_token'=>'secret','email'=>'private@example.com','user_id'=>3];
foreach([2,4,7] as $rev)$db->audit[]=['member_id'=>'7','actor_user_id'=>'10','old_level'=>'reader','new_level'=>'participant','old_suspended'=>'0','new_suspended'=>'0','revision'=>$rev,'changed_at'=>'2026-12-05 01:00:00','verification_token'=>'secret'];
$actor=10;$logged=true;$session='cookie';$cap=true;
function is_user_logged_in(){return $GLOBALS['logged'];}
function wp_get_session_token(){return $GLOBALS['session'];}
function current_user_can($cap){return $cap==='manage_options'&&$GLOBALS['cap'];}
function get_current_user_id(){return 10;}
$now=strtotime('2027-12-04T21:00:00Z');
$r=new ATN_Community_Admin_Read($db,function()use(&$actor){return $actor;},function()use(&$now){return $now;});
function failure($fn){try{$fn();return 'unexpected';}catch(Throwable $e){return $e->getMessage();}}
`;
function run(body:string){
 const r=spawnSync('php',['-r','require $argv[1]; '+fixture+body,file],{encoding:'utf8'});
 assert.ifError(r.error);assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);
}
test('admin reads require administrator authorization before storage',()=>{
 const x=run("$actor=null;$a=failure(fn()=>$r->find('AT-000007'));$b=failure(fn()=>$r->members());$c=failure(fn()=>$r->history('AT-000007'));$w=ATN_Community_Admin_Read::wordpress($db,$now);$cap=false;$d=failure(fn()=>$w->members());$cap=true;$session='';$e=failure(fn()=>$w->members());echo json_encode([$a,$b,$c,$d,$e,$db->calls]);");
 assert.deepEqual(x,['administrator_required','administrator_required','administrator_required','administrator_required','administrator_required',[]]);
});
test('exact membership lookup reports on-demand status without account secrets',()=>{
 const [a,b,c,calls]=run("$a=$r->find('AT-000007');$b=$r->find('AT-000009');$c=$r->find('AT-000008');echo json_encode([$a,$b,$c,$db->calls]);");
 assert.deepEqual(a,{number:'AT-000007',country:'SA',level:'reader',joined_on:'2026-12-05',expires_on:'2027-12-05',suspended:false,revision:4,status:'expired'});
 assert.equal(b.status,'suspended');assert.equal(c,null);
 assert.match(calls[0][0],/WHERE id = %s LIMIT 1/);assert.ok(!/verification_token|email|user_id/.test(calls[0][0]));
});
test('member list uses bounded keyset pagination without counting or offset scanning',()=>{
 const [a,b,calls]=run("$a=$r->members(null,2);$b=$r->members($a['next'],2);echo json_encode([$a,$b,$db->calls]);");
 assert.deepEqual(a.items.map((x:any)=>x.number),['AT-000007','AT-000009']);assert.equal(a.next,'AT-000009');
 assert.deepEqual(b.items.map((x:any)=>x.number),['AT-000012']);assert.equal(b.next,null);
 assert.match(calls[0][0],/WHERE id > %s ORDER BY id ASC LIMIT %d/);assert.deepEqual(calls.map((x:any)=>x[1]),[['0',3],['9',3]]);
 const unboundedClause=/\b(?:COUNT\s*\(|OFFSET\b)/i;
 // The selected country column is not a COUNT aggregate.
 assert.equal(unboundedClause.test('SELECT country FROM members'),false);
 assert.equal(unboundedClause.test('SELECT COUNT (*) FROM members'),true);
 assert.equal(unboundedClause.test('SELECT id FROM members LIMIT 20 OFFSET 20'),true);
 for(const [query] of calls) assert.ok(!unboundedClause.test(query));
});
test('audit history uses existing member revision index and private bounded projection',()=>{
 const [a,b,calls]=run("$a=$r->history('AT-000007',0,2);$b=$r->history('AT-000007',$a['next'],2);echo json_encode([$a,$b,$db->calls]);");
 assert.deepEqual(a.items.map((x:any)=>x.revision),[2,4]);assert.equal(a.next,4);assert.equal(b.items[0].revision,7);assert.equal(b.next,null);
 assert.equal(a.items[0].changed_at_utc,'2026-12-05 01:00:00');assert.equal(a.items[0].actor_user_id,10);
 assert.ok(!JSON.stringify(a).includes('secret'));assert.match(calls[0][0],/WHERE member_id = %s AND revision > %d ORDER BY revision ASC LIMIT %d/);
});
test('invalid cursors, excessive limits and storage errors fail closed',()=>{
 const [errors,calls]=run("$out=[];foreach([fn()=>$r->find('AT-0000007'),fn()=>$r->members(null,21),fn()=>$r->members('AT-000000',1),fn()=>$r->history('AT-000007',-1)] as $f)$out[]=failure($f);$before=$db->calls;$db->last_error='private SQL';$out[]=failure(fn()=>$r->members());echo json_encode([$out,$before]);");
 assert.deepEqual(errors,['invalid_membership_identity','invalid_page_size','invalid_membership_identity','invalid_revision','membership_storage_error']);assert.deepEqual(calls,[]);
});

test('admin read projections reject corrupt or unsafe revisions rather than coercing them',()=>{
 const [out,good,cursor,before]=run("$out=[];foreach([0,'0',-1,'01','+1',' 1','1e2','1.0',1.0,true,null,'9007199254740992',9007199254740992,'18446744073709551615',[]] as $bad){$db->members[0]['revision']=$bad;$out[]=failure(fn()=>$r->find('AT-000007'));$out[]=failure(fn()=>$r->members(null,2));} $db->members[0]['revision']='9007199254740991';$db->audit[2]['revision']='9007199254740991';$good=[$r->find('AT-000007')['revision'],$r->history('AT-000007',4)['items'][0]['revision']];$db->calls=[];$cursor=failure(fn()=>$r->history('AT-000007',9007199254740992));echo json_encode([$out,$good,$cursor,$db->calls]);");
 assert.deepEqual(out,Array(30).fill('membership_storage_error'));
 assert.deepEqual(good,[Number.MAX_SAFE_INTEGER,Number.MAX_SAFE_INTEGER]);
 assert.equal(cursor,'invalid_revision');assert.deepEqual(before,[]);
});
test('admin history refuses unsafe stored revisions before issuing a pagination cursor',()=>{
 const out=run("$db->audit[0]['revision']='9007199254740992';echo json_encode(failure(fn()=>$r->history('AT-000007',0,1)));");
 assert.equal(out,'membership_storage_error');
});

test('admin projections reject corrupt suspension flags in membership and audit records',()=>{
 const [bad,valid]=run("$bad=[];$valid=[];foreach([null,'false','true','00','2',2,-1,0.0,1.0,[]] as $v){$db->members[0]['suspended']=$v;$db->audit[0]['old_suspended']=$v;$db->audit[0]['new_suspended']='0';$bad[]=failure(fn()=>$r->find('AT-000007'));$bad[]=failure(fn()=>$r->members(null,1));$bad[]=failure(fn()=>$r->history('AT-000007',0,1));$db->audit[0]['old_suspended']='0';$db->audit[0]['new_suspended']=$v;$bad[]=failure(fn()=>$r->history('AT-000007',0,1));}foreach([0,'0',false,1,'1',true] as $v){$db->members[0]['suspended']=$v;$db->audit[0]['old_suspended']=$v;$db->audit[0]['new_suspended']=$v;$m=$r->find('AT-000007');$h=$r->history('AT-000007',0,1)['items'][0];$valid[]=[$m['suspended'],$m['status'],$h['old_suspended'],$h['new_suspended']];}echo json_encode([$bad,$valid]);");
 assert.deepEqual(bad,Array(40).fill('membership_storage_error'));
 assert.deepEqual(valid,[...Array(3).fill([false,'expired',false,false]),...Array(3).fill([true,'suspended',true,true])]);
});
test('admin projections reject unknown levels and countries without widening membership privileges',()=>{
 const [bad,valid]=run("$bad=[];$valid=[];foreach([null,'Reader','admin','',true,1,[]] as $v){$db->members[0]['level']=$v;$db->audit[0]['old_level']=$v;$db->audit[0]['new_level']='reader';$bad[]=failure(fn()=>$r->find('AT-000007'));$bad[]=failure(fn()=>$r->history('AT-000007',0,1));$db->audit[0]['old_level']='reader';$db->audit[0]['new_level']=$v;$bad[]=failure(fn()=>$r->history('AT-000007',0,1));}foreach(ATN_Community_Membership::LEVELS as $level){$db->members[0]['level']=$level;$db->audit[0]['old_level']=$level;$db->audit[0]['new_level']=$level;$valid[]=$r->find('AT-000007')['level'];$valid[]=$r->history('AT-000007',0,1)['items'][0]['new_level'];}foreach([null,'ZZ','sa','SA ',true,1,[]] as $v){$db->members[0]['country']=$v;$bad[]=failure(fn()=>$r->find('AT-000007'));}foreach(['SA','EG','SD','SO','DJ','KM'] as $v){$db->members[0]['country']=$v;$valid[]=$r->find('AT-000007')['country'];}echo json_encode([$bad,$valid]);");
 assert.deepEqual(bad,Array(28).fill('membership_storage_error'));
 assert.deepEqual(valid,['reader','reader','participant','participant','contributor','contributor','distinguished','distinguished','honorary','honorary','SA','EG','SD','SO','DJ','KM']);
});
