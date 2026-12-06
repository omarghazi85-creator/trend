import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const file=fileURLToPath(new URL('../community/schema-readiness.php',import.meta.url));
const fixture=`
class CatalogDB {
 public $prefix='wp_'; public $last_error=''; public $calls=[]; public $fail=false;
 public $tables=[]; public $columns=[]; public $indexes=[];
 function prepare($sql,...$args){$this->calls[]=[$sql,$args];return $sql;}
 function get_results($sql,$mode){
  if($this->fail){$this->last_error='private-db-error';return [];}
  if(strpos($sql,'information_schema.TABLES')!==false)return $this->tables;
  if(strpos($sql,'information_schema.COLUMNS')!==false)return $this->columns;
  return $this->indexes;
 }
}
$db=new CatalogDB();
$contract=[
 'members'=>[['id','user_id','country','level','joined_on','expires_on','suspended','verification_token','revision'],['PRIMARY'=>['id'],'owner_user'=>['user_id'],'verification_token'=>['verification_token']]],
 'quota'=>[['action','bucket','window_start','hits'],['PRIMARY'=>['action','bucket']]],
 'audit'=>[['id','member_id','actor_user_id','old_level','new_level','old_suspended','new_suspended','revision','changed_at'],['PRIMARY'=>['id'],'member_revision'=>['member_id','revision']]]
];
foreach($contract as $key=>[$columns,$indexes]){
 $name='wp_atn_community_'.$key;
 $db->tables[]=['table_name'=>$name,'engine'=>'InnoDB','table_type'=>'BASE TABLE'];
 foreach($columns as $column)$db->columns[]=['table_name'=>$name,'column_name'=>$column,'is_nullable'=>'NO','extra'=>$column==='id'?'auto_increment':''];
 foreach($indexes as $index=>$parts)foreach($parts as $i=>$part)$db->indexes[]=['table_name'=>$name,'index_name'=>$index,'seq_in_index'=>(string)($i+1),'non_unique'=>'0','column_name'=>$part,'sub_part'=>null];
}
$check=new ATN_Community_Schema_Readiness($db);
function failure($fn){try{$fn();return 'unexpected';}catch(Throwable $e){return $e->getMessage();}}
`;
function run(body:string){
 const r=spawnSync('php',['-r','require $argv[1]; '+fixture+body,file],{encoding:'utf8'});
 assert.ifError(r.error);assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);
}
test('community schema readiness is explicit and inspects only three scoped catalog queries',()=>{
 const [before,result,calls]=run('$before=$db->calls;$result=$check->inspect();echo json_encode([$before,$result,$db->calls]);');
 assert.deepEqual(before,[]);assert.deepEqual(result,{ready:true,issues:{members:[],quota:[],audit:[]}});
 assert.equal(calls.length,3);
 for(const [sql,args] of calls){
  assert.match(sql,/FROM information_schema\./);assert.match(sql,/TABLE_SCHEMA = DATABASE\(\)/);
  assert.deepEqual(args,['wp_atn_community_members','wp_atn_community_quota','wp_atn_community_audit']);
  assert.doesNotMatch(sql,/\b(?:INSERT|UPDATE|DELETE|ALTER|CREATE|DROP)\b/i);
 }
});
test('community schema readiness blocks missing columns, nontransactional tables and unsafe indexes',()=>{
 const result=run("$db->tables[0]['engine']='MyISAM';$db->tables[2]['table_type']='VIEW';$db->columns=array_values(array_filter($db->columns,fn($r)=>$r['column_name']!=='verification_token'));foreach($db->indexes as &$r){if($r['index_name']==='owner_user')$r['non_unique']='1';if($r['index_name']==='verification_token')$r['sub_part']='8';if($r['table_name']==='wp_atn_community_quota')$r['seq_in_index']='1';}unset($r);echo json_encode($check->inspect());");
 assert.equal(result.ready,false);
 assert.deepEqual(result.issues.members,['non_transactional_engine','missing_or_ambiguous_column:verification_token','invalid_unique_index:owner_user','invalid_unique_index:verification_token']);
 assert.deepEqual(result.issues.quota,['invalid_unique_index:PRIMARY']);
 assert.deepEqual(result.issues.audit,['missing_base_table']);
});
test('community schema readiness fails closed on catalog errors and invalid table prefixes',()=>{
 const result=run("$db->fail=true;$a=failure(fn()=>$check->inspect());$db->prefix='bad-prefix';$b=failure(fn()=>new ATN_Community_Schema_Readiness($db));echo json_encode([$a,$b]);");
 assert.deepEqual(result,['community_schema_check_failed','invalid_table_name']);
});

test('schema readiness rejects nullable unique keys and missing database allocation',()=>{
 const result=run("$db->columns[0]['extra']='';foreach($db->columns as &$r){if($r['column_name']==='user_id'||$r['column_name']==='member_id')$r['is_nullable']='YES';if($r['column_name']==='hits')unset($r['is_nullable']);}unset($r);echo json_encode($check->inspect());");
 assert.equal(result.ready,false);
 assert.deepEqual(result.issues.members,['missing_auto_increment:id','nullable_or_unknown_column:user_id']);
 assert.deepEqual(result.issues.quota,['nullable_or_unknown_column:hits']);
 assert.deepEqual(result.issues.audit,['nullable_or_unknown_column:member_id']);
});
test('schema readiness rejects ambiguous metadata and checks audit auto allocation',()=>{
 const result=run("$db->columns[]=$db->columns[1];foreach($db->columns as &$r){if($r['table_name']==='wp_atn_community_audit'&&$r['column_name']==='id')$r['extra']='';}unset($r);echo json_encode($check->inspect());");
 assert.equal(result.ready,false);
 assert.deepEqual(result.issues.members,['missing_or_ambiguous_column:user_id']);
 assert.deepEqual(result.issues.audit,['missing_auto_increment:id']);
});
