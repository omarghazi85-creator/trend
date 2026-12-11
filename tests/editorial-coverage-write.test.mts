import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const file=fileURLToPath(new URL('../editorial/coverage-write.php',import.meta.url));
const root='https://arabiatrend.com';
const fixture=String.raw`
class WP_Post {public $ID=10,$post_name='sd-search-2026-12-06',$post_type='page',$post_status='publish',$post_password='',$post_content='saved',$post_title='الأرشيف';}
function is_user_logged_in(){global $x;return !($x['deny']??false);}
function wp_get_session_token(){return 'session';}
function current_user_can($cap,...$args){global $x;return !($x['no_cap']??false);}
function wp_verify_nonce($n,$action){return $n===$action?1:false;}
function get_post($id){global $x;$p=new WP_Post();$p->ID=$id;if($id!==10){$p->post_type='post';$p->post_title=$id===123?'تقرير أول':'تقرير ثان';if($x['draft']??false)$p->post_status='draft';}return $p;}
function get_permalink($p){return $p->ID===10?'https://arabiatrend.com/trend-archive/sd-search-2026-12-06/':'https://arabiatrend.com/archives/'.$p->ID;}
function atn_lightview_archive_focus_post($p){return $p instanceof WP_Post && $p->ID===10;}
function atn_lightview_archive_title_allowed($s){return trim($s)!=='';}
function atn_lightview_archive_focus_cards($s){return [str_repeat('a',16)=>['name'=>'الأسواق']];}
function wp_cache_delete($id,$group){global $cache;$cache[]=[$id,$group];}
class DB {
 public $posts='wp_posts',$postmeta='wp_postmeta',$last_error='',$events=[];
 function prepare($sql,...$args){return json_encode([$sql,$args]);}
 function get_results($p,$mode){global $x;[$sql,$args]=json_decode($p,true);$this->events[]=$sql;
  if(strpos($sql,'SELECT ID')===0){
   if($args[0]===10)return ($x['stale_page']??false)?[]:[['ID'=>10]];
   if(strpos($sql,"post_status = 'publish'")===false || strpos($sql,"post_password = ''")===false ||
      strpos($sql,'BINARY post_title = BINARY %s')===false || strpos($sql,'BINARY post_name = BINARY %s')===false ||
      strpos($sql,'SHA2(post_content, 256) = %s')===false || strpos($sql,'FOR UPDATE')===false ||
      $args!==[$args[0],$args[0]===123?'تقرير أول':'تقرير ثان','sd-search-2026-12-06',hash('sha256','saved')]) {
     throw new RuntimeException('invalid_article_lock');
   }
   return ($x['stale_article_id']??0)===$args[0]?[]:[['ID'=>$args[0]]];
  }
  if(strpos($sql,'SELECT meta_id, CASE WHEN OCTET_LENGTH(meta_value) <= %d AND BINARY meta_key = BINARY %s THEN meta_value ELSE NULL END AS meta_value')!==0 ||
     strpos($sql,'LIMIT 2 FOR UPDATE')===false || $args!==[262144,'_atn_reviewed_coverage_v1',10,'_atn_reviewed_coverage_v1']) {
   throw new RuntimeException('unbounded_metadata_lock');
  }
  return array_map(static function($row){
   if(is_string($row['meta_value']) && strlen($row['meta_value'])>262144)$row['meta_value']=null;
   return $row;
  },$x['rows']);
 }
 function query($q){global $x;$p=json_decode($q,true);$sql=is_array($p)?$p[0]:$q;$this->events[]=$sql;
  if(strpos($sql,'INSERT')===0||strpos($sql,'UPDATE')===0)return ($x['write_fail']??false)?0:1;
  return 0;
 }
}
$x=json_decode(stream_get_contents(STDIN),true);$cache=[];$db=new DB();
$w=new ATN_Reviewed_Coverage_Write($db);
try{
 $review=($x['missing_review']??false)?null:ATN_Reviewed_Coverage_Write::reviewFingerprint(10,$x['page'],$x['expected'],$x['next']);
 if($x['stale_review']??false)$review=str_repeat('a',64);
 $nonce=ATN_Reviewed_Coverage_Write::nonceAction(10,$x['expected'],$x['next'],$review);
 $out=$w->save('POST',10,$x['page'],$x['expected'],$x['next'],($x['bad_nonce']??false)?'bad':$nonce,$review);
}
catch(Throwable $e){$out=$e->getMessage();}
echo json_encode([$out,$db->events,$cache]);
`;
const page=root+'/trend-archive/sd-search-2026-12-06/';
const block={detailUrl:page+'?atn_item='+'a'.repeat(16),detailTitle:'الأسواق',country:'sd',articles:[{url:root+'/archives/123',title:'تقرير أول'}]};
const snapshot=(blocks:unknown[])=>JSON.stringify({version:1,scope:'offline_reviewed_coverage_only',blocks});
const old=snapshot([block]);
const next=snapshot([{...block,articles:[...block.articles,{url:root+'/archives/124',title:'تقرير ثان'}]}]);
function run(overrides:Record<string,unknown>={}){
 const input={page,expected:old,next,rows:[{meta_id:9,meta_value:old}],...overrides};
 const r=spawnSync('php',['-r','require $argv[1]; '+fixture,file],{input:JSON.stringify(input),encoding:'utf8'});
 assert.ifError(r.error);assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);
}
test('reviewed initial insert and additive update execute transaction and invalidate only page meta cache',()=>{
 for(const data of [{expected:null,rows:[]},{}]){
  const [status,events,cache]=run(data);
  assert.equal(status,'saved');assert.equal(events[0],'START TRANSACTION');assert.equal(events.at(-1),'COMMIT');
  assert.match(events[1],/FOR UPDATE/);assert.match(events[2],/FOR UPDATE/);
  const articleLocks=events.filter((s:string)=>s.includes('SHA2(post_content, 256)'));
  assert.equal(articleLocks.length,data.expected===null?2:1);
  assert.match(events.at(-2),data.expected===null?/^INSERT/:/^UPDATE/);
  assert.deepEqual(cache,[[10,'post_meta']]);
 }
});
test('missing authority, nonce, destructive edits or unpublished article never touch storage',()=>{
 for(const [data,reason] of [[{deny:true},'editor_required'],[{no_cap:true},'editor_required'],[{bad_nonce:true},'invalid_review'],[{next:snapshot([])},'non_additive_snapshot'],[{draft:true},'stale_article']] as const){
  assert.deepEqual(run(data),[reason,[],[]]);
 }
});
test('stale bytes, duplicate metadata, missing archive and unsuccessful writes roll back',()=>{
 for(const [data,reason] of [[{rows:[{meta_id:9,meta_value:old+' '}]},'stale_metadata'],[{rows:[{meta_id:9,meta_value:old},{meta_id:10,meta_value:old}]},'stale_metadata'],[{stale_page:true},'stale_archive_item'],[{write_fail:true},'stale_metadata'],[{expected:null},'stale_metadata']] as const){
  const [status,events,cache]=run(data);assert.equal(status,reason);assert.equal(events.at(-1),'ROLLBACK');assert.deepEqual(cache,[]);
 }
});
test('locked metadata read enforces byte limit and never treats oversized or NULL rows as absent',()=>{
 const atLimit=old+' '.repeat(262144-Buffer.byteLength(old,'utf8'));
 assert.equal(Buffer.byteLength(atLimit,'utf8'),262144);
 const [saved,events,cache]=run({expected:atLimit,rows:[{meta_id:9,meta_value:atLimit}]});
 assert.equal(saved,'saved');
 assert.ok(events.some((s:string)=>s.includes('OCTET_LENGTH(meta_value)')));
 assert.deepEqual(cache,[[10,'post_meta']]);
 for(const meta_value of [atLimit+' ', 'ع'.repeat(131073), null]){
  for(const expected of [old,null]){
   const [status,steps,invalidated]=run({expected,rows:[{meta_id:9,meta_value}]});
   assert.equal(status,'stale_metadata');
   assert.equal(steps.at(-1),'ROLLBACK');
   assert.ok(!steps.some((s:string)=>/^(INSERT|UPDATE)/.test(s)));
   assert.deepEqual(invalidated,[]);
  }
 }
});
test('unchanged snapshot makes no writes',()=>assert.deepEqual(run({next:old}),['unchanged',[],[]]));

test('concurrent article change after the initial WordPress read aborts before metadata writes',()=>{
 for(const data of [{stale_article_id:124},{expected:null,rows:[],stale_article_id:123}]){
  const [status,events,cache]=run(data);
  assert.equal(status,'stale_article');
  assert.equal(events.at(-1),'ROLLBACK');
  assert.ok(events.some((s:string)=>s.includes('SHA2(post_content, 256)')));
  assert.ok(!events.some((s:string)=>/^(INSERT|UPDATE|SELECT meta_id)/.test(s)));
  assert.deepEqual(cache,[]);
 }
});

test('writer cannot bypass content review with a valid legacy nonce or a signed stale fingerprint',()=>{
 assert.deepEqual(run({missing_review:true}),['invalid_review',[],[]]);
 assert.deepEqual(run({stale_review:true}),['stale_article',[],[]]);
 assert.deepEqual(run({next:old,missing_review:true}),['invalid_review',[],[]]);
});


test('PHP writer rejects control characters in prior and incoming labels before storage',()=>{
 const cases=[];
 for(const country of ['sa','eg','sd','so','dj','km']){
  const page=root+'/trend-archive/'+country+'-search-2026-12-06/';
  const valid={...block,country,detailUrl:page+'?atn_item='+'a'.repeat(16)};
  const good=snapshot([valid]);
  for(const char of ['\u0000','\t','\n','\r','\u007f','\u0085','\u202a','\u202b','\u202c','\u202d','\u202e']){
   for(const bad of [{...valid,detailTitle:'الأسواق'+char+' المحلية'},
    {...valid,articles:[{...valid.articles[0],title:'تقرير'+char+' عن الأسواق'}]}]){
    cases.push({page,prior:null,next:snapshot([bad]),expected:'invalid_snapshot'});
    cases.push({page,prior:snapshot([bad]),next:good,expected:'invalid_snapshot'});
   }
  }
  for(const title of ['الأسواق المحلية','Économie locale ٢٠٢٦','الأسواق\u200f المحلية']){
   const clean=snapshot([{...valid,detailTitle:title,articles:[{...valid.articles[0],title}]}]);
   cases.push({page,prior:null,next:clean,expected:1});
  }
 }
 const code=String.raw`
 function atn_lightview_archive_title_allowed($s){return trim($s)!=='';}
 $cases=json_decode(stream_get_contents(STDIN),true,32,JSON_THROW_ON_ERROR);
 $results=[];
 foreach($cases as $c){
  try{$results[]=ATN_Reviewed_Coverage_Write::reviewPreview($c['page'],$c['prior'],$c['next'])['count'];}
  catch(Throwable $e){$results[]=$e->getMessage();}
 }
 echo json_encode($results);
 `;
 const r=spawnSync('php',['-r','require $argv[1]; '+code,file],{input:JSON.stringify(cases),encoding:'utf8'});
 assert.ifError(r.error);assert.equal(r.status,0,r.stderr);
 assert.deepEqual(JSON.parse(r.stdout),cases.map(c=>c.expected));
});
