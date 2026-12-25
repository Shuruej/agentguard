import { afterEach, describe, expect, it } from "vitest";
import { createServer, request as httpRequest, type Server } from "node:http";
import { gzipSync } from "node:zlib";
import type { AddressInfo } from "node:net";
import { createProxyServer } from "../src/proxy.js";
import { createAgentGuard } from "../src/guard.js";
import { createSqliteStore, type Store } from "../src/store.js";
import type { AgentGuardConfig } from "../src/config.js";

const KEY = "rc3-verified-key";
const servers: Server[] = [];
const stores: Store[] = [];
const delay = (ms:number) => new Promise(r=>setTimeout(r,ms));
function listen(s:Server):Promise<number>{return new Promise(resolve=>s.listen(0,"127.0.0.1",()=>resolve((s.address() as AddressInfo).port)));}
function store():Store{const s=createSqliteStore(":memory:");stores.push(s);return s;}
function config(targetPort:number,routes:AgentGuardConfig["routes"],overrides:Partial<AgentGuardConfig>={}):AgentGuardConfig{return {mode:"enforce",targetUrl:`http://127.0.0.1:${targetPort}`,listenPort:0,listenHost:"127.0.0.1",verifiedKeys:["good",KEY],defaultPolicy:"allow",dailyBudgetUsd:100,windowSec:60,maxSimilarCalls:1000,similarityThreshold:1,writeDedupWindowSec:60,routes,mcp:{enabled:true},dbPath:":memory:",upstreamTimeoutMs:4000,...overrides};}
async function proxyFor(targetPort:number,routes:AgentGuardConfig["routes"],overrides:Partial<AgentGuardConfig>={}){const s=store();const p=createProxyServer(config(targetPort,routes,overrides),s);const a=await p.listen();return {proxy:p,port:a.port};}
function rawRequest(port:number,path:string,body:Buffer,headers:Record<string,string>={}):Promise<{status:number;body:string}>{return new Promise((resolve,reject)=>{const req=httpRequest({hostname:"127.0.0.1",port,path,method:"POST",headers:{"content-length":String(body.length),...headers}},res=>{const chunks:Buffer[]=[];res.on("data",c=>chunks.push(c));res.on("end",()=>resolve({status:res.statusCode??0,body:Buffer.concat(chunks).toString("utf8")}));});req.on("error",reject);req.end(body);});}
afterEach(async()=>{for(const s of stores.splice(0)){try{s.close();}catch{}}await Promise.all(servers.splice(0).map(s=>new Promise<void>(resolve=>{if(!s.listening)return resolve();(s as any).closeAllConnections?.();s.close(()=>resolve());})));});

describe("AgentGuard RC3 reproduced-finding fixes",()=>{
  it("rejects conflicting Authorization and x-api-key identities before forwarding",async()=>{
    let hits=0;const target=createServer((req,res)=>{hits++;req.resume();res.end("ok");});servers.push(target);const tp=await listen(target);const {proxy,port}=await proxyFor(tp,[{path:"/write",method:"POST",maxPerWindow:100}]);
    try{for(let i=0;i<4;i++){const r=await rawRequest(port,"/write",Buffer.from(JSON.stringify({same:true})),{"content-type":"application/json","authorization":"Bearer good","x-api-key":`rotating-${i}`,"connection":"x-api-key"});expect(r.status).toBe(400);expect(JSON.parse(r.body).error).toBe("conflicting_auth_headers");}expect(hits).toBe(0);}finally{await proxy.close();}
  });
  it("rejects compressed MCP requests in Node middleware before body parsing",async()=>{
    const s=store();const guard=createAgentGuard(config(1,[]),s);let statusCode=200;let responseBody="";let nextCalled=false;const responseHeaders:Record<string,string>={};
    const req:any={url:"/api/mcp",method:"POST",headers:{"content-encoding":"gzip"},body:Buffer.from("compressed"),socket:{remoteAddress:"127.0.0.1"},resume(){this.drained=true;}};
    const res:any={setHeader(k:string,v:string){responseHeaders[k]=v;},end(v:string){responseBody=v;}};Object.defineProperty(res,"statusCode",{get:()=>statusCode,set:v=>{statusCode=v;}});
    await guard.middleware(req,res,()=>{nextCalled=true;});expect(statusCode).toBe(415);expect(JSON.parse(responseBody).error).toBe("unsupported_content_encoding");expect(nextCalled).toBe(false);expect(req.drained).toBe(true);
  });
  it("keeps pending writes protected after the configured dedup window expires",async()=>{
    let hits=0;const target=createServer((req,res)=>{hits++;req.resume();setTimeout(()=>res.end("ok"),1800);});servers.push(target);const tp=await listen(target);const {proxy,port}=await proxyFor(tp,[{path:"/slow",method:"POST",maxPerWindow:100}],{writeDedupWindowSec:1});
    try{const body=Buffer.from(JSON.stringify({charge:123}));const first=rawRequest(port,"/slow",body,{"content-type":"application/json","x-api-key":"good"});while(hits<1)await delay(10);await delay(1150);const second=await rawRequest(port,"/slow",body,{"content-type":"application/json","x-api-key":"good"});expect(second.status).toBe(409);expect(JSON.parse(second.body).state).toBe("pending");const firstResult=await first;expect(firstResult.status).toBe(200);expect(hits).toBe(1);}finally{await proxy.close();}
  });
  it("keeps uncertain reservations and idempotency bindings beyond the dedup window",async()=>{
    const s=store();const day=new Date().toISOString().slice(0,10);const now=Date.now();
    const first=s.reserveRequest({principalId:"principal",day,amountUsd:0,budgetLimitUsd:100,routeKey:"POST:/state",ts:now,payloadHash:"hash-a",writeSinceTs:now-1000,idempotencyKey:"stable-key"});
    expect(first.ok).toBe(true);s.completeWrite(first.writeId!,"uncertain");await delay(1100);s.prune(Date.now()+100000);
    const retry=s.reserveRequest({principalId:"principal",day,amountUsd:0,budgetLimitUsd:100,routeKey:"POST:/state",ts:Date.now(),payloadHash:"hash-a",writeSinceTs:Date.now()-1000,idempotencyKey:"stable-key"});
    expect(retry.ok).toBe(false);expect(retry.reason).toBe("duplicate_write_blocked");expect(retry.writeState).toBe("uncertain");
    const pending=s.reserveRequest({principalId:"principal",day,amountUsd:0,budgetLimitUsd:100,routeKey:"POST:/pending",ts:Date.now(),payloadHash:"pending-hash",writeSinceTs:Date.now()-1000});expect(pending.ok).toBe(true);s.prune(Date.now()+100000);const pendingRetry=s.reserveRequest({principalId:"principal",day,amountUsd:0,budgetLimitUsd:100,routeKey:"POST:/pending",ts:Date.now(),payloadHash:"pending-hash",writeSinceTs:Date.now()-1000});expect(pendingRetry.ok).toBe(false);expect(pendingRetry.writeState).toBe("pending");
    const conflict=s.reserveRequest({principalId:"principal",day,amountUsd:0,budgetLimitUsd:100,routeKey:"POST:/state",ts:Date.now(),payloadHash:"hash-b",writeSinceTs:Date.now()-1000,idempotencyKey:"stable-key"});
    expect(conflict.ok).toBe(false);expect(conflict.reason).toBe("idempotency_key_conflict");
  });
  it("caps concurrent partial body readers at 32 and preserves health responsiveness",async()=>{
    const target=createServer((req,res)=>{req.resume();res.end("ok");});servers.push(target);const tp=await listen(target);const {proxy,port}=await proxyFor(tp,[],{inspectionToken:"test-inspection-token"});const reqs:any[]=[];const statuses:number[]=[];
    try{for(let i=0;i<40;i++){const req=httpRequest({hostname:"127.0.0.1",port,path:`/partial-concurrent/${i}`,method:"POST",headers:{"content-type":"application/octet-stream","content-length":"10000000"}});req.on("response",(res:any)=>{statuses.push(res.statusCode??0);res.resume();});req.on("error",()=>{});req.write(Buffer.alloc(1024,0x61));reqs.push(req);}await delay(350);
      expect(statuses.filter(x=>x===503).length).toBeGreaterThanOrEqual(8);
      const health=await new Promise<number>((resolve,reject)=>{const req=httpRequest({hostname:"127.0.0.1",port,path:"/__agentguard/health",headers:{"x-agentguard-token":"test-inspection-token"}},res=>{res.resume();res.on("end",()=>resolve(res.statusCode??0));});req.on("error",reject);req.end();});expect(health).toBe(200);
    }finally{for(const req of reqs)req.destroy();await delay(100);await proxy.close();}
  });
  it("rejects compressed, BOM-invalid and alternate-path MCP batches",async()=>{
    let hits=0;const target=createServer((req,res)=>{hits++;req.resume();res.end("unexpected");});servers.push(target);const tp=await listen(target);const {proxy,port}=await proxyFor(tp,[{path:"/mcp",method:"POST",maxPerWindow:100},{path:"/api/mcp",method:"POST",maxPerWindow:100},{path:"/api/bridge",method:"POST",maxPerWindow:100}],{mcp:{enabled:true,paths:["/api/bridge"]}});
    try{const batch=Buffer.from(JSON.stringify(Array.from({length:20},(_,i)=>({jsonrpc:"2.0",id:i+1,method:"tools/call",params:{name:"demo",arguments:{i}}}))));
      const gzip=await rawRequest(port,"/mcp",gzipSync(batch),{"content-type":"application/json","content-encoding":"gzip","x-api-key":KEY});expect(gzip.status).toBe(415);expect(JSON.parse(gzip.body).error).toBe("unsupported_content_encoding");
      const utf8bom=await rawRequest(port,"/mcp",Buffer.concat([Buffer.from([0xef,0xbb,0xbf]),batch]),{"content-type":"application/json","x-api-key":KEY});expect(utf8bom.status).toBe(400);expect(JSON.parse(utf8bom.body).error).toBe("mcp_batch_not_supported");
      const utf16=await rawRequest(port,"/mcp",Buffer.concat([Buffer.from([0xff,0xfe]),Buffer.from(batch.toString("utf8"),"utf16le")]),{"content-type":"application/json","x-api-key":KEY});expect(utf16.status).toBe(400);expect(JSON.parse(utf16.body).error).toBe("mcp_invalid_json");
      const alternate=await rawRequest(port,"/api/mcp",batch,{"content-type":"application/json","x-api-key":KEY});expect(alternate.status).toBe(400);expect(JSON.parse(alternate.body).error).toBe("mcp_batch_not_supported");expect(hits).toBe(0);
      const configured=await rawRequest(port,"/api/bridge",batch,{"content-type":"application/json","x-api-key":KEY});expect(configured.status).toBe(400);expect(JSON.parse(configured.body).error).toBe("mcp_batch_not_supported");expect(hits).toBe(0);
      const configuredGzip=await rawRequest(port,"/api/bridge",gzipSync(batch),{"content-type":"application/json","content-encoding":"gzip","x-api-key":KEY});expect(configuredGzip.status).toBe(415);expect(JSON.parse(configuredGzip.body).error).toBe("unsupported_content_encoding");expect(hits).toBe(0);
    }finally{await proxy.close();}
  });
  it("caps aggregate buffered request bodies and keeps the health endpoint responsive",async()=>{
    const target=createServer((req,res)=>{req.resume();res.end("ok");});servers.push(target);const tp=await listen(target);const {proxy,port}=await proxyFor(tp,[],{inspectionToken:"test-inspection-token"});const body=Buffer.alloc(9*1024*1024,0x61);const reqs:any[]=[];const statuses:number[]=[];
    try{for(let i=0;i<10;i++){const req=httpRequest({hostname:"127.0.0.1",port,path:`/partial/${i}`,method:"POST",headers:{"content-type":"application/octet-stream","content-length":String(9.5*1024*1024)}});req.on("response",(res:any)=>{statuses.push(res.statusCode??0);res.resume();});req.on("error",()=>{});req.write(body);reqs.push(req);}await delay(350);
      const started=performance.now();const health=await new Promise<number>((resolve,reject)=>{const req=httpRequest({hostname:"127.0.0.1",port,path:"/__agentguard/health",headers:{"x-agentguard-token":"test-inspection-token"}},res=>{res.resume();res.on("end",()=>resolve(res.statusCode??0));});req.on("error",reject);req.end();});const latency=performance.now()-started;
      expect(statuses).toContain(503);expect(health).toBe(200);expect(latency).toBeLessThan(1000);
    }finally{for(const req of reqs)req.destroy();await delay(100);await proxy.close();}
  });
});
