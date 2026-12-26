import http from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createProxyServer } from "../dist/proxy.js";
import { createSqliteStore } from "../dist/store.js";

const durationMs = Number(process.env.AGENTGUARD_SOAK_MS ?? 600000);
const concurrency = Number(process.env.AGENTGUARD_SOAK_CONCURRENCY ?? 8);
const dir = await mkdtemp(join(tmpdir(), "agentguard-soak-"));
const upstream = http.createServer((req,res)=>{req.resume();res.setHeader("content-type","application/json");res.end('{"ok":true}');});
await new Promise(resolve=>upstream.listen(0,"127.0.0.1",resolve));
const upstreamPort = upstream.address().port;
const store = createSqliteStore(join(dir,"soak.db"));
const proxy = createProxyServer({mode:"enforce",targetUrl:`http://127.0.0.1:${upstreamPort}`,listenPort:0,listenHost:"127.0.0.1",defaultPolicy:"allow",inspectionToken:"soak-inspection-token",routes:[],mcp:{enabled:true},dbPath:join(dir,"soak.db"),windowSec:60,maxSimilarCalls:100000,similarityThreshold:0.99,writeDedupWindowSec:60,upstreamTimeoutMs:5000},store);
const addr = await proxy.listen();
const base=`http://127.0.0.1:${addr.port}`;
const started=Date.now();let requests=0,failures=0;const latencies=[];const rss=[];const heap=[];const external=[];const health=[];
const inFlightHealthProbes = new Set();
const sample=setInterval(()=>{
  if(global.gc)global.gc();
  const memory=process.memoryUsage();
  rss.push(memory.rss);heap.push(memory.heapUsed);external.push(memory.external);
  const probe=(async()=>{
    const t=performance.now();
    try {
      const r=await fetch(base+"/__agentguard/health",{headers:{"x-agentguard-token":"soak-inspection-token"},signal:AbortSignal.timeout(5000)});
      await r.arrayBuffer();health.push(performance.now()-t);if(!r.ok)failures++;
    } catch { failures++; }
  })();
  inFlightHealthProbes.add(probe);
  void probe.finally(()=>inFlightHealthProbes.delete(probe));
},5000);
async function worker(index){while(Date.now()-started<durationMs){const t=performance.now();try{const r=await fetch(base+`/soak?worker=${index}&n=${requests++}`,{headers:{"x-api-key":"soak-key"},signal:AbortSignal.timeout(10000)});await r.arrayBuffer();if(!r.ok)failures++;}catch{failures++;}latencies.push(performance.now()-t);}}
try{await Promise.all(Array.from({length:concurrency},(_,i)=>worker(i)));await new Promise(resolve=>setTimeout(resolve,60000));}finally{clearInterval(sample);await Promise.allSettled([...inFlightHealthProbes]);if(global.gc)global.gc();await proxy.close();store.close();await new Promise(resolve=>upstream.close(resolve));}
const sorted=a=>a.sort((x,y)=>x-y);const pct=(a,p)=>a.length?sorted([...a])[Math.min(a.length-1,Math.floor(a.length*p))]:0;const startRss=rss[0]??process.memoryUsage().rss;const endRss=process.memoryUsage().rss;const growth=endRss-startRss;
const report={durationMs:Date.now()-started,concurrency,requests,failures,rssSamples:rss.length,rssStartMiB:Math.round(startRss/1048576),rssPeakMiB:Math.round(Math.max(...rss)/1048576),rssAfterIdleMiB:Math.round((rss.at(-1)??0)/1048576),rssEndMiB:Math.round(endRss/1048576),rssGrowthMiB:Math.round(growth/1048576),heapStartMiB:Math.round((heap[0]??0)/1048576),heapEndMiB:Math.round(process.memoryUsage().heapUsed/1048576),externalStartMiB:Math.round((external[0]??0)/1048576),externalEndMiB:Math.round(process.memoryUsage().external/1048576),idleDrainMs:60000,requestP50Ms:Number(pct(latencies,.50).toFixed(2)),requestP95Ms:Number(pct(latencies,.95).toFixed(2)),healthP95Ms:Number(pct(health,.95).toFixed(2)),memoryGrowthLimitMiB:128};
console.log(JSON.stringify(report,null,2));await rm(dir,{recursive:true,force:true});if(failures||growth>128*1048576||report.healthP95Ms>500)process.exitCode=1;
