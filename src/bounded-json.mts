import {parseUnambiguousJson} from './unambiguous-json.mts';
/** Bound JSON streams by UTF-8 bytes before parsing or allocating strings.
 * Shared by authenticated preview requests and the read-only archive transport.
 * Reject ambiguous decoded keys by default on both request and response paths.
 */
export async function readBoundedJsonStream(body:ReadableStream<Uint8Array>|null,declared:string|null,maxBytes:number,signal?:AbortSignal,requireDeclaredMatch=false,rejectDuplicateKeys=true):Promise<unknown>{
 if(declared!==null&&(!/^\d+$/.test(declared)||Number(declared)>maxBytes)){
  // Request cancellation but never wait for an uncooperative upstream.
  if(body)void body.cancel('payload_too_large').catch(()=>{});
  throw new Error('payload_too_large');
 }
 if(!body)throw new Error('invalid_json');
 const reader=body.getReader();
 const onAbort=()=>{void reader.cancel('invalid_json').catch(()=>{});};
 signal?.addEventListener('abort',onAbort,{once:true});
 // Store bytes immediately in a geometrically growing buffer rather than
 // retaining a separate allocation/view for every upstream chunk. Empty
 // chunks do not consume storage; capacity never exceeds the byte limit.
 let bytes=new Uint8Array(0);
 let size=0;
 let reads=0;
 try{
  if(signal?.aborted){onAbort();throw new Error('invalid_json');}
  while(true){
   // Ready tiny/empty chunks can keep the microtask queue busy indefinitely.
   // Yield before reading the next chunk so abort timers can run without
   // retaining a borrowed upstream view across a task boundary.
   if(signal&&++reads%1024===0){
    await new Promise<void>(resolve=>setTimeout(resolve,0));
    if(signal.aborted)throw new Error('invalid_json');
   }
   const {done,value}=await reader.read();
   // Cancellation closes a pending read even when upstream cancellation
   // never settles. Do not parse a complete-looking prefix after abort.
   if(signal?.aborted)throw new Error('invalid_json');
   if(done)break;
   if(!value||value.byteLength===0)continue;
   const nextSize=size+value.byteLength;
   if(nextSize>maxBytes){
    // Cancellation may reject or remain pending; preserve the size-limit error.
    void reader.cancel('payload_too_large').catch(()=>{});
    throw new Error('payload_too_large');
   }
   if(requireDeclaredMatch&&declared!==null&&nextSize>Number(declared)){
    void reader.cancel('invalid_json').catch(()=>{});
    throw new Error('invalid_json');
   }
   if(nextSize>bytes.length){
    const grown=new Uint8Array(Math.min(maxBytes,Math.max(4096,bytes.length*2,nextSize)));
    grown.set(bytes.subarray(0,size));
    bytes=grown;
   }
   bytes.set(value,size);
   size=nextSize;
  }
 }finally{
  signal?.removeEventListener('abort',onAbort);
  reader.releaseLock();
 }
 // Compare only identity-encoded bodies; Fetch exposes decoded bytes for compression.
 if(requireDeclaredMatch&&declared!==null&&size!==Number(declared))throw new Error('invalid_json');
 try{
  const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,size));
  return rejectDuplicateKeys?parseUnambiguousJson(text,'invalid_json'):JSON.parse(text);
 }
 catch{throw new Error('invalid_json');}
}

/** Preserve the existing authenticated preview-request API. */
export async function readBoundedJson(request:Request,maxBytes:number):Promise<unknown>{
 // Bound authenticated request-body reads as well as their byte size.
 const signal=AbortSignal.any([request.signal,AbortSignal.timeout(8000)]);
 // Identity request bodies must match their declared byte count before any
 // preview or draft lookup can proceed. Preserve compressed-body semantics.
 const encoding=request.headers.get('content-encoding')?.trim().toLowerCase();
 // Reject partial or unsupported representations before any draft lookup.
 if(request.headers.has('content-range')||(encoding!==undefined&&!['identity','gzip','x-gzip','deflate','br'].includes(encoding))){
  void request.body?.cancel('invalid_json').catch(()=>{});
  throw new Error('invalid_json');
 }
 const identity=encoding===undefined||encoding==='identity';
 return readBoundedJsonStream(request.body,request.headers.get('content-length'),maxBytes,signal,identity);
}
