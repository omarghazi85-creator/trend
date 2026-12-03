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
