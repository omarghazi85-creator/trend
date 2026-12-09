import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';

const php=readFileSync(new URL('../atn-lightview.php',import.meta.url),'utf8');
function extract(name:string){
  const source=php.match(new RegExp('function '+name+'\\(\\) \\{[\\s\\S]*?\\n\\}'))?.[0];
  assert.ok(source,name);return source;
}
const key=extract('atn_lightview_archive_focus_key');
const destination=extract('atn_lightview_focused_random_post_destination');
const action=extract('atn_lightview_protect_focused_random_post');
const url='https://arabiatrend.com/trend-archive/ae-search-2026-11-01?atn_item=25f09400d04026d9';
const good={atn_item:'25f09400d04026d9','random-post':'1'};
const stub='function atn_lightview_archive_focus_metadata(){global $item;return $item;}\n';
test('conflicting random-post query only canonicalizes a resolved saved topic',t=>{
  if(spawnSync('php',['-v']).error){t.skip('PHP CLI unavailable');return;}
  const item={url};
  const cases=[
    ['GET',good,item,url],['HEAD',good,item,url],
    ['POST',good,item,''],['GET',{'random-post':'1'},item,''],
    ['GET',{atn_item:good.atn_item},item,''],
    ['GET',{...good,preview:'true'},item,''],
    ['GET',{...good,'random-post':['1']},item,''],
    ['GET',{...good,'random-post':'0'},item,''],
    ['GET',{...good,atn_item:'invalid'},item,''],
    ['GET',{...good,atn_item:[good.atn_item]},item,''],
    ['GET',good,null,''],['',good,item,''],
  ];
  const script=stub+key+'\n'+destination+
    '\n$results=[];foreach(json_decode(stream_get_contents(STDIN),true) as $c){[$method,$_GET,$item,$expected]=$c;$_SERVER["REQUEST_METHOD"]=$method;$results[]=atn_lightview_focused_random_post_destination();}echo json_encode($results);';
  const result=spawnSync('php',['-r',script],{input:JSON.stringify(cases),encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
  assert.deepEqual(JSON.parse(result.stdout),cases.map(c=>c[3]));
});
test('early template action redirects only resolved conflicts and does not fall through',t=>{
  assert.match(php,/add_action\('template_redirect', 'atn_lightview_protect_focused_random_post', -100\)/);
  if(spawnSync('php',['-v']).error){t.skip('PHP CLI unavailable');return;}
  const script=stub+key+'\n'+destination+'\n'+action+
    '\nfunction nocache_headers(){echo "nocache|";}function wp_safe_redirect($url,$status,$by){echo $status."|".$by."|".$url;return true;}'+
    '[$_GET,$item]=json_decode(stream_get_contents(STDIN),true);$_SERVER["REQUEST_METHOD"]="GET";atn_lightview_protect_focused_random_post();echo "untouched";';
  const valid=spawnSync('php',['-r',script],{input:JSON.stringify([good,{url}]),encoding:'utf8'});
  assert.equal(valid.status,0,valid.stderr);assert.equal(valid.stdout,'nocache|302|ArabiaTrend|'+url);
  const unresolved=spawnSync('php',['-r',script],{input:JSON.stringify([good,null]),encoding:'utf8'});
  assert.equal(unresolved.status,0,unresolved.stderr);assert.equal(unresolved.stdout,'untouched');
  const ordinary=spawnSync('php',['-r',script],{input:JSON.stringify([{'random-post':'1'},{url}]),encoding:'utf8'});
  assert.equal(ordinary.status,0,ordinary.stderr);assert.equal(ordinary.stdout,'untouched');
});
