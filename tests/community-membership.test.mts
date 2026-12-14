import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const file = fileURLToPath(new URL('../community/membership.php', import.meta.url));
function run(body: string) {
 const result = spawnSync('php', ['-r', 'require $argv[1]; '+body, file], {encoding:'utf8'});
 assert.ifError(result.error);
 assert.equal(result.status, 0, result.stderr);
 return JSON.parse(result.stdout);
}
const initial = "$m=ATN_Community_Membership::issue('AT-000001','SA','2026-12-04');";
test('community issuance is reader-only, with independent 256-bit random verification token',()=>{
 const [a,b]=run(initial+"echo json_encode([$m,ATN_Community_Membership::issue('AT-000002','EG','2026-12-04')]);");
 assert.equal(a.level,'reader'); assert.equal(a.country,'SA');
 assert.equal(a.expires_on,'2027-12-04'); assert.equal(a.joined_on,'2026-12-04');
 assert.match(a.verification_token,/^[a-f0-9]{64}$/); assert.notEqual(a.verification_token,b.verification_token);
});
test('community expiry boundaries and early-renewal window are computed on demand',()=>{
 assert.deepEqual(run(initial+"echo json_encode(array_map(function($d)use($m){return ATN_Community_Membership::status($m,$d);},['2027-11-03','2027-11-04','2027-12-03','2027-12-04']));"),['active','expiring','expiring','expired']);
});
test('early renewal extends from expiry and preserves identity, level and token',()=>{
 const [a,b]=run(initial+"$m=ATN_Community_Membership::administrativeLevel($m,'contributor',1); echo json_encode([$m,ATN_Community_Membership::renew($m,'2027-11-04',2)]);");
 for(const key of ['number','country','level','joined_on','verification_token']) assert.equal(b[key],a[key]);
 assert.equal(b.expires_on,'2028-12-04'); assert.equal(b.revision,3);
});
test('expired renewal starts on request date; leap anniversary clamps safely',()=>{
 assert.deepEqual(run(initial+"echo json_encode([ATN_Community_Membership::renew($m,'2028-02-29',1)['expires_on'],ATN_Community_Membership::anniversary('2024-02-29')]);"),['2029-02-28','2025-02-28']);
});
test('renewal rejects stale, repeated, suspended and too-early requests',()=>{
 const out=run(initial+`
 $errors=[];
 $capture=function($record,$date,$rev)use(&$errors){
  try{ATN_Community_Membership::renew($record,$date,$rev);$errors[]='unexpected';}
  catch(DomainException $e){$errors[]=$e->getMessage();}
 };
 $capture($m,'2027-10-01',1);
 $n=ATN_Community_Membership::renew($m,'2027-11-04',1);
 $capture($n,'2027-11-04',1);
 $capture($n,'2027-11-04',2);
 $m['suspended']=true;$capture($m,'2028-01-01',1);
 echo json_encode($errors);`);
 assert.deepEqual(out,['renewal_not_available','stale_revision','renewal_not_available','renewal_not_available']);
});
test('public projection never leaks private data or lookup token',()=>{
 assert.deepEqual(run(initial+"$m['email']='private@example.invalid';$m['name']='Private';$m['phone']='123';$m['photo']='private';echo json_encode(ATN_Community_Membership::publicProjection($m,'2026-12-04'));"),{level:'reader',status:'active',expires_on:'2027-12-04'});
});
test('invalid dates, missing country, and unknown administrative levels fail closed',()=>{
 assert.deepEqual(run(initial+`
 $errors=[];
 foreach([function(){ATN_Community_Membership::anniversary('2027-02-30');},
 function(){ATN_Community_Membership::issue('AT-000003','','2026-12-04');},
 function()use($m){ATN_Community_Membership::administrativeLevel($m,'administrator',1);}] as $fn){
 try{$fn();$errors[]='unexpected';}catch(InvalidArgumentException $e){$errors[]=$e->getMessage();}
 } echo json_encode($errors);`),['invalid_date','invalid_membership_identity','invalid_level']);
});

test('assigned country codes include all six priority markets and Palestine; placeholders cannot issue cards',()=>{
 const x=run("$valid=[];foreach(['SA','EG','SD','SO','DJ','KM','PS','GB'] as $c){$valid[]=ATN_Community_Membership::issue('AT-000001',$c,'2026-12-04')['country'];}$invalid=[];foreach(['ZZ','AA','UK','XX','sa',''] as $c){try{ATN_Community_Membership::issue('AT-000001',$c,'2026-12-04');$invalid[]='unexpected';}catch(InvalidArgumentException $e){$invalid[]=$e->getMessage();}}echo json_encode([$valid,$invalid]);");
 assert.deepEqual(x,[['SA','EG','SD','SO','DJ','KM','PS','GB'],Array(6).fill('invalid_membership_identity')]);
});

test('membership date bounds agree with storage and never produce a five-digit expiry',()=>{
 const out=run(initial+`
 $errors=[];foreach(['0000-01-01','0999-12-31','10000-01-01','2026-12-04 '.chr(0),'2027-02-29'] as $date){
 try{ATN_Community_Membership::anniversary($date);$errors[]='unexpected';}catch(InvalidArgumentException $e){$errors[]=$e->getMessage();}}
 foreach([fn()=>ATN_Community_Membership::issue('AT-000001','SA','9999-01-01'),fn()=>ATN_Community_Membership::renew($m,'9999-12-31',1)] as $f){
 try{$f();$errors[]='unexpected';}catch(DomainException $e){$errors[]=$e->getMessage();}}
 echo json_encode([$errors,ATN_Community_Membership::anniversary('1000-01-01'),ATN_Community_Membership::anniversary('9998-12-31')]);`);
 assert.deepEqual(out,[[...Array(5).fill('invalid_date'),...Array(2).fill('membership_date_out_of_range')],'1001-01-01','9999-12-31']);
});
test('renewal and level changes cannot exceed the browser-safe revision limit',()=>{
 const out=run(initial+`
 $max=9007199254740991;$m['revision']=$max-1;
 $a=ATN_Community_Membership::renew($m,'2027-11-04',$max-1);
 $b=ATN_Community_Membership::administrativeLevel($m,'contributor',$max-1);
 $m['revision']=$max;$errors=[];
 foreach([fn()=>ATN_Community_Membership::renew($m,'2027-11-04',$max),fn()=>ATN_Community_Membership::administrativeLevel($m,'contributor',$max)] as $f){
 try{$f();$errors[]='unexpected';}catch(DomainException $e){$errors[]=$e->getMessage();}}
 echo json_encode([$a['revision'],$b['revision'],$errors,ATN_Community_Membership::administrativeLevel($m,'reader',$max)['revision']]);`);
 assert.deepEqual(out,[Number.MAX_SAFE_INTEGER,Number.MAX_SAFE_INTEGER,Array(2).fill('membership_revision_out_of_range'),Number.MAX_SAFE_INTEGER]);
});


test('validity cannot certify or renew a membership before its first joining day',()=>{
 const [errors,first]=run(initial+`
 $errors=[];foreach([false,true] as $flag){$m['suspended']=$flag;
 foreach(['2026-12-05','2027-12-04','2028-01-01'] as $joined){$m['joined_on']=$joined;
 foreach([fn()=>ATN_Community_Membership::status($m,'2026-12-04'),fn()=>ATN_Community_Membership::renew($m,'2026-12-04',1)] as $f){
 try{$f();$errors[]='unexpected';}catch(RuntimeException $e){$errors[]=$e->getMessage();}}}}
 $m['joined_on']='2026-12-04';$m['suspended']=false;echo json_encode([$errors,ATN_Community_Membership::status($m,'2026-12-04')]);`);
 assert.deepEqual(errors,Array(12).fill('invalid_membership_record'));assert.equal(first,'active');
});


test('domain status and renewal fail closed for missing or malformed suspension flags',()=>{
 const [errors,states]=run(initial+`
 $errors=[];$states=[];
 foreach([null,0.0,1.0,'01','1.0','',2,[],'false','true','00',-1] as $flag){
  $m['suspended']=$flag;
  foreach(['2026-12-04','2027-11-04','2027-12-04'] as $date){
   foreach([fn()=>ATN_Community_Membership::status($m,$date),fn()=>ATN_Community_Membership::renew($m,$date,1)] as $f){
    try{$f();$errors[]='unexpected';}catch(RuntimeException $e){$errors[]=$e->getMessage();}
   }
  }
 }
 unset($m['suspended']);
 foreach([fn()=>ATN_Community_Membership::status($m,'2027-12-04'),fn()=>ATN_Community_Membership::renew($m,'2027-12-04',1)] as $f){
  try{$f();$errors[]='unexpected';}catch(RuntimeException $e){$errors[]=$e->getMessage();}
 }
 foreach([0,'0',false,1,'1',true] as $flag){
  $m['suspended']=$flag;
  foreach(['2026-12-04','2027-11-04','2027-12-04'] as $date){$states[]=ATN_Community_Membership::status($m,$date);}
 }
 echo json_encode([$errors,$states]);`);
 assert.deepEqual(errors,Array(74).fill('invalid_membership_record'));
 assert.deepEqual(states,[...Array(3).fill(['active','expiring','expired']).flat(),...Array(9).fill('suspended')]);
});

test('stored membership cannot certify or renew a shortened initial annual term',()=>{
 const [bad,good]=run(initial+`
 $bad=[];$good=[];
 foreach([['2026-12-04','2027-12-03'],['2026-12-04','2026-12-05'],['2024-02-29','2025-02-27'],['9999-01-01','9999-12-31']] as [$join,$expiry]){
  foreach([false,true] as $flag){
   $m['joined_on']=$join;$m['expires_on']=$expiry;$m['suspended']=$flag;
   foreach([fn()=>ATN_Community_Membership::status($m,$join),fn()=>ATN_Community_Membership::publicProjection($m,$join),fn()=>ATN_Community_Membership::renew($m,$expiry,1)] as $f){
    try{$f();$bad[]='unexpected';}catch(RuntimeException $e){$bad[]=$e->getMessage();}
   }
  }
 }
 foreach([['2026-12-04','2027-12-04'],['2026-12-04','2029-01-02'],['2024-02-29','2025-02-28'],['9998-12-31','9999-12-31']] as [$join,$expiry]){
  $m['joined_on']=$join;$m['expires_on']=$expiry;$m['suspended']=false;
  $good[]=ATN_Community_Membership::status($m,$join);
 }
 echo json_encode([$bad,$good]);`);
 assert.deepEqual(bad,Array(24).fill('invalid_membership_record'));
 assert.deepEqual(good,Array(4).fill('active'));
});
