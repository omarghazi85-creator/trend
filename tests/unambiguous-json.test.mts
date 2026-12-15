import test from 'node:test';
import assert from 'node:assert/strict';
import {parseUnambiguousJson} from '../src/unambiguous-json.mts';

for(const country of ['sa','eg','sd','so','dj','km']){
 test('malformed raw or editorial JSON uses only its public error code: '+country,()=>{
  const marker='private-feed-marker-'+country;
  for(const raw of ['{"country":"'+country+'","rows":'+marker+'}',
   '{"country":"'+country+'","rows":["'+marker+'"],}',
   '{"country":"'+country+'","rows":["'+marker+'"',
   '{"country":"'+country+'","co\\u0075ntry":"zz"}']){
   for(const code of ['invalid_batch','invalid_raw_batch','invalid_editorial_evidence']){
    assert.throws(()=>parseUnambiguousJson(raw,code),error=>
     error instanceof Error&&error.message===code&&!error.message.includes(marker));
   }
  }
 });
 test('valid independent object keys and Arabic labels are retained: '+country,()=>{
  const value={country,rows:[{title:'أخبار الأسواق'},{title:'أخبار الاقتصاد'}],note:'"title":'};
  assert.deepEqual(parseUnambiguousJson(JSON.stringify(value),'invalid_batch'),value);
 });
}
