/** Read one reviewed JSON sample from stdin. No writes, network or publication.
 * Default: full audit snapshot. --wordpress-pages: bounded page-local metadata
 * candidates, for a separate authorized editorial review and import.
 */
import {buildEditorialCoverageSnapshot} from '../src/editorial-coverage-snapshot.mts';
import {planWordPressCoverageMerge,preflightWordPressCoverageMerge} from '../src/editorial-coverage-merge.mts';
import {Readable} from 'node:stream';
import {readBoundedJsonStream} from '../src/bounded-json.mts';

function wordpressPages(snapshot:ReturnType<typeof buildEditorialCoverageSnapshot>){
 type Block=Omit<(typeof snapshot.blocks)[number],'html'>;
 const pages=new Map<string,Block[]>();
 let unsupportedDetails=0;
 for(const {html,...block} of snapshot.blocks){
  // Only the archive focus view currently consumes this metadata. Never
  // invent a WordPress page for native or standalone topic detail routes.
  const match=/^(https:\/\/arabiatrend\.com\/trend-archive\/[a-z]{2}-(?:search|music|week)-[a-z0-9]+(?:-[a-z0-9]+)*)(\/?)[?]atn_item=[a-f0-9]{16}$/u.exec(block.detailUrl);
  if(!match){unsupportedDetails++;continue;}
  // Group aliases of the same parent page without changing exact detail URLs.
  const pageUrl=match[1]+'/';
  const blocks=pages.get(pageUrl)??[];
  blocks.push(block);
  pages.set(pageUrl,blocks);
 }
 return {version:1,scope:'offline_wordpress_coverage_candidates_only',unsupportedDetails,
  pages:[...pages].map(([pageUrl,blocks])=>{
   const metaValue=JSON.stringify({version:snapshot.version,scope:snapshot.scope,blocks});
   // Match the PHP consumer's byte limit, not JavaScript character count.
   if(Buffer.byteLength(metaValue,'utf8')>262144)throw new Error('wordpress_coverage_size_limit');
   return {pageUrl,metaKey:'_atn_reviewed_coverage_v1',metaValue};
  })};
}
try{
 const args=process.argv.slice(2);
 if(args.length>1||(args.length===1&&!['--wordpress-pages','--wordpress-merge','--wordpress-preflight'].includes(args[0])))throw new Error('invalid_editorial_evidence');
 const input=await readBoundedJsonStream(Readable.toWeb(process.stdin) as ReadableStream<Uint8Array>,null,1_500_000,undefined,false,true);
 const snapshot=buildEditorialCoverageSnapshot(input);
 if(args[0]==='--wordpress-merge'||args[0]==='--wordpress-preflight'){
  const candidate=wordpressPages(snapshot);
  if(candidate.unsupportedDetails)throw new Error('unsupported_wordpress_detail');
  const {currentPages,reviewedPlan}=input as {currentPages?:unknown;reviewedPlan?:unknown};
  const plan=args[0]==='--wordpress-preflight'
   ?preflightWordPressCoverageMerge(candidate.pages,currentPages,reviewedPlan)
   :planWordPressCoverageMerge(candidate.pages,currentPages);
  console.log(JSON.stringify(plan));
 }else console.log(JSON.stringify(args.length?wordpressPages(snapshot):snapshot));
}catch{
 console.error(JSON.stringify({error:'editorial_coverage_snapshot_rejected'}));
 process.exitCode=1;
}
