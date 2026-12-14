import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const file = fileURLToPath(new URL('../community/store.php', import.meta.url));
// A wpdb contract double, not a substitute for a real MySQL integration test.
const fixture = `
class StoreDB {
 public $prefix='wp_'; public $last_error=''; public $rows=[]; public $calls=[];
 public $next=1; public $race=false; public $fail=false; public $collision=false;
 function get_charset_collate(){return 'DEFAULT CHARACTER SET utf8mb4';}
 function prepare($sql,...$args){$this->calls[]=[$sql,$args];return json_encode([$sql,$args]);}
 function get_row($prepared,$mode){
  [$sql,$args]=json_decode($prepared,true);
  if(strpos($sql,'WHERE user_id')!==false)return $this->rows[$args[0]]??null;
  foreach($this->rows as $r)if($r['verification_token']===$args[0])
   return array_intersect_key($r,array_flip(['level','joined_on','expires_on','suspended','revision']));
  return null;
 }
 function query($prepared){
  if($this->fail)return false;
  [$sql,$args]=json_decode($prepared,true);
  if($this->collision)return 0;
  [$u,$c,$l,$j,$e,$t]=$args;
  if(isset($this->rows[$u]))return 0;
  $this->rows[$u]=['id'=>(string)$this->next++,'country'=>$c,'level'=>$l,'joined_on'=>$j,'expires_on'=>$e,'suspended'=>'0','verification_token'=>$t,'revision'=>'1'];
  return 1;
 }
 function update($table,$data,$where,$formats,$whereFormats){
  $u=$where['user_id'];
  $this->calls[]=['update',$table,$data,$where,$formats,$whereFormats];
  if($this->fail)return false;
  if($this->race){$this->rows[$u]['revision']++;return 0;}
  if(!isset($this->rows[$u])||(int)$this->rows[$u]['revision']!==$where['revision']||(int)$this->rows[$u]['suspended']!==0)return 0;
  $this->rows[$u]=array_merge($this->rows[$u],$data);return 1;
 }
}
$db=new StoreDB();$s=new ATN_Community_Store($db);
`;
function run(body:string){
 const r=spawnSync('php',['-r','require $argv[1]; '+fixture+body,file],{encoding:'utf8'});
 assert.ifError(r.error);assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);
}
test('membership storage defines unique owner and token indexes without running DDL',()=>{
 const [sql,calls]=run("$sql=$s->schemaSql();echo json_encode([$sql,$db->calls]);");
 assert.match(sql,/AUTO_INCREMENT/);assert.match(sql,/UNIQUE KEY owner_user \(user_id\)/);
 assert.match(sql,/UNIQUE KEY verification_token \(verification_token\)/);
 assert.match(sql,/ENGINE=InnoDB/);assert.deepEqual(calls,[]);
});
test('membership persistence allocates durable numbers and repeated issuance preserves original record',()=>{
 const [a,b,c,calls]=run("$a=$s->issueForVerifiedOwner(7,'SA','2026-12-04');$b=$s->issueForVerifiedOwner(7,'EG','2027-01-01');$c=$s->issueForVerifiedOwner(9,'EG','2026-12-04');echo json_encode([$a,$b,$c,$db->calls]);");
 assert.equal(a.number,'AT-000001');assert.deepEqual(a,b);assert.equal(c.number,'AT-000002');
 assert.notEqual(a.verification_token,c.verification_token);
 assert.equal(calls.filter((x:unknown[])=>String(x[0]).includes('INSERT INTO')).length,2);
 assert.match(calls.find((x:unknown[])=>String(x[0]).includes('INSERT INTO'))[0],/ON DUPLICATE KEY UPDATE id = id/);
});
test('owner renewal uses compare-and-swap and preserves permanent number, token and join date',()=>{
 const [a,b,c,calls]=run("$a=$s->issueForVerifiedOwner(7,'SA','2026-12-04');$b=$s->renewForOwner(7,'2027-11-15',1);$c=$s->findForOwner(7);echo json_encode([$a,$b,$c,$db->calls]);");
 assert.deepEqual(b,c);for(const k of ['number','verification_token','joined_on','level'])assert.equal(a[k],b[k]);
 assert.equal(b.expires_on,'2028-12-04');assert.deepEqual(calls.find((x:unknown[])=>x[0]==='update')[3],{user_id:7,revision:1,suspended:0});
});
test('concurrent revision change fails closed instead of silently extending membership',()=>{
 const [err,m]=run("$s->issueForVerifiedOwner(7,'SA','2026-12-04');$db->race=true;try{$s->renewForOwner(7,'2027-11-15',1);$err='unexpected';}catch(DomainException $e){$err=$e->getMessage();}echo json_encode([$err,$s->findForOwner(7)]);");
 assert.equal(err,'stale_revision');assert.equal(m.expires_on,'2027-12-04');
});
test('public token lookup rejects malformed input without SQL and selects only public fields',()=>{
 const [bad,count,view,missing,calls]=run("$a=$s->issueForVerifiedOwner(7,'SA','2026-12-04');$n=count($db->calls);$bad=$s->publicByToken('bad','2026-12-04');$count=count($db->calls)-$n;$view=$s->publicByToken($a['verification_token'],'2027-12-04');$missing=$s->publicByToken(str_repeat('f',64),'2026-12-04');echo json_encode([$bad,$count,$view,$missing,$db->calls]);");
 assert.equal(bad,null);assert.equal(count,0);assert.equal(missing,null);
 assert.deepEqual(view,{level:'reader',status:'expired',expires_on:'2027-12-04'});
 assert.match(calls.at(-1)[0],/SELECT level,joined_on,expires_on,suspended,revision FROM/);
});
test('allocation collision and database errors never return another membership',()=>{
 const errors=run("$db->collision=true;$errors=[];try{$s->issueForVerifiedOwner(7,'SA','2026-12-04');}catch(RuntimeException $e){$errors[]=$e->getMessage();}$db->collision=false;$db->fail=true;try{$s->issueForVerifiedOwner(7,'SA','2026-12-04');}catch(RuntimeException $e){$errors[]=$e->getMessage();}$db->last_error='db error';try{$s->findForOwner(7);}catch(RuntimeException $e){$errors[]=$e->getMessage();}echo json_encode($errors);");
 assert.deepEqual(errors,['membership_allocation_failed','membership_storage_error','membership_storage_error']);
});

test('owner lookup and renewal reject corrupt storage values before any update',()=>{
 const [errors,updates]=run(`$s->issueForVerifiedOwner(7,'SA','2026-12-04');$base=$db->rows[7];$out=[];
 foreach([['suspended'=>null],['suspended'=>'false'],['suspended'=>2],['suspended'=>''],
 ['revision'=>null],['revision'=>'1oops'],['revision'=>'01'],['revision'=>0],
 ['revision'=>1.5],['revision'=>true],['revision'=>'9007199254740992'],
 ['level'=>'administrator'],['level'=>null]] as $bad){
 $db->rows[7]=array_replace($base,$bad);
 foreach([fn()=>$s->findForOwner(7),fn()=>$s->renewForOwner(7,'2027-11-15',1)] as $f){
 try{$f();$out[]='unexpected';}catch(RuntimeException $e){$out[]=$e->getMessage();}}
 }
 foreach(['suspended','revision','level'] as $key){
 $db->rows[7]=$base;unset($db->rows[7][$key]);
 try{$s->findForOwner(7);$out[]='unexpected';}catch(RuntimeException $e){$out[]=$e->getMessage();}}
 echo json_encode([$out,count(array_filter($db->calls,fn($c)=>$c[0]==='update'))]);`);
 assert.deepEqual(errors,Array(29).fill('invalid_membership_record'));assert.equal(updates,0);
});
test('owner lookup preserves normal database flags, levels and numeric revisions',()=>{
 const out=run(`$s->issueForVerifiedOwner(7,'SA','2026-12-04');$out=[];
 foreach(ATN_Community_Membership::LEVELS as $level)foreach([0,'0',false,1,'1',true] as $flag)
 foreach([2,'2'] as $rev){$db->rows[7]['level']=$level;$db->rows[7]['suspended']=$flag;$db->rows[7]['revision']=$rev;
 $m=$s->findForOwner(7);$out[]=[$m['level'],$m['suspended'],$m['revision']];}
 echo json_encode($out);`);
 assert.equal(out.length,60);
 const levels=['reader','participant','contributor','distinguished','honorary'];
 out.forEach((row:any,i:number)=>assert.deepEqual(row,[levels[Math.floor(i/12)],i%12>=6,2]));
});

test('owner card identity rejects malformed IDs, dates, countries and verification tokens before writes',()=>{
 const [errors,updates]=run(`$s->issueForVerifiedOwner(7,'SA','2026-12-04');$base=$db->rows[7];$out=[];
 foreach([['id'=>true],['id'=>1.0],['id'=>null],['id'=>'01'],
 ['country'=>'ZZ'],['country'=>'sa'],['country'=>null],
 ['verification_token'=>'short'],['verification_token'=>str_repeat('A',64)],['verification_token'=>null],
 ['joined_on'=>'2026-02-30'],['joined_on'=>'0000-00-00'],['joined_on'=>null],
 ['expires_on'=>'2027-02-29'],['expires_on'=>'2026-12-04'],['expires_on'=>'2026-12-03'],['expires_on'=>null]] as $bad){
 $db->rows[7]=array_replace($base,$bad);
 foreach([fn()=>$s->findForOwner(7),fn()=>$s->renewForOwner(7,'2027-11-15',1)] as $f){
 try{$f();$out[]='unexpected';}catch(RuntimeException $e){$out[]=$e->getMessage();}}
 }
 foreach(['id','country','verification_token','joined_on','expires_on'] as $key){
 $db->rows[7]=$base;unset($db->rows[7][$key]);
 try{$s->findForOwner(7);$out[]='unexpected';}catch(RuntimeException $e){$out[]=$e->getMessage();}}
 echo json_encode([$out,count(array_filter($db->calls,fn($c)=>$c[0]==='update'))]);`);
 assert.deepEqual(errors,[...Array(8).fill('membership_number_out_of_range'),...Array(26).fill('invalid_membership_record'),'membership_number_out_of_range',...Array(4).fill('invalid_membership_record')]);
 assert.equal(updates,0);
});
test('valid stored identities retain exact token and first join date across priority countries',()=>{
 const out=run(`$out=[];foreach(['SA','EG','SD','SO','DJ','KM','PS'] as $i=>$country){
 $u=$i+7;$m=$s->issueForVerifiedOwner($u,$country,'2024-02-29');
 $db->rows[$u]['id']=$i+1;$before=$s->findForOwner($u);$after=$s->renewForOwner($u,'2025-02-28',$before['revision']);
 $out[]=[$before['country'],$before['joined_on'],$after['joined_on'],$before['verification_token']===$after['verification_token'],$after['number']];}
 echo json_encode($out);`);
 assert.deepEqual(out,['SA','EG','SD','SO','DJ','KM','PS'].map((c,i)=>[c,'2024-02-29','2024-02-29',true,'AT-'+String(i+1).padStart(6,'0')]));
});

test('short initial annual terms fail owner, renewal and public reads without any update',()=>{
 const [bad,good,updates]=run(`$s->issueForVerifiedOwner(7,'SA','2024-02-29');$base=$db->rows[7];$bad=[];
 foreach(['2024-03-01','2025-02-27'] as $expiry){
  foreach(['0','1'] as $flag){
   $db->rows[7]=array_replace($base,['expires_on'=>$expiry,'suspended'=>$flag]);
   foreach([fn()=>$s->findForOwner(7),fn()=>$s->renewForOwner(7,$expiry,1),fn()=>$s->publicByToken($base['verification_token'],'2024-02-29')] as $f){
    try{$f();$bad[]='unexpected';}catch(RuntimeException $e){$bad[]=$e->getMessage();}
   }
  }
 }
 $db->rows[7]=$base;$good=$s->findForOwner(7);
 echo json_encode([$bad,$good['expires_on'],count(array_filter($db->calls,fn($c)=>$c[0]==='update'))]);`);
 assert.deepEqual(bad,Array(12).fill('invalid_membership_record'));
 assert.equal(good,'2025-02-28');assert.equal(updates,0);
});

test('initial revision rejects impossible promotions, suspensions and extended terms before owner or public certification',()=>{
 const [errors,good,updates]=run(`$s->issueForVerifiedOwner(7,'KM','2024-02-29');$base=$db->rows[7];$out=[];
 foreach([['level'=>'participant'],['suspended'=>'1'],['expires_on'=>'2025-03-01'],['expires_on'=>'2026-02-28']] as $bad){
  $db->rows[7]=array_replace($base,$bad);
  foreach([fn()=>$s->findForOwner(7),fn()=>$s->renewForOwner(7,'2026-02-28',1),fn()=>$s->publicByToken($base['verification_token'],'2024-02-29')] as $f){
   try{$f();$out[]='unexpected';}catch(RuntimeException $e){$out[]=$e->getMessage();}
  }
 }
 $db->rows[7]=$base;$good=[$s->findForOwner(7),$s->publicByToken($base['verification_token'],'2024-02-29')];
 $db->rows[7]=array_replace($base,['revision'=>'2','level'=>'participant','expires_on'=>'2026-02-28']);
 $good[]=$s->publicByToken($base['verification_token'],'2024-02-29');
 echo json_encode([$out,$good,count(array_filter($db->calls,fn($c)=>$c[0]==='update'))]);`);
 assert.deepEqual(errors,Array(12).fill('invalid_membership_record'));assert.equal(updates,0);
 assert.equal(good[0].revision,1);assert.deepEqual(good[1],{level:'reader',status:'active',expires_on:'2025-02-28'});
 assert.deepEqual(good[2],{level:'participant',status:'active',expires_on:'2026-02-28'});
});
