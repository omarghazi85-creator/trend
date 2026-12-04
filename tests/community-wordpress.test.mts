import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const file=fileURLToPath(new URL('../community/wordpress.php',import.meta.url));
// WordPress function and wpdb contract doubles, with no live mail or database.
const fixture=`
class WP_User {
 public $ID=7;public $user_email='member@example.com';
 function exists(){return $this->ID>0;}
}
$user=new WP_User();$session='session-token';$logged=true;$salt=str_repeat('s',64);$mail=[];$send=true;$nonces=[];
function is_user_logged_in(){global $logged;return $logged;}
function wp_get_session_token(){global $session;return $session;}
function wp_get_current_user(){global $user;return $user;}
function wp_salt($scheme){global $salt;return $salt;}
function wp_verify_nonce($nonce,$action){global $nonces;$nonces[]=$action;return $nonce===$action.'-nonce'?1:false;}
function wp_mail($email,$subject,$body,$headers){global $mail,$send;$mail[]=[$email,$subject,$body,$headers];return $send;}
class WiringDB {
 public $prefix='wp_';public $last_error='';public $rows=[];public $quota=[];public $calls=[];
 function prepare($sql,...$args){return json_encode([$sql,$args]);}
 function get_row($p,$mode){[$sql,$a]=json_decode($p,true);$this->calls[]=[$sql,$a];
  if(strpos($sql,'WHERE user_id')!==false)return $this->rows[$a[0]]??null;
  foreach($this->rows as $r)if($r['verification_token']===$a[0])return $r;
  return null;
 }
 function query($p){[$sql,$a]=json_decode($p,true);$this->calls[]=[$sql,$a];
  if(strpos($sql,'INSERT INTO wp_atn_community_quota')===0){[$action,$bucket,$window]=$a;$k=$action.':'.$bucket;if(isset($this->quota[$k]))return 0;$this->quota[$k]=[$window,0];return 1;}
  if(strpos($sql,'UPDATE wp_atn_community_quota')===0){[$w,$w2,$action,$bucket,$w3,$w4,$limit]=$a;$k=$action.':'.$bucket;[$old,$hits]=$this->quota[$k];if(!($old<$w3||($old===$w4&&$hits<$limit)))return 0;$this->quota[$k]=[$w2,$old<$w?1:$hits+1];return 1;}
  [$u,$c,$l,$j,$e,$t]=$a;if(isset($this->rows[$u]))return 0;
  $this->rows[$u]=['id'=>(string)(count($this->rows)+1),'country'=>$c,'level'=>$l,'joined_on'=>$j,'expires_on'=>$e,'suspended'=>0,'verification_token'=>$t,'revision'=>1];return 1;
 }
}
$db=new WiringDB();$now=strtotime('2026-12-05T00:21:00+03:00');$w=new ATN_Community_WordPress($db,$now);
$r=$w->requests();
function fail($fn){try{$fn();return 'unexpected';}catch(Throwable $e){return $e->getMessage();}}
`;
function run(body:string){
 const r=spawnSync('php',['-r','require $argv[1]; '+fixture+body,file],{encoding:'utf8'});
 assert.ifError(r.error);assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);
}
test('constructing WordPress community wiring performs no queries or mail',()=>{
 assert.deepEqual(run('echo json_encode([$db->calls,$mail,$nonces]);'),[[],[],[]]);
});
test('session and action-specific nonce are required before quota or delivery',()=>{
 const x=run("$session='';$a=fail(fn()=>$r->requestProof('POST','atn_community_enrollment_request-nonce','SA'));$session='session-token';$b=fail(fn()=>$r->requestProof('POST','atn_community_membership_renew-nonce','SA'));$logged=false;$c=fail(fn()=>$r->view());echo json_encode([$a,$b,$c,$db->calls,$mail,$nonces]);");
 assert.deepEqual(x,['authentication_required','invalid_csrf','authentication_required',[],[],['atn_community_enrollment_request']]);
});
test('approved request delivers plain text to session email and confirms through independently constructed adapter',()=>{
 const [response,mail,a,publicView,rows]=run("$response=$r->requestProof('POST','atn_community_enrollment_request-nonce','SA');$proof=explode(\"\\n\\n\",$mail[0][2])[1];$r=(new ATN_Community_WordPress($db,$now+1))->requests();$a=$r->confirm('POST','atn_community_enrollment_confirm-nonce','SA',$proof);$public=$w->verification('192.0.2.7')->verify('GET',$a['verification_token']);echo json_encode([$response,$mail,$a,$public,$db->rows]);");
 assert.deepEqual(response,{status:'verification_requested'});assert.equal(mail.length,1);assert.equal(mail[0][0],'member@example.com');assert.deepEqual(mail[0][3],['Content-Type: text/plain; charset=UTF-8']);
 assert.equal(a.level,'reader');assert.equal(a.number,'AT-000001');assert.equal(a.joined_on,'2026-12-05');assert.equal(Object.keys(rows).length,1);
 assert.deepEqual(publicView.body,{level:'reader',status:'active',expires_on:'2027-12-05'});
});
test('WordPress adapter enforces persistent quota and never sends mail after exhaustion',()=>{
 const [responses,mail,rows]=run("$out=[];for($i=0;$i<4;$i++){ $r=(new ATN_Community_WordPress($db,$now))->requests();$out[]=fail(fn()=>$r->requestProof('POST','atn_community_enrollment_request-nonce','SA'));}echo json_encode([$out,count($mail),$db->rows]);");
 assert.deepEqual(responses,['unexpected','unexpected','unexpected','rate_limited']);assert.equal(mail,3);assert.deepEqual(rows,[]);
});
test('weak secrets, failed mail and untrusted peer syntax fail closed',()=>{
 const [weak,delivery,verify,rows]=run("$salt='short';$a=fail(fn()=>new ATN_Community_WordPress($db,$now));$send=false;$b=fail(fn()=>$r->requestProof('POST','atn_community_enrollment_request-nonce','SA'));$c=$w->verification('192.0.2.7, 192.0.2.8')->verify('GET',str_repeat('a',64));echo json_encode([$a,$b,$c,$db->rows]);");
 assert.equal(weak,'community_secret_unavailable');assert.equal(delivery,'delivery_failed');assert.equal(verify.status,503);assert.deepEqual(rows,[]);
});
