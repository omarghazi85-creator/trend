import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
const php=readFileSync(new URL('../atn-lightview.php',import.meta.url),'utf8');

test('focused schema removes only references to discarded archive lists in all six countries',t=>{
 const fn=php.match(/function atn_lightview_archive_focus_schema\(\$data\) \{[\s\S]*?\n\}/)?.[0];
 assert.ok(fn);
 const script=fn+String.raw`
 $focus=null;
 function atn_lightview_archive_focus_metadata(){global $focus;return $focus;}
 $checks=array();
 foreach(array('sa','eg','sd','so','dj','km') as $country){
  $base='https://arabiatrend.com/trend-archive/'.$country.'-search-2026-11-29/';
  $id=$base.'#list';$other=array('@id'=>$base.'#article');$url=$base.'?atn_item=fixture';
  $list=array('@type'=>'ItemList','@id'=>$id);
  $page=array('@type'=>array('WebPage'),'@id'=>$base.'#webpage','mainEntity'=>array('@id'=>$id));
  $org=array('@type'=>'Organization','@id'=>'https://arabiatrend.com/#organization');
  $focus=null;$g=array('page'=>$page,'list'=>$list,'org'=>$org);
  $checks[$country.' parent']=atn_lightview_archive_focus_schema($g)===$g;
  $focus=array('name'=>'عنوان','description'=>'وصف','url'=>$url);
  $r=atn_lightview_archive_focus_schema($g);
  $checks[$country.' direct']=!isset($r['page']['mainEntity'])&&!isset($r['list']);
  $checks[$country.' canonical']=$r['page']['@id']===$url.'#webpage'&&$r['page']['url']===$url&&$r['org']===$org;
  $g['page']['mainEntity']=array(array('@id'=>$id),$other);$r=atn_lightview_archive_focus_schema($g);
  $checks[$country.' mixed']=$r['page']['mainEntity']===array($other);
  $g['page']['mainEntity']=$other;$r=atn_lightview_archive_focus_schema($g);
  $checks[$country.' unrelated']=$r['page']['mainEntity']===$other;
  $g['page']['mainEntity']=$id;$r=atn_lightview_archive_focus_schema($g);
  $checks[$country.' scalar']=!isset($r['page']['mainEntity']);
  $g['page']['mainEntity']=array(array('@id'=>$id));$r=atn_lightview_archive_focus_schema($g);
  $checks[$country.' list only']=!isset($r['page']['mainEntity']);
 }
 echo json_encode($checks);
 `;
 const result=spawnSync('php',['-r',script],{encoding:'utf8'});
 if(result.error && (result.error as NodeJS.ErrnoException).code==='ENOENT'){t.skip('PHP unavailable');return;}
 assert.equal(result.status,0,result.stderr);
 const checks=JSON.parse(result.stdout);
 assert.equal(Object.keys(checks).length,42);
 for(const [name,ok] of Object.entries(checks))assert.equal(ok,true,name);
});

test('focused schema updates exact page node references without changing unrelated IDs',t=>{
 const fn=php.match(/function atn_lightview_archive_focus_schema\(\$data\) \{[\s\S]*?\n\}/)?.[0];
 assert.ok(fn);
 const script=fn+String.raw`
 $focus=null;
 function atn_lightview_archive_focus_metadata(){global $focus;return $focus;}
 $checks=array();
 foreach(array('sa','eg','sd','so','dj','km') as $country){
  $base='https://arabiatrend.com/trend-archive/'.$country.'-search-2026-11-29/';
  $old=$base.'#webpage';$url=$base.'?atn_item=fixture';$new=$url.'#webpage';
  $other='https://arabiatrend.com/#website';$custom=$base.'#custom';$list=$base.'#list';
  $g=array('article'=>array('@type'=>'Article','mainEntityOfPage'=>array('@id'=>$old),'subjectOf'=>array(array('@id'=>$old),array('@id'=>$other)), 'description'=>$old),'page'=>array('@type'=>'WebPage','@id'=>$old,'mainEntity'=>array('@id'=>$list)),'list'=>array('@type'=>'ItemList','@id'=>$list),'website'=>array('@type'=>'WebSite','@id'=>$other),'custom'=>array('@type'=>'Thing','@id'=>$custom,'url'=>$base));
  $focus=null;$checks[$country.' archive']=atn_lightview_archive_focus_schema($g)===$g;
  $focus=array('name'=>'عنوان','description'=>'وصف','url'=>$url);$r=atn_lightview_archive_focus_schema($g);
  $checks[$country.' page']=$r['page']['@id']===$new&&$r['page']['url']===$url;
  $checks[$country.' direct']=$r['article']['mainEntityOfPage']['@id']===$new;
  $checks[$country.' nested']=$r['article']['subjectOf'][0]['@id']===$new;
  $checks[$country.' unrelated']=$r['article']['subjectOf'][1]['@id']===$other&&$r['website']===$g['website'];
  $checks[$country.' literal']=$r['article']['description']===$old;
  $checks[$country.' custom']=$r['custom']===$g['custom'];
  $checks[$country.' removed']=!isset($r['list'])&&!isset($r['page']['mainEntity']);
  $checks[$country.' idempotent']=atn_lightview_archive_focus_schema($r)===$r;
 }
 echo json_encode($checks);
 `;
 const result=spawnSync('php',['-r',script],{encoding:'utf8'});
 if(result.error && (result.error as NodeJS.ErrnoException).code==='ENOENT'){t.skip('PHP unavailable');return;}
 assert.equal(result.status,0,result.stderr);
 const checks=JSON.parse(result.stdout);
 assert.equal(Object.keys(checks).length,54);
 for(const [name,ok] of Object.entries(checks))assert.equal(ok,true,name);
});

test('focused schema preserves unrelated WebPage nodes and their references',t=>{
 const fn=php.match(/function atn_lightview_archive_focus_schema\(\$data\) \{[\s\S]*?\n\}/)?.[0];
 assert.ok(fn);
 const script=fn+String.raw`
 $focus=null;
 function atn_lightview_archive_focus_metadata(){global $focus;return $focus;}
 $checks=array();
 foreach(array('sa','eg','sd','so','dj','km') as $country){
  $base='https://arabiatrend.com/trend-archive/'.$country.'-search-2026-11-29/';
  $url=$base.'?atn_item=fixture';$old=$base.'#webpage';$new=$url.'#webpage';
  $foreign='https://arabiatrend.com/other/#webpage';
  $g=array('page'=>array('@type'=>'WebPage','@id'=>$old,'mainEntity'=>array('@id'=>$base.'#list')),'list'=>array('@type'=>'ItemList','@id'=>$base.'#list'),'foreign'=>array('@type'=>'WebPage','@id'=>$foreign,'url'=>'https://arabiatrend.com/other/','name'=>'Original','description'=>'Original desc'),'ref'=>array('@type'=>'Thing','subjectOf'=>array(array('@id'=>$old),array('@id'=>$foreign))));
  $focus=null;$checks[$country.' parent']=atn_lightview_archive_focus_schema($g)===$g;
  $focus=array('name'=>'عنوان','description'=>'وصف','url'=>$url);$r=atn_lightview_archive_focus_schema($g);
  $checks[$country.' focused']=$r['page']['@id']===$new&&$r['page']['url']===$url;
  $checks[$country.' foreign']=$r['foreign']===$g['foreign'];
  $checks[$country.' references']=$r['ref']['subjectOf']===array(array('@id'=>$new),array('@id'=>$foreign));
  $checks[$country.' list']=!isset($r['list'])&&!isset($r['page']['mainEntity']);
  $checks[$country.' idempotent']=atn_lightview_archive_focus_schema($r)===$r;
  $g['page']=array('@type'=>'WebPage','url'=>$base,'@id'=>$base.'#custom');$r=atn_lightview_archive_focus_schema($g);
  $checks[$country.' custom']=$r['page']['@id']===$base.'#custom'&&$r['page']['url']===$url;
  $g['page']=array('@type'=>'WebPage','url'=>$base);$r=atn_lightview_archive_focus_schema($g);
  $checks[$country.' url only']=$r['page']['url']===$url;
 }
 echo json_encode($checks);
 `;
 const result=spawnSync('php',['-r',script],{encoding:'utf8'});
 if(result.error && (result.error as NodeJS.ErrnoException).code==='ENOENT'){t.skip('PHP unavailable');return;}
 assert.equal(result.status,0,result.stderr);
 const checks=JSON.parse(result.stdout);
 assert.equal(Object.keys(checks).length,48);
 for(const [name,ok] of Object.entries(checks))assert.equal(ok,true,name);
});


test('focused schema removes only archive-owned ItemList nodes',t=>{
 const fn=php.match(/function atn_lightview_archive_focus_schema\(\$data\) \{[\s\S]*?\n\}/)?.[0];
 assert.ok(fn);
 const script=fn+String.raw`
$focus=null;
function atn_lightview_archive_focus_metadata(){global $focus;return $focus;}
$checks=array();
foreach(array('sa','eg','sd','so','dj','km') as $country){
 $base='https://arabiatrend.com/trend-archive/'.$country.'-search-2026-11-29/';
 $url=$base.'?atn_item=fixture';$old=$base.'#webpage';$new=$url.'#webpage';
 $id=$base.'#list';$foreign='https://arabiatrend.com/other/#list';
 $g=array('page'=>array('@type'=>'WebPage','@id'=>$old,'mainEntity'=>array(array('@id'=>$id),array('@id'=>$foreign))),'list'=>array('@type'=>'ItemList','@id'=>$id),'foreign'=>array('@type'=>'ItemList','@id'=>$foreign),'otherpage'=>array('@type'=>'WebPage','@id'=>'https://arabiatrend.com/other/#webpage','mainEntity'=>array('@id'=>$foreign)),'unknown'=>array('@type'=>'ItemList','name'=>'Unknown'),'byurl'=>array('@type'=>'ItemList','url'=>$base),'contradictory'=>array('@type'=>'ItemList','@id'=>$base.'#other','url'=>'https://arabiatrend.com/other/'));
 $focus=null;$checks[$country.' parent']=atn_lightview_archive_focus_schema($g)===$g;
 $focus=array('name'=>'عنوان','description'=>'وصف','url'=>$url);$r=atn_lightview_archive_focus_schema($g);
 $checks[$country.' removed']=!isset($r['list'])&&!isset($r['byurl']);
 $checks[$country.' foreign']=($r['foreign']??null)===$g['foreign'];
 $checks[$country.' ref']=($r['page']['mainEntity']??null)===array(array('@id'=>$foreign));
 $checks[$country.' foreign page']=$r['otherpage']===$g['otherpage'];
 $checks[$country.' unknown']=($r['unknown']??null)===$g['unknown'];
 $checks[$country.' conflicting']=($r['contradictory']??null)===$g['contradictory'];
 $checks[$country.' canonical']=$r['page']['@id']===$new&&$r['page']['url']===$url;
 $checks[$country.' stable']=atn_lightview_archive_focus_schema($r)===$r;
 $g['page']['mainEntity']=array('@id'=>$foreign);$r=atn_lightview_archive_focus_schema($g);
 $checks[$country.' direct foreign']=($r['page']['mainEntity']??null)===$g['page']['mainEntity'];
 $g['page']['mainEntity']=array('@id'=>$id);$r=atn_lightview_archive_focus_schema($g);
 $checks[$country.' direct own']=!isset($r['page']['mainEntity']);
 $g['page']['mainEntity']=$id;$r=atn_lightview_archive_focus_schema($g);
 $checks[$country.' scalar own']=!isset($r['page']['mainEntity']);
}
echo json_encode($checks);
 `;
 const result=spawnSync('php',['-r',script],{encoding:'utf8'});
 if(result.error && (result.error as NodeJS.ErrnoException).code==='ENOENT'){t.skip('PHP unavailable');return;}
 assert.equal(result.status,0,result.stderr);
 const checks=JSON.parse(result.stdout);
 assert.equal(Object.keys(checks).length,72);
 for(const [name,ok] of Object.entries(checks))assert.equal(ok,true,name);
});
