import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const file=fileURLToPath(new URL('../community/schema-readiness.php',import.meta.url));
const fixture=`
class CatalogDB {
 public $prefix='wp_'; public $last_error=''; public $calls=[]; public $fail=false;
 public $tables=[]; public $columns=[]; public $indexes=[]; public $foreignKeys=[]; public $checks=[]; public $triggers=[];
 function prepare($sql,...$args){$this->calls[]=[$sql,$args];return $sql;}
 function get_results($sql,$mode){
  if($this->fail){$this->last_error='private-db-error';return [];}
  if(strpos($sql,'information_schema.TABLES')!==false)return $this->tables;
  if(strpos($sql,'information_schema.COLUMNS')!==false)return $this->columns;
  if(strpos($sql,'information_schema.TABLE_CONSTRAINTS')!==false)return array_merge(
   array_map(fn($r)=>$r+['constraint_type'=>'FOREIGN KEY'],$this->foreignKeys),$this->checks);
  if(strpos($sql,'information_schema.TRIGGERS')!==false)return $this->triggers;
  return $this->indexes;
 }
}
$db=new CatalogDB();
$contract=[
 'members'=>[['id','user_id','country','level','joined_on','expires_on','suspended','verification_token','revision'],['PRIMARY'=>['id'],'owner_user'=>['user_id'],'verification_token'=>['verification_token']]],
 'quota'=>[['action','bucket','window_start','hits'],['PRIMARY'=>['action','bucket']]],
 'audit'=>[['id','member_id','actor_user_id','old_level','new_level','old_suspended','new_suspended','revision','changed_at'],['PRIMARY'=>['id'],'member_revision'=>['member_id','revision']]]
];
$types=[
 'members'=>['id'=>'bigint(20) unsigned','user_id'=>'bigint unsigned','country'=>'char(2)','level'=>'varchar(20)','joined_on'=>'date','expires_on'=>'date','suspended'=>'tinyint(3) unsigned','verification_token'=>'char(64)','revision'=>'bigint unsigned'],
 'quota'=>['action'=>'varchar(24)','bucket'=>'smallint(5) unsigned','window_start'=>'bigint unsigned','hits'=>'smallint unsigned'],
 'audit'=>['id'=>'bigint unsigned','member_id'=>'bigint unsigned','actor_user_id'=>'bigint unsigned','old_level'=>'varchar(20)','new_level'=>'varchar(20)','old_suspended'=>'tinyint unsigned','new_suspended'=>'tinyint unsigned','revision'=>'bigint unsigned','changed_at'=>'datetime(0)']
];
foreach($contract as $key=>[$columns,$indexes]){
 $name='wp_atn_community_'.$key;
 $db->tables[]=['table_name'=>$name,'engine'=>'InnoDB','table_type'=>'BASE TABLE'];
 foreach($columns as $column)$db->columns[]=['table_name'=>$name,'column_name'=>$column,'is_nullable'=>'NO','extra'=>$column==='id'?'auto_increment':'','column_type'=>$types[$key][$column],'collation_name'=>strpos($types[$key][$column],'char(')!==false?'ascii_bin':null];
 foreach($indexes as $index=>$parts)foreach($parts as $i=>$part)$db->indexes[]=['table_name'=>$name,'index_name'=>$index,'seq_in_index'=>(string)($i+1),'non_unique'=>'0','column_name'=>$part,'sub_part'=>null];
}
$check=new ATN_Community_Schema_Readiness($db);
function failure($fn){try{$fn();return 'unexpected';}catch(Throwable $e){return $e->getMessage();}}
`;
function run(body:string){
 const r=spawnSync('php',['-r','require $argv[1]; '+fixture+body,file],{encoding:'utf8'});
 assert.ifError(r.error);assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);
}
test('community schema readiness is explicit and inspects only five scoped catalog queries',()=>{
 const [before,result,calls]=run('$before=$db->calls;$result=$check->inspect();echo json_encode([$before,$result,$db->calls]);');
 assert.deepEqual(before,[]);assert.deepEqual(result,{ready:true,issues:{members:[],quota:[],audit:[]}});
 assert.equal(calls.length,5);
 for(const [sql,args] of calls){
  assert.match(sql,/FROM information_schema\./);assert.match(sql,/(?:TABLE|CONSTRAINT|EVENT_OBJECT)_SCHEMA = DATABASE\(\)/);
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

test('schema readiness blocks truncated tokens, incorrect collation and incompatible numeric or date types',()=>{
 const result=run("$db->columns[0]['column_type']='int unsigned';foreach($db->columns as &$r){if($r['column_name']==='verification_token'){$r['column_type']='char(32)';$r['collation_name']='ascii_general_ci';}if($r['column_name']==='expires_on')$r['column_type']='varchar(10)';if($r['column_name']==='bucket')$r['column_type']='tinyint unsigned';if($r['column_name']==='changed_at')unset($r['collation_name']);}unset($r);echo json_encode($check->inspect());");
 assert.equal(result.ready,false);
 assert.deepEqual(result.issues.members,['invalid_column_type_or_collation:id','invalid_column_type_or_collation:expires_on','invalid_column_type_or_collation:verification_token']);
 assert.deepEqual(result.issues.quota,['invalid_column_type_or_collation:bucket']);
 assert.deepEqual(result.issues.audit,['invalid_column_type_or_collation:changed_at']);
});
test('schema readiness rejects case-insensitive token and action fields independently of their length',()=>{
 const result=run("foreach($db->columns as &$r){if($r['column_name']==='verification_token'||$r['column_name']==='action')$r['collation_name']='ascii_general_ci';}unset($r);echo json_encode($check->inspect());");
 assert.equal(result.ready,false);
 assert.deepEqual(result.issues.members,['invalid_column_type_or_collation:verification_token']);
 assert.deepEqual(result.issues.quota,['invalid_column_type_or_collation:action']);
 assert.deepEqual(result.issues.audit,[]);
});

test('schema readiness rejects generated or automatically updated writable columns',()=>{
 const result=run("$db->columns[1]['extra']='VIRTUAL GENERATED';foreach($db->columns as &$r){if($r['column_name']==='hits')$r['extra']='STORED GENERATED';if($r['column_name']==='changed_at')$r['extra']='on update CURRENT_TIMESTAMP';}unset($r);echo json_encode($check->inspect());");
 assert.equal(result.ready,false);
 assert.deepEqual(result.issues.members,['unexpected_column_extra:user_id']);
 assert.deepEqual(result.issues.quota,['unexpected_column_extra:hits']);
 assert.deepEqual(result.issues.audit,['unexpected_column_extra:changed_at']);
});
test('schema readiness rejects extra unique constraints but allows nonunique lookup indexes',()=>{
 const result=run("foreach(['members'=>'country','quota'=>'bucket','audit'=>'member_id'] as $table=>$col){$db->indexes[]=['table_name'=>'wp_atn_community_'.$table,'index_name'=>'extra_unique','seq_in_index'=>'1','non_unique'=>'0','column_name'=>$col,'sub_part'=>null];$db->indexes[]=['table_name'=>'wp_atn_community_'.$table,'index_name'=>'lookup','seq_in_index'=>'1','non_unique'=>'1','column_name'=>$col,'sub_part'=>null];}echo json_encode($check->inspect());");
 assert.equal(result.ready,false);
 for(const key of ['members','quota','audit']) assert.deepEqual(result.issues[key],['unexpected_unique_index:extra_unique']);
});
test('ordinary additional nonunique indexes do not block readiness',()=>{
 const result=run("$db->indexes[]=['table_name'=>'wp_atn_community_members','index_name'=>'country_lookup','seq_in_index'=>'1','non_unique'=>'1','column_name'=>'country','sub_part'=>null];echo json_encode($check->inspect());");
 assert.deepEqual(result,{ready:true,issues:{members:[],quota:[],audit:[]}});
});

test('schema readiness rejects extra mandatory columns omitted by existing inserts',()=>{
 const result=run("$db->columns[]=['table_name'=>'wp_atn_community_members','column_name'=>'legacy_required','is_nullable'=>'NO','extra'=>'','column_default'=>null];$db->columns[]=['table_name'=>'wp_atn_community_quota','column_name'=>'legacy_required','is_nullable'=>'NO','extra'=>'','column_default'=>null];$db->columns[]=['table_name'=>'wp_atn_community_audit','column_name'=>'legacy_required','is_nullable'=>'NO','extra'=>'','column_default'=>null];echo json_encode($check->inspect());");
 assert.equal(result.ready,false);
 for(const key of ['members','quota','audit']) assert.deepEqual(result.issues[key],['incompatible_extra_column:legacy_required']);
});
test('schema readiness accepts extra nullable, defaulted and generated columns',()=>{
 const result=run("foreach(['members','quota','audit'] as $table){foreach([['optional','YES','',null],['defaulted','NO','','0'],['computed','NO','STORED GENERATED',null],['virtual','NO','VIRTUAL GENERATED',null]] as [$col,$nullable,$extra,$default]){$db->columns[]=['table_name'=>'wp_atn_community_'.$table,'column_name'=>$col,'is_nullable'=>$nullable,'extra'=>$extra,'column_default'=>$default];}}echo json_encode($check->inspect());");
 assert.deepEqual(result,{ready:true,issues:{members:[],quota:[],audit:[]}});
});
test('schema readiness fails closed for ambiguous extra-column metadata',()=>{
 const result=run("$r=['table_name'=>'wp_atn_community_members','column_name'=>'duplicated','is_nullable'=>'YES','extra'=>'','column_default'=>null];$db->columns[]=$r;$db->columns[]=$r;$db->columns[]=['table_name'=>'wp_atn_community_quota','column_name'=>'unknown_default','is_nullable'=>'NO','extra'=>''];$db->columns[]=['table_name'=>'wp_atn_community_audit','column_name'=>'unknown_nullable','extra'=>'','column_default'=>null];echo json_encode($check->inspect());");
 assert.equal(result.ready,false);
 assert.deepEqual(result.issues,{members:['incompatible_extra_column:duplicated'],quota:['incompatible_extra_column:unknown_default'],audit:['incompatible_extra_column:unknown_nullable']});
});

test('unexpected foreign keys block launch even when columns and indexes match',()=>{
 const result=run("foreach(['members','quota','audit'] as $table){$db->foreignKeys[]=['table_name'=>'wp_atn_community_'.$table,'constraint_name'=>'legacy_parent'];}$db->foreignKeys[]=['table_name'=>'wp_atn_community_members','constraint_name'=>'other_parent'];echo json_encode($check->inspect());");
 assert.deepEqual(result,{ready:false,issues:{members:['unexpected_foreign_key'],quota:['unexpected_foreign_key'],audit:['unexpected_foreign_key']}});
});
test('foreign keys on unrelated tables do not affect community readiness',()=>{
 const result=run("$db->foreignKeys[]=['table_name'=>'wp_other','constraint_name'=>'other_parent'];echo json_encode($check->inspect());");
 assert.deepEqual(result,{ready:true,issues:{members:[],quota:[],audit:[]}});
});


test('unapproved CHECK constraints block release on each community table, without duplicate issues',()=>{
 const result=run("$db->foreignKeys[]=['table_name'=>'wp_atn_community_members'];foreach(['members','quota','audit','members'] as $table){$db->checks[]=['table_name'=>'wp_atn_community_'.$table,'constraint_type'=>'CHECK'];}$db->checks[]=['table_name'=>'wp_other','constraint_type'=>'CHECK'];echo json_encode($check->inspect());");
 assert.deepEqual(result,{ready:false,issues:{members:['unexpected_foreign_key','unexpected_check_constraint'],quota:['unexpected_check_constraint'],audit:['unexpected_check_constraint']}});
});
test('unrelated CHECK constraints do not block release, but ambiguous scoped metadata does',()=>{
 const [clean,blocked]=run("$db->checks[]=['table_name'=>'wp_other','constraint_type'=>'CHECK'];$clean=$check->inspect();$db->checks[]=['table_name'=>'wp_atn_community_quota'];echo json_encode([$clean,$check->inspect()]);");
 assert.deepEqual(clean,{ready:true,issues:{members:[],quota:[],audit:[]}});
 assert.deepEqual(blocked,{ready:false,issues:{members:[],quota:['unknown_constraint_type'],audit:[]}});
});

test('schema readiness blocks triggers on each community table without exposing trigger bodies or duplicate issues',()=>{
 const result=run("$db->triggers=[['table_name'=>'wp_atn_community_members'],['table_name'=>'wp_atn_community_members'],['table_name'=>'wp_atn_community_quota'],['table_name'=>'wp_atn_community_audit']];echo json_encode($check->inspect());");
 assert.deepEqual(result,{ready:false,issues:{members:['unexpected_trigger'],quota:['unexpected_trigger'],audit:['unexpected_trigger']}});
});
test('triggers attached to unrelated tables do not affect community readiness',()=>{
 const result=run("$db->triggers=[['table_name'=>'wp_other']];echo json_encode($check->inspect());");
 assert.deepEqual(result,{ready:true,issues:{members:[],quota:[],audit:[]}});
});
