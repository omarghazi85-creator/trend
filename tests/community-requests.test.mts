import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const file=fileURLToPath(new URL('../community/requests.php',import.meta.url));
const fixture=`
class RequestDB {
 public $prefix='wp_';public $last_error='';public $rows=[];public $reads=0;public $writes=0;
 function prepare($sql,...$args){return json_encode([$sql,$args]);}
 function get_row($prepared,$mode){$this->reads++;[$sql,$args]=json_decode($prepared,true);return $this->rows[$args[0]]??null;}
 function query($prepared){[$sql,$args]=json_decode($prepared,true);[$u,$c,$l,$j,$e,$t]=$args;
  if(isset($this->rows[$u]))return 0;$this->writes++;
  $this->rows[$u]=['id'=>(string)(count($this->rows)+1),'country'=>$c,'level'=>$l,'joined_on'=>$j,'expires_on'=>$e,'suspended'=>0,'verification_token'=>$t,'revision'=>1];return 1;}
 function update($table,$data,$where,$formats,$whereFormats){$u=$where['user_id'];$r=$this->rows[$u]??null;
  if(!$r||$r['revision']!==$where['revision']||$r['suspended']!==0)return 0;
  $this->writes++;$this->rows[$u]=array_merge($r,$data);return 1;}
}
$db=new RequestDB();$store=new ATN_Community_Store($db);
$proof=new ATN_Community_Email_Proof(str_repeat('s',32));
$actor=['id'=>7,'email'=>'member@example.com'];$allowed=true;$delivery=true;$sent=[];$quotaCalls=[];
$now=strtotime('2026-12-04T21:30:00+03:00');
$r=new ATN_Community_Requests($store,$proof,function()use(&$actor){return $actor;},
 fn($id,$action,$nonce)=>$nonce===$action.'-nonce',
 function($id,$action)use(&$allowed,&$quotaCalls){$quotaCalls[]=[$id,$action];return $allowed;},
 function($email,$p)use(&$sent,&$delivery){$sent[]=[$email,$p];return $delivery;},
 function()use(&$now){return $now;});
function failure($fn){try{$fn();return 'unexpected';}catch(Throwable $e){return $e->getMessage();}}
`;
function run(body:string){
 const r=spawnSync('php',['-r','require $argv[1]; '+fixture+body,file],{encoding:'utf8'});
 assert.ifError(r.error);assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);
}
test('unauthenticated, non-POST, and cross-action CSRF requests never reach quota, mail or storage',()=>{
 const x=run("$a=failure(fn()=>$r->requestProof('GET','enrollment_request-nonce','SA'));$b=failure(fn()=>$r->requestProof('POST','membership_renew-nonce','SA'));$actor=null;$c=failure(fn()=>$r->view());$d=failure(fn()=>$r->requestProof('POST','enrollment_request-nonce','SA'));echo json_encode([$a,$b,$c,$d,$quotaCalls,$sent,$db->reads,$db->writes]);");
 assert.deepEqual(x,['method_not_allowed','invalid_csrf','authentication_required','authentication_required',[],[],0,0]);
});
test('rate limit fails closed before mail and storage',()=>{
 const x=run("$allowed=false;$e=failure(fn()=>$r->requestProof('POST','enrollment_request-nonce','SA'));echo json_encode([$e,$quotaCalls,$sent,$db->reads,$db->writes]);");
 assert.deepEqual(x,['rate_limited',[[7,'enrollment_request']],[],0,0]);
});
test('request delivers proof to session email only; browser gets status and no member is issued before confirmation',()=>{
 const [response,sent,view,writes]=run("$response=$r->requestProof('POST','enrollment_request-nonce','SA');echo json_encode([$response,$sent,$r->view(),$db->writes]);");
 assert.deepEqual(response,{status:'verification_requested'});assert.equal(sent.length,1);assert.equal(sent[0][0],'member@example.com');
 assert.match(sent[0][1],/^\d+\.[a-f0-9]{32}\.[a-f0-9]{64}$/);assert.equal(view,null);assert.equal(writes,0);
});
test('failed delivery does not issue a membership or return a proof',()=>{
 const x=run("$delivery=false;$e=failure(fn()=>$r->requestProof('POST','enrollment_request-nonce','SA'));echo json_encode([$e,$r->view(),$db->writes]);");
 assert.deepEqual(x,['delivery_failed',null,0]);
});
test('confirmation is scoped to current session and country; same-owner replay is idempotent',()=>{
 const [wrongOwner,wrongCountry,a,b,c,mailCount,writes]=run("$r->requestProof('POST','enrollment_request-nonce','SA');$p=$sent[0][1];$actor=['id'=>8,'email'=>'other@example.com'];$wo=failure(fn()=>$r->confirm('POST','enrollment_confirm-nonce','SA',$p));$actor=['id'=>7,'email'=>'member@example.com'];$wc=failure(fn()=>$r->confirm('POST','enrollment_confirm-nonce','EG',$p));$a=$r->confirm('POST','enrollment_confirm-nonce','SA',$p);$b=$r->confirm('POST','enrollment_confirm-nonce','SA',$p);$c=$r->requestProof('POST','enrollment_request-nonce','SA');echo json_encode([$wo,$wc,$a,$b,$c,count($sent),$db->writes]);");
 assert.equal(wrongOwner,'invalid_email_proof');assert.equal(wrongCountry,'invalid_email_proof');assert.deepEqual(a,b);
 assert.equal(a.level,'reader');assert.equal(a.status,'active');assert.equal(a.can_renew,false);assert.equal(a.number,'AT-000001');
 assert.deepEqual(c,{status:'already_member'});assert.equal(mailCount,1);assert.equal(writes,1);
 assert.ok(!('email' in a));assert.ok(!('user_id' in a));
});
test('owner view and renewal use session identity, Riyadh date and revision; stale repeats cannot extend again',()=>{
 const [other,a,b,repeat,c,writes]=run("$r->requestProof('POST','enrollment_request-nonce','SA');$r->confirm('POST','enrollment_confirm-nonce','SA',$sent[0][1]);$actor=['id'=>8,'email'=>'other@example.com'];$other=$r->view();$actor=['id'=>7,'email'=>'member@example.com'];$now=strtotime('2027-11-15T00:01:00+03:00');$a=$r->view();$b=$r->renew('POST','membership_renew-nonce',1);$repeat=failure(fn()=>$r->renew('POST','membership_renew-nonce',1));$c=$r->view();echo json_encode([$other,$a,$b,$repeat,$c,$db->writes]);");
 assert.equal(other,null);assert.equal(a.status,'expiring');assert.equal(a.can_renew,true);assert.equal(b.expires_on,'2028-12-04');
 assert.equal(b.number,a.number);assert.equal(b.verification_token,a.verification_token);assert.equal(repeat,'stale_revision');assert.deepEqual(b,c);assert.equal(writes,2);
});

test('unassigned country codes never reach member storage or mail delivery',()=>{
 const x=run("$errors=[];foreach(['ZZ','AA','UK','XX','sa',''] as $c){$errors[]=failure(fn()=>$r->requestProof('POST','enrollment_request-nonce',$c));}echo json_encode([$errors,$sent,$db->reads,$db->writes]);");
 assert.deepEqual(x,[Array(6).fill('invalid_country'),[],0,0]);
});
test('email proof refuses unassigned country codes even when called independently',()=>{
 const x=run("$bad=failure(fn()=>$proof->create(7,'member@example.com','ZZ',$now));$p=$proof->create(7,'member@example.com','KM',$now);echo json_encode([$bad,$proof->valid($p,7,'member@example.com','ZZ',$now),$proof->valid($p,7,'member@example.com','KM',$now)]);");
 assert.deepEqual(x,['invalid_proof_identity',false,true]);
});

test('owner lookup fails closed before membership storage if the read quota denies access',()=>{
 const x=run("$allowed=false;$e=failure(fn()=>$r->view());echo json_encode([$e,$quotaCalls,$sent,$db->reads,$db->writes]);");
 assert.deepEqual(x,['rate_limited',[[7,'membership_view']],[],0,0]);
});
