/** Reject duplicate decoded object keys rather than silently using the last value.
 * JSON.parse first validates the grammar. The bounded input is then scanned
 * without recursion, with an independent key set for each object. */
export function parseUnambiguousJson(body:string,errorCode:string):unknown {
 const parsed:unknown=JSON.parse(body);
 const containers:Array<Set<string>|null>=[];
 const tokens=/"(?:\\[\s\S]|[^"\\])*"|[{}\[\]]/gu;
 const colon=/[\t\n\r ]*:/y;
 for(const match of body.matchAll(tokens)){
  const token=match[0];
  if(token==='{')containers.push(new Set());
  else if(token==='[')containers.push(null);
  else if(token==='}'||token===']')containers.pop();
  else {
   const keys=containers[containers.length-1];
   if(!keys)continue;
   colon.lastIndex=match.index!+token.length;
   if(!colon.test(body))continue;
   const key=JSON.parse(token) as string;
   if(keys.has(key))throw new Error(errorCode);
   keys.add(key);
  }
 }
 return parsed;
}

