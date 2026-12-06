import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {countryCodes,validCountry} from '../community/countries.mjs';

test('browser and PHP admit precisely the same 249 assigned country codes',()=>{
 const file=fileURLToPath(new URL('../community/membership.php',import.meta.url));
 const result=spawnSync('php',['-r','require $argv[1]; $out=[]; for($a=65;$a<=90;$a++)for($b=65;$b<=90;$b++){ $c=chr($a).chr($b);if(ATN_Community_Membership::validCountry($c))$out[]=$c;}echo json_encode($out);',file],{encoding:'utf8'});
 assert.ifError(result.error);assert.equal(result.status,0,result.stderr);
 assert.equal(countryCodes.length,249);assert.equal(new Set(countryCodes).size,249);
 assert.deepEqual(countryCodes,JSON.parse(result.stdout));assert.ok(Object.isFrozen(countryCodes));
 for(const code of countryCodes)assert.equal(validCountry(code),true);
 for(const code of ['ZZ','EU','XK','AA','UK','sa','SA\\n',null,{},42])assert.equal(validCountry(code),false);
});
