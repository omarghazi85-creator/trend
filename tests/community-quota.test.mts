import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const file=fileURLToPath(new URL('../community/quota.php',import.meta.url));
// A wpdb contract double models atomic SQL updates; real InnoDB integration
// must still be exercised in a non-production environment before activation.
const fixture=`
class QuotaDB {
 public $prefix='wp_'; public $rows=[]; public $calls=[]; public $fail=false;
 public $foundRows=false; public $interleave=false;
 function get_charset_collate(){return 'DEFAULT CHARACTER SET utf8mb4';}
 function prepare($sql,...$args){return json_encode([$sql,$args]);}
 function query($prepared){
  [$sql,$a]=json_decode($prepared,true);$this->calls[]=[$sql,$a];
  if($this->fail)return false;
  if(strpos($sql,'INSERT INTO')===0){
   [$action,$bucket,$window]=$a;$key=$action.':'.$bucket;
   if(isset($this->rows[$key]))return $this->foundRows?1:0;
   $this->rows[$key]=[$window,0];return 1;
  }
  [$w,$w2,$action,$bucket,$w3,$w4,$limit]=$a;$key=$action.':'.$bucket;
  if(!isset($this->rows[$key]))return 0;
  if($this->interleave){$this->rows[$key]=[$w,$limit];}
  [$old,$hits]=$this->rows[$key];
  if(!($old<$w3||($old===$w4&&$hits<$limit)))return 0;
  $this->rows[$key]=[$w2,$old<$w?1:$hits+1];return 1;
 }
}
$db=new QuotaDB();$q=new ATN_Community_Quota($db,str_repeat('q',32));
function err($f){try{$f();return 'unexpected';}catch(Throwable $e){return $e->getMessage();}}
`;
function run(body:string){
 const r=spawnSync('php',['-r','require $argv[1]; '+fixture+body,file],{encoding:'utf8'});
 assert.ifError(r.error);assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);
}
test('quota storage is bounded by action and bucket and schema generation performs no writes',()=>{
 const [sql,calls]=run("echo json_encode([$q->schemaSql(),$db->calls]);");
 assert.match(sql,/PRIMARY KEY\s+\(action,bucket\)/);
 assert.match(sql,/ENGINE=InnoDB/);assert.doesNotMatch(sql,/user_id|email|ip_address/);assert.deepEqual(calls,[]);
});
test('quota survives service recreation and denies exhausted requests even with found-rows mode',()=>{
 const [out,rows,calls]=run("$db->foundRows=true;$out=[];for($i=0;$i<5;$i++){ $q=new ATN_Community_Quota($db,str_repeat('q',32));$out[]=$q->forOwner(7,'enrollment_request',901);}echo json_encode([$out,$db->rows,$db->calls]);");
 assert.deepEqual(out,[true,true,true,false,false]);assert.equal(Object.keys(rows).length,1);
 assert.deepEqual(Object.values(rows)[0],[900,3]);assert.equal(calls.length,10);
 assert.match(calls[1][0],/WHERE action = %s AND bucket = %d AND/);
 assert.match(calls[1][0],/window_start = %d AND hits < %d/);
});
test('fixed windows reset only forward and action-specific quotas do not share counts',()=>{
 const out=run("$out=[];for($i=0;$i<4;$i++)$out[]=$q->forOwner(7,'enrollment_request',1799);$out[]=$q->forOwner(7,'enrollment_confirm',1799);$out[]=$q->forOwner(7,'enrollment_request',1800);$out[]=$q->forOwner(7,'enrollment_request',1799);echo json_encode($out);");
 assert.deepEqual(out,[true,true,true,false,true,true,false]);
});
test('interleaved exhaustion cannot be bypassed by initialization or stale quota reads',()=>{
 const [a,b,rows]=run("$a=$q->forOwner(7,'membership_renew',900);$db->interleave=true;$b=$q->forOwner(7,'membership_renew',900);echo json_encode([$a,$b,$db->rows]);");
 assert.equal(a,true);assert.equal(b,false);assert.deepEqual(Object.values(rows)[0],[900,5]);
});
test('public IP quotas normalize mapped addresses and IPv6 /64 without storing IPs or tokens',()=>{
 const [rows,calls]=run("$q->forPublicClient('192.0.2.1',900);$q->forPublicClient('::ffff:192.0.2.1',900);$q->forPublicClient('2001:db8:abcd:12::1',900);$q->forPublicClient('2001:db8:abcd:12::2',900);echo json_encode([$db->rows,$db->calls]);");
 const counts=Object.values(rows).map((r:any)=>r[1]);assert.equal(counts.reduce((a,b)=>a+b,0),4);assert.ok(counts.every(x=>x%2===0));
 assert.doesNotMatch(JSON.stringify(calls),/192\.0\.2\.1|2001:db8/);
 for(const [sql,args] of calls)if(sql.startsWith('INSERT'))assert.ok(args[1]>=0&&args[1]<4096);
});
test('invalid identity, action, time or IP perform no SQL; storage failures fail closed',()=>{
 const [errors,n]=run("$errors=[err(fn()=>$q->forOwner(0,'membership_renew',900)),err(fn()=>$q->forOwner(7,'public_verify',900)),err(fn()=>$q->forOwner(7,'unknown',900)),err(fn()=>$q->forOwner(7,'membership_renew',0)),err(fn()=>$q->forPublicClient('192.0.2.1, 192.0.2.2',900))];$n=count($db->calls);$db->fail=true;$errors[]=err(fn()=>$q->forPublicClient('192.0.2.1',900));echo json_encode([$errors,$n]);");
 assert.deepEqual(errors,['invalid_quota_owner','invalid_quota_owner','invalid_quota_request','invalid_quota_request','invalid_quota_client','quota_storage_error']);assert.equal(n,0);
});

test('owner lookup quota is bounded and independent of mutation quotas',()=>{
 const [out,rows]=run("$out=[];for($i=0;$i<21;$i++)$out[]=$q->forOwner(7,'membership_view',901);$out[]=$q->forOwner(7,'enrollment_request',901);$out[]=$q->forOwner(7,'membership_view',960);echo json_encode([$out,$db->rows]);");
 assert.deepEqual(out,[...Array(20).fill(true),false,true,true]);
 assert.equal(Object.keys(rows).length,2);
});
