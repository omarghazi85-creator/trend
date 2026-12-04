import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const file = fileURLToPath(new URL('../community/email-proof.php', import.meta.url));
const fixture = `
$p = new ATN_Community_Email_Proof(str_repeat('s',32));
$t = strtotime('2026-12-04T21:30:00+03:00');
$proof = $p->create(7,'member@example.com','SA',$t);
`;
function run(body:string){
 const r=spawnSync('php',['-r','require $argv[1]; '+fixture+body,file],{encoding:'utf8'});
 assert.ifError(r.error);assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);
}
test('enrollment proof is random and omits plaintext email and identity',()=>{
 const [a,b,valid]=run("echo json_encode([$proof,$p->create(7,'member@example.com','SA',$t),$p->valid($proof,7,'member@example.com','SA',$t)]);");
 assert.match(a,/^\d+\.[a-f0-9]{32}\.[a-f0-9]{64}$/);
 assert.notEqual(a,b);assert.ok(!a.includes('example'));assert.equal(valid,true);
});
test('proof fails for another owner, current email or selected country',()=>{
 const result=run("echo json_encode([$p->valid($proof,8,'member@example.com','SA',$t),$p->valid($proof,7,'new@example.com','SA',$t),$p->valid($proof,7,'member@example.com','EG',$t),$p->valid($proof,7,'member@EXAMPLE.COM','SA',$t)]);");
 assert.deepEqual(result,[false,false,false,true]);
});
test('proof expires at 15 minutes and rejects future timestamps',()=>{
 const result=run("echo json_encode([$p->valid($proof,7,'member@example.com','SA',$t-1),$p->valid($proof,7,'member@example.com','SA',$t+899),$p->valid($proof,7,'member@example.com','SA',$t+900)]);");
 assert.deepEqual(result,[false,true,false]);
});
test('tampered, oversized and malformed proofs fail closed',()=>{
 const result=run("$bad=substr($proof,0,-1).(substr($proof,-1)==='a'?'b':'a');$other=new ATN_Community_Email_Proof(str_repeat('x',32));echo json_encode([$p->valid($bad,7,'member@example.com','SA',$t),$p->valid(str_repeat('x',10000),7,'member@example.com','SA',$t),$p->valid($proof,0,'member@example.com','SA',$t),$p->valid($proof,7,'bad','SA',$t),$other->valid($proof,7,'member@example.com','SA',$t)]);");
 assert.deepEqual(result,[false,false,false,false,false]);
});
test('weak configuration and invalid issuance identities are rejected',()=>{
 const result=run("$errors=[];foreach([fn()=>new ATN_Community_Email_Proof('short'),fn()=>$p->create(0,'member@example.com','SA',$t),fn()=>$p->create(7,'bad','SA',$t),fn()=>$p->create(7,'member@example.com','sa',$t),fn()=>$p->create(7,'member@example.com','SA',0)] as $f){try{$f();$errors[]='unexpected';}catch(InvalidArgumentException $e){$errors[]=$e->getMessage();}}echo json_encode($errors);");
 assert.deepEqual(result,['invalid_proof_secret','invalid_proof_identity','invalid_proof_identity','invalid_proof_identity','invalid_proof_time']);
});
const db = `
class ProofDB {
 public $prefix='wp_';public $last_error='';public $row=null;public $queries=0;public $inserts=0;
 function prepare($sql,...$args){$this->queries++;return json_encode([$sql,$args]);}
 function get_row($prepared,$mode){[$sql,$args]=json_decode($prepared,true);return $this->row;}
 function query($prepared){[$sql,$args]=json_decode($prepared,true);[$u,$c,$l,$j,$e,$token]=$args;$this->inserts++;$this->row=['id'=>'1','country'=>$c,'level'=>$l,'joined_on'=>$j,'expires_on'=>$e,'suspended'=>0,'verification_token'=>$token,'revision'=>1];return 1;}
}
$db=new ProofDB();$store=new ATN_Community_Store($db);
`;
test('invalid confirmation performs zero database requests',()=>{
 const result=run(db+"try{$p->confirmEnrollment($store,$proof,8,'member@example.com','SA',$t);$err='unexpected';}catch(DomainException $e){$err=$e->getMessage();}echo json_encode([$err,$db->queries,$db->inserts]);");
 assert.deepEqual(result,['invalid_email_proof',0,0]);
});
test('valid confirmation issues only reader once and replay preserves number and expiry',()=>{
 const [a,b,inserts]=run(db+"$a=$p->confirmEnrollment($store,$proof,7,'member@example.com','SA',$t);$b=$p->confirmEnrollment($store,$proof,7,'member@example.com','SA',$t+1);echo json_encode([$a,$b,$db->inserts]);");
 assert.deepEqual(a,b);assert.equal(inserts,1);assert.equal(a.level,'reader');assert.equal(a.number,'AT-000001');assert.equal(a.joined_on,'2026-12-04');assert.equal(a.expires_on,'2027-12-04');
});
