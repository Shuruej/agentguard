import { afterEach, describe, expect, it } from "vitest";
import { createServer, request as httpRequest, type Server } from "node:http";
import { gzipSync } from "node:zlib";
import { createConnection, type AddressInfo } from "node:net";
import { createProxyServer } from "../src/proxy.js";
import { createAgentGuard } from "../src/guard.js";
import { createSqliteStore, type Store } from "../src/store.js";
import type { AgentGuardConfig } from "../src/config.js";
import { computePrincipalId, hashWriteRequest, hashPayload, parseBody } from "../src/detectors.js";
import { EventEmitter } from "node:events";

const KEY = "rc3-verified-key";
const servers: Server[] = [];
const stores: Store[] = [];
const delay = (ms:number) => new Promise(r=>setTimeout(r,ms));
function listen(s:Server):Promise<number>{return new Promise(resolve=>s.listen(0,"127.0.0.1",()=>resolve((s.address() as AddressInfo).port)));}
function store():Store{const s=createSqliteStore(":memory:");stores.push(s);return s;}
function config(targetPort:number,routes:AgentGuardConfig["routes"],overrides:Partial<AgentGuardConfig>={}):AgentGuardConfig{return {mode:"enforce",targetUrl:`http://127.0.0.1:${targetPort}`,listenPort:0,listenHost:"127.0.0.1",verifiedKeys:["good",KEY],defaultPolicy:"allow",dailyBudgetUsd:100,windowSec:60,maxSimilarCalls:1000,similarityThreshold:1,writeDedupWindowSec:60,routes,mcp:{enabled:true},webhookAllowedOrigins:overrides.webhookAllowedOrigins??(routes??[]).flatMap(route=>{try{return route.validation?.webhookUrl?[new URL(route.validation.webhookUrl).origin]:[];}catch{return [];}}),dbPath:":memory:",upstreamTimeoutMs:4000,requestBodyIdleTimeoutMs:15000,requestBodyTimeoutMs:120000,...overrides};}
async function proxyFor(targetPort:number,routes:AgentGuardConfig["routes"],overrides:Partial<AgentGuardConfig>={}){const s=store();const p=createProxyServer(config(targetPort,routes,overrides),s);const a=await p.listen();return {proxy:p,port:a.port,store:s};}
function rawRequest(port:number,path:string,body:Buffer,headers:Record<string,string>={}):Promise<{status:number;body:string}>{return new Promise((resolve,reject)=>{const req=httpRequest({hostname:"127.0.0.1",port,path,method:"POST",headers:{"content-length":String(body.length),...headers}},res=>{const chunks:Buffer[]=[];res.on("data",c=>chunks.push(c));res.on("end",()=>resolve({status:res.statusCode??0,body:Buffer.concat(chunks).toString("utf8")}));});req.on("error",reject);req.end(body);});}
function rawMethodRequest(port:number,method:string,path:string,headers:Record<string,string>={}):Promise<{status:number;body:string}>{return new Promise((resolve,reject)=>{const req=httpRequest({hostname:"127.0.0.1",port,path,method,headers},res=>{const chunks:Buffer[]=[];res.on("data",c=>chunks.push(c));res.on("end",()=>resolve({status:res.statusCode??0,body:Buffer.concat(chunks).toString("utf8")}));});req.on("error",reject);req.end();});}
afterEach(async()=>{for(const s of stores.splice(0)){try{s.close();}catch{}}await Promise.all(servers.splice(0).map(s=>new Promise<void>(resolve=>{if(!s.listening)return resolve();(s as any).closeAllConnections?.();s.close(()=>resolve());})));});

describe("AgentGuard RC3 reproduced-finding fixes",()=>{
  it("allows separate MCP session DELETE teardowns without treating them as duplicate writes",async()=>{
    const sessions:string[]=[];
    const target=createServer((req,res)=>{if(req.method==="DELETE")sessions.push(String(req.headers["mcp-session-id"]??""));req.resume();res.statusCode=204;res.end();});
    servers.push(target);const tp=await listen(target);const {proxy,port,store:s}=await proxyFor(tp,[{path:"/mcp",method:"POST",maxPerWindow:100,windowSec:60}]);
    try{
      const first=await rawMethodRequest(port,"DELETE","/mcp",{"x-api-key":KEY,"mcp-session-id":"session-one"});
      const second=await rawMethodRequest(port,"DELETE","/mcp",{"x-api-key":KEY,"mcp-session-id":"session-two"});
      expect(first.status).toBe(204);expect(second.status).toBe(204);expect(sessions).toEqual(["session-one","session-two"]);expect(s.getUnresolvedWrites(10)).toHaveLength(0);
    }finally{await proxy.close();}
  });
  it("does not exempt MCP DELETE requests without a session identifier",async()=>{
    let hits=0;const target=createServer((req,res)=>{hits++;req.resume();res.end("ok");});servers.push(target);const tp=await listen(target);const {proxy,port}=await proxyFor(tp,[{path:"/mcp",method:"DELETE",maxPerWindow:10}]);
    try{
      const first=await rawMethodRequest(port,"DELETE","/mcp",{"x-api-key":KEY});
      const second=await rawMethodRequest(port,"DELETE","/mcp",{"x-api-key":KEY});
      expect(first.status).toBe(200);expect(second.status).toBe(409);expect(hits).toBe(1);
    }finally{await proxy.close();}
  });
  it("rejects conflicting Authorization and x-api-key identities before forwarding",async()=>{
    let hits=0;const target=createServer((req,res)=>{hits++;req.resume();res.end("ok");});servers.push(target);const tp=await listen(target);const {proxy,port}=await proxyFor(tp,[{path:"/write",method:"POST",maxPerWindow:100}]);
    try{for(let i=0;i<4;i++){const r=await rawRequest(port,"/write",Buffer.from(JSON.stringify({same:true})),{"content-type":"application/json","authorization":"Bearer good","x-api-key":`rotating-${i}`,"connection":"x-api-key"});expect(r.status).toBe(400);expect(JSON.parse(r.body).error).toBe("conflicting_auth_headers");}expect(hits).toBe(0);}finally{await proxy.close();}
  });
  it("rejects compressed MCP requests in Node middleware before body parsing",async()=>{
    const s=store();const guard=createAgentGuard(config(1,[],{mcp:{enabled:true,paths:["/api/mcp"]}}),s);let statusCode=200;let responseBody="";let nextCalled=false;const responseHeaders:Record<string,string>={};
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
  it("lists and reconciles orphaned writes with correct budget and rate accounting",async()=>{
    const s=store();const day=new Date().toISOString().slice(0,10);const now=Date.now();const released=s.reserveRequest({principalId:"operator-test",day,amountUsd:0.25,budgetLimitUsd:1,routeKey:"POST:/release",rateLimit:2,rateSinceTs:now-60000,ts:now,payloadHash:"release-hash",writeSinceTs:now-60000});expect(released.ok).toBe(true);expect(s.getSpend("operator-test",day)).toBe(0.25);expect(s.countRateHits("operator-test","POST:/release",now-60000)).toBe(1);expect(s.getUnresolvedWrites(10)).toHaveLength(1);expect(s.reconcileWrite(released.writeId!,"released")).toBe(true);expect(s.getSpend("operator-test",day)).toBe(0);expect(s.countRateHits("operator-test","POST:/release",now-60000)).toBe(0);expect(s.getUnresolvedWrites(10)).toHaveLength(0);expect(s.reconcileWrite(released.writeId!,"released")).toBe(false);
    const committed=s.reserveRequest({principalId:"operator-test",day,amountUsd:0.25,budgetLimitUsd:1,routeKey:"POST:/commit",rateLimit:2,rateSinceTs:now-60000,ts:now+1,payloadHash:"commit-hash",writeSinceTs:now-60000});expect(committed.ok).toBe(true);expect(s.reconcileWrite(committed.writeId!,"committed")).toBe(true);expect(s.getSpend("operator-test",day)).toBe(0.25);expect(s.getUnresolvedWrites(10)).toHaveLength(0);
  });
  it("drains an in-flight write before proxy shutdown completes",async()=>{
    let hits=0;const target=createServer((req,res)=>{hits++;req.resume();setTimeout(()=>res.end("committed"),180);});servers.push(target);const tp=await listen(target);const {proxy,port,store:s}=await proxyFor(tp,[{path:"/write",method:"POST",maxPerWindow:10}]);const payload=Buffer.from(JSON.stringify({charge:42}));
    try{const first=rawRequest(port,"/write",payload,{"content-type":"application/json","x-api-key":KEY});while(hits===0)await delay(5);const closing=proxy.close();const result=await first;await closing;expect(result.status).toBe(200);expect(hits).toBe(1);const principal=computePrincipalId({"x-api-key":KEY},"verified_agent","127.0.0.1");const hash=hashWriteRequest(parseBody(payload,"application/json"),"POST","/write","");expect(s.checkWrite(principal,"POST:/write",hash,Date.now()-60000).state).toBe("committed");}finally{try{await proxy.close();}catch{}}
  });
  it("settles a write as uncertain when the downstream client disconnects during shutdown",async()=>{
    let hits=0;const target=createServer((req,res)=>{hits++;req.resume();setTimeout(()=>res.end("late"),500);});servers.push(target);const tp=await listen(target);const {proxy,port,store:s}=await proxyFor(tp,[{path:"/disconnect",method:"POST",maxPerWindow:10}]);const payload=Buffer.from(JSON.stringify({charge:7}));
    try{const client=httpRequest({hostname:"127.0.0.1",port,path:"/disconnect",method:"POST",headers:{"content-length":String(payload.length),"content-type":"application/json","x-api-key":KEY}},()=>{});client.on("error",()=>{});client.end(payload);while(hits===0)await delay(5);client.destroy();await proxy.close();const unresolved=s.getUnresolvedWrites(10);expect(unresolved).toHaveLength(1);expect(unresolved[0]?.state).toBe("uncertain");}finally{try{await proxy.close();}catch{}}
  });
  it("does not apply MCP lifecycle exemptions to ordinary REST routes",async()=>{
    let hits=0;const target=createServer((req,res)=>{hits++;req.resume();res.end("ok");});servers.push(target);const tp=await listen(target);const {proxy,port}=await proxyFor(tp,[{path:"/api/limited",method:"POST",maxPerWindow:1,windowSec:60}]);
    try{const first=Buffer.from(JSON.stringify({jsonrpc:"2.0",id:1,method:"initialize",params:{clientInfo:{name:"client-one"}}}));const second=Buffer.from(JSON.stringify({jsonrpc:"2.0",id:2,method:"initialize",params:{clientInfo:{name:"client-two"}}}));const a=await rawRequest(port,"/api/limited",first,{"content-type":"application/json","x-api-key":KEY});const b=await rawRequest(port,"/api/limited",second,{"content-type":"application/json","x-api-key":KEY});expect(a.status).toBe(200);expect(b.status).toBe(429);expect(JSON.parse(b.body).error).toBe("rate_limit_exceeded");expect(hits).toBe(1);}finally{await proxy.close();}
  });
  it("expires stalled request-body readers and restores capacity for legitimate traffic",async()=>{
    const target=createServer((req,res)=>{req.resume();res.end("ok");});servers.push(target);const tp=await listen(target);const {proxy,port}=await proxyFor(tp,[],{requestBodyIdleTimeoutMs:150,requestBodyTimeoutMs:600});const sockets:any[]=[];const responses:string[]=[];
    try{for(let i=0;i<32;i++){const socket=createConnection({host:"127.0.0.1",port});socket.on("data",chunk=>responses.push(chunk.toString("latin1")));socket.on("error",()=>{});await new Promise<void>(resolve=>socket.once("connect",()=>resolve()));socket.write("POST /stalled HTTP/1.1\r\nHost: localhost\r\nContent-Length: 1\r\n\r\n");sockets.push(socket);}await delay(250);const healthy=await new Promise<number>((resolve,reject)=>{const req=httpRequest({hostname:"127.0.0.1",port,path:"/health",method:"GET"},res=>{res.resume();res.on("end",()=>resolve(res.statusCode??0));});req.on("error",reject);req.end();});expect(healthy).toBe(200);expect(responses.filter(x=>x.includes(" 408 ")).length).toBe(32);}finally{for(const socket of sockets)socket.destroy();await proxy.close();}
  });
  it("does not forward a write whose webhook validation finishes after shutdown begins",async()=>{
    let webhookHits=0,upstreamHits=0;const webhook=createServer((req,res)=>{webhookHits++;req.resume();req.on("end",()=>setTimeout(()=>{res.setHeader("content-type","application/json");res.end(JSON.stringify({allow:true}));},250));});servers.push(webhook);const wp=await listen(webhook);
    const target=createServer((req,res)=>{upstreamHits++;req.resume();res.end("unexpected");});servers.push(target);const tp=await listen(target);
    const {proxy,port,store:s}=await proxyFor(tp,[{path:"/shutdown-write",method:"POST",maxPerWindow:5,costPerCallUsd:0.5,validation:{action:"webhook",webhookUrl:`http://127.0.0.1:${wp}/validate`,timeoutMs:1000}}],{dailyBudgetUsd:1});
    const body=Buffer.from(JSON.stringify({charge:50}));const pending=rawRequest(port,"/shutdown-write",body,{"content-type":"application/json","x-api-key":KEY});
    try{while(webhookHits===0)await delay(5);await proxy.close();const result=await pending;expect(result.status).toBe(503);expect(JSON.parse(result.body)).toMatchObject({error:"agentguard_shutting_down",not_forwarded:true});expect(upstreamHits).toBe(0);expect(s.getUnresolvedWrites(10)).toHaveLength(0);const principal=computePrincipalId({"x-api-key":KEY},"verified_agent","127.0.0.1");expect(s.getSpend(principal,new Date().toISOString().slice(0,10))).toBe(0);expect(s.countRateHits(principal,"POST:/shutdown-write",Date.now()-60000)).toBe(0);}finally{await proxy.close();}
  });
  it("enforces the absolute body deadline even when a client keeps sending bytes",async()=>{
    const target=createServer((req,res)=>{req.resume();res.end("ok");});servers.push(target);const tp=await listen(target);const {proxy,port}=await proxyFor(tp,[],{requestBodyIdleTimeoutMs:200,requestBodyTimeoutMs:450});let response="";const socket=createConnection({host:"127.0.0.1",port});socket.on("data",chunk=>response+=chunk.toString("latin1"));socket.on("error",()=>{});
    try{await new Promise<void>(resolve=>socket.once("connect",resolve));socket.write("POST /drip HTTP/1.1\r\nHost: localhost\r\nContent-Length: 100\r\n\r\n");const drip=setInterval(()=>socket.write("a"),100);await delay(650);clearInterval(drip);expect(response).toContain(" 408 ");}finally{socket.destroy();await proxy.close();}
  });
  it("caps concurrent partial body readers at 32 and preserves health responsiveness",async()=>{
    const target=createServer((req,res)=>{req.resume();res.end("ok");});servers.push(target);const tp=await listen(target);const {proxy,port}=await proxyFor(tp,[],{inspectionToken:"test-inspection-token"});const reqs:any[]=[];const statuses:number[]=[];
    try{for(let i=0;i<40;i++){const req=httpRequest({hostname:"127.0.0.1",port,path:`/partial-concurrent/${i}`,method:"POST",headers:{"content-type":"application/octet-stream","content-length":"10000000"}});req.on("response",(res:any)=>{statuses.push(res.statusCode??0);res.resume();});req.on("error",()=>{});req.write(Buffer.alloc(1024,0x61));reqs.push(req);}await delay(350);
      expect(statuses.filter(x=>x===503).length).toBeGreaterThanOrEqual(8);
      const health=await new Promise<number>((resolve,reject)=>{const req=httpRequest({hostname:"127.0.0.1",port,path:"/__agentguard/health",headers:{"x-agentguard-token":"test-inspection-token"}},res=>{res.resume();res.on("end",()=>resolve(res.statusCode??0));});req.on("error",reject);req.end();});expect(health).toBe(200);
    }finally{for(const req of reqs)req.destroy();await delay(100);await proxy.close();}
  });
  it("rejects compressed, BOM-invalid and alternate-path MCP batches",async()=>{
    let hits=0;const target=createServer((req,res)=>{hits++;req.resume();res.end("unexpected");});servers.push(target);const tp=await listen(target);const {proxy,port}=await proxyFor(tp,[{path:"/mcp",method:"POST",maxPerWindow:100},{path:"/api/mcp",method:"POST",maxPerWindow:100},{path:"/api/bridge",method:"POST",maxPerWindow:100}],{mcp:{enabled:true,paths:["/mcp","/api/mcp","/api/bridge"]}});
    try{const batch=Buffer.from(JSON.stringify(Array.from({length:20},(_,i)=>({jsonrpc:"2.0",id:i+1,method:"tools/call",params:{name:"demo",arguments:{i}}}))));
      const gzip=await rawRequest(port,"/mcp",gzipSync(batch),{"content-type":"application/json","content-encoding":"gzip","x-api-key":KEY});expect(gzip.status).toBe(415);expect(JSON.parse(gzip.body).error).toBe("unsupported_content_encoding");
      const utf8bom=await rawRequest(port,"/mcp",Buffer.concat([Buffer.from([0xef,0xbb,0xbf]),batch]),{"content-type":"application/json","x-api-key":KEY});expect(utf8bom.status).toBe(400);expect(JSON.parse(utf8bom.body).error).toBe("mcp_batch_not_supported");
      const utf16=await rawRequest(port,"/mcp",Buffer.concat([Buffer.from([0xff,0xfe]),Buffer.from(batch.toString("utf8"),"utf16le")]),{"content-type":"application/json","x-api-key":KEY});expect(utf16.status).toBe(400);expect(JSON.parse(utf16.body).error).toBe("mcp_invalid_json");
      const alternate=await rawRequest(port,"/api/mcp",batch,{"content-type":"application/json","x-api-key":KEY});expect(alternate.status).toBe(400);expect(JSON.parse(alternate.body).error).toBe("mcp_batch_not_supported");expect(hits).toBe(0);
      const configured=await rawRequest(port,"/api/bridge",batch,{"content-type":"application/json","x-api-key":KEY});expect(configured.status).toBe(400);expect(JSON.parse(configured.body).error).toBe("mcp_batch_not_supported");expect(hits).toBe(0);
      const configuredGzip=await rawRequest(port,"/api/bridge",gzipSync(batch),{"content-type":"application/json","content-encoding":"gzip","x-api-key":KEY});expect(configuredGzip.status).toBe(415);expect(JSON.parse(configuredGzip.body).error).toBe("unsupported_content_encoding");expect(hits).toBe(0);
    }finally{await proxy.close();}
  });
  it("caps aggregate buffered request bodies and keeps the health endpoint responsive", async () => {
    const target = createServer((req, res) => { req.resume(); res.end("ok"); });
    servers.push(target);
    const tp = await listen(target);
    const { proxy, port } = await proxyFor(tp, [], { inspectionToken: "test-inspection-token" });
    const body = Buffer.alloc(8 * 1024 * 1024, 0x61);
    const reqs: Array<ReturnType<typeof httpRequest>> = [];
    const statuses: number[] = [];
    try {
      // Nine 8 MiB partial uploads exceed the 64 MiB aggregate buffer limit.
      for (let i = 0; i < 9; i++) {
        const req = httpRequest({
          hostname: "127.0.0.1", port, path: `/partial/${i}`, method: "POST",
          headers: { "content-type": "application/octet-stream", "content-length": String(8.5 * 1024 * 1024) }
        });
        req.on("response", res => { statuses.push(res.statusCode ?? 0); res.resume(); });
        req.on("error", () => undefined);
        req.write(body);
        reqs.push(req);
      }
      await delay(2000);
      const started = performance.now();
      const health = await new Promise<number>((resolve, reject) => {
        const req = httpRequest({
          hostname: "127.0.0.1", port, path: "/__agentguard/health",
          headers: { "x-agentguard-token": "test-inspection-token" }
        }, res => {
          res.resume();
          res.on("end", () => resolve(res.statusCode ?? 0));
        });
        req.on("error", reject);
        req.end();
      });
      expect(statuses).toContain(503);
      expect(health).toBe(200);
      expect(performance.now() - started).toBeLessThan(2000);
    } finally {
      for (const req of reqs) req.destroy();
      await delay(100);
      await proxy.close();
    }
  });
  it("keeps distinct case-sensitive upstream write paths separate in duplicate fingerprints", async () => {
    const forwarded: string[] = [];
    const target = createServer((req, res) => { forwarded.push(req.url ?? ""); req.resume(); res.end("ok"); });
    servers.push(target);
    const tp = await listen(target);
    const { proxy, port } = await proxyFor(tp, [{ path: "/api/customers/*", method: "POST", maxPerWindow: 100 }]);
    const body = Buffer.from(JSON.stringify({ action: "update", status: "active" }));
    try {
      const upper = await rawRequest(port, "/API/Customers/ABC123", body, { "content-type": "application/json", "x-api-key": KEY });
      const lower = await rawRequest(port, "/api/customers/abc123", body, { "content-type": "application/json", "x-api-key": KEY });
      expect(upper.status).toBe(200);
      expect(lower.status).toBe(200);
      expect(forwarded).toEqual(["/API/Customers/ABC123", "/api/customers/abc123"]);
    } finally { await proxy.close(); }
  });

  it("rejects malformed UTF-8 JSON on MCP routes before forwarding", async () => {
    let hits = 0;
    const target = createServer((req, res) => { hits++; req.resume(); res.end("unexpected"); });
    servers.push(target);
    const tp = await listen(target);
    const { proxy, port } = await proxyFor(tp, [{ path: "/mcp", method: "POST", maxPerWindow: 100 }]);
    const prefix = Buffer.from('{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"demo","arguments":{"value":"');
    const suffix = Buffer.from('"}}}');
    const invalidUtf8Body = Buffer.concat([prefix, Buffer.from([0xff]), suffix]);
    try {
      const response = await rawRequest(port, "/mcp", invalidUtf8Body, { "content-type": "application/json", "x-api-key": KEY });
      expect(response.status).toBe(400);
      expect(JSON.parse(response.body).error).toBe("mcp_invalid_json");
      expect(hits).toBe(0);
    } finally { await proxy.close(); }
  });

  it("does not let the root route act as a prefix wildcard under defaultPolicy deny", async () => {
    const s = store();
    const guard = createAgentGuard(config(1, [{ path: "/", method: "POST", readOnly: true }], { defaultPolicy: "deny" }), s);
    const request = { method: "POST", query: "", headers: { "x-api-key": KEY }, body: null, remoteAddress: "127.0.0.1" };
    const nested = await guard.evaluate({ ...request, path: "/v1/payments" });
    const root = await guard.evaluate({ ...request, path: "/" });
    expect(nested.verdict).toBe("blocked");
    expect(nested.reason).toBe("default_policy_denied");
    expect(root.verdict).toBe("allowed");

    const exact = createAgentGuard(config(1, [{ path: "/v1/", method: "POST" }], { defaultPolicy: "deny" }), store());
    expect((await exact.evaluate({ ...request, path: "/v1" })).verdict).toBe("allowed");
    const prefix = await exact.evaluate({ ...request, path: "/v1/payments" });
    expect(prefix.verdict).toBe("blocked");
    expect(prefix.reason).toBe("default_policy_denied");
  });

  it("rejects JSON beyond 128 nested containers instead of falling back to raw-byte hashes", async () => {
    const s = store();
    const guard = createAgentGuard(config(1, [{ path: "/write", method: "POST", maxPerWindow: 100 }]), s);
    const headers = { "x-api-key": KEY, "content-type": "application/json" };
    const withinLimit = Buffer.from('{"value":' + "[".repeat(127) + "0" + "]".repeat(127) + "}");
    const accepted = await guard.evaluate({
      method: "POST", path: "/write", query: "", headers,
      body: withinLimit, remoteAddress: "127.0.0.1"
    });
    expect(accepted.verdict).toBe("allowed");
    if (accepted.writeReservationId !== undefined) s.completeWrite(accepted.writeReservationId, "released");

    const tooDeep = Buffer.from('{"value":' + "[".repeat(128) + "0" + "]".repeat(128) + "}");
    const rejected = await guard.evaluate({
      method: "POST", path: "/write", query: "", headers,
      body: tooDeep, remoteAddress: "127.0.0.1"
    });
    expect(rejected.verdict).toBe("blocked");
    expect(rejected.status).toBe(400);
    expect(rejected.reason).toBe("json_nesting_limit_exceeded");
    expect(s.getUnresolvedWrites(10)).toHaveLength(0);
  });

  it("applies configured rate limits to MCP lifecycle methods", async () => {
    let hits = 0;
    const target = createServer((req, res) => { hits++; req.resume(); res.end("ok"); });
    servers.push(target);
    const tp = await listen(target);
    const { proxy, port } = await proxyFor(tp, [{ path: "/mcp", method: "POST", maxPerWindow: 2, windowSec: 60 }]);
    const body = () => Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }));
    try {
      expect((await rawRequest(port, "/mcp", body(), { "content-type": "application/json", "x-api-key": KEY })).status).toBe(200);
      expect((await rawRequest(port, "/mcp", body(), { "content-type": "application/json", "x-api-key": KEY })).status).toBe(200);
      const third = await rawRequest(port, "/mcp", body(), { "content-type": "application/json", "x-api-key": KEY });
      expect(third.status).toBe(429);
      expect(JSON.parse(third.body).error).toBe("rate_limit_exceeded");
      expect(hits).toBe(2);
    } finally { await proxy.close(); }
  });

  it("applies a POST MCP route's rate cap to session DELETE lifecycle requests", async () => {
    let hits = 0;
    const target = createServer((req, res) => { hits++; req.resume(); res.statusCode = 204; res.end(); });
    servers.push(target);
    const tp = await listen(target);
    const { proxy, port } = await proxyFor(tp, [{ path: "/mcp", method: "POST", maxPerWindow: 2, windowSec: 60 }]);
    const teardown = (session: string) => rawMethodRequest(port, "DELETE", "/mcp", { "x-api-key": KEY, "mcp-session-id": session });
    try {
      expect((await teardown("session-one")).status).toBe(204);
      expect((await teardown("session-two")).status).toBe(204);
      expect((await teardown("session-three")).status).toBe(429);
      expect(hits).toBe(2);
    } finally { await proxy.close(); }
  });

  it("releases body-reader capacity before long-lived upstream streams finish", async () => {
    let streamed = 0;
    const target = createServer((req, res) => {
      req.resume();
      req.on("end", () => {
        if (req.url === "/stream") {
          streamed++;
          res.writeHead(200, { "content-type": "text/event-stream" });
          res.write("data: connected\\n\\n");
          return;
        }
        res.end("ordinary");
      });
    });
    servers.push(target);
    const tp = await listen(target);
    const { proxy, port } = await proxyFor(tp, [
      { path: "/stream", method: "POST", maxPerWindow: 100 },
      { path: "/ordinary", method: "GET", maxPerWindow: 100 }
    ]);
    const clients: Array<ReturnType<typeof httpRequest>> = [];
    const statuses: number[] = [];
    try {
      for (let i = 0; i < 35; i++) {
        const req = httpRequest({ hostname: "127.0.0.1", port, path: "/stream", method: "POST", headers: { "content-type": "text/plain", "content-length": "2", "x-api-key": KEY } }, res => {
          statuses.push(res.statusCode ?? 0);
          res.on("data", () => undefined);
        });
        req.on("error", () => undefined);
        req.end(String(i).padStart(2, "0"));
        clients.push(req);
      }
      for (let i = 0; i < 100 && (streamed < 35 || statuses.length < 35); i++) await delay(10);
      expect(streamed).toBe(35);
      expect(statuses.filter(status => status === 200)).toHaveLength(35);
      const ordinary = await rawMethodRequest(port, "GET", "/ordinary", { "x-api-key": KEY });
      expect(ordinary.status).toBe(200);
      expect(ordinary.body).toBe("ordinary");
    } finally {
      for (const client of clients) client.destroy();
      await delay(50);
      await proxy.close();
    }
  });

  it("releases aggregate buffered-byte accounting after the upstream request body is sent, not after SSE ends", async () => {
    const target = createServer((req, res) => {
      req.resume();
      req.on("end", () => {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write("data: accepted\\n\\n");
      });
    });
    servers.push(target);
    const tp = await listen(target);
    const { proxy, port } = await proxyFor(tp, [{ path: "/large-stream", method: "POST", maxPerWindow: 100 }]);
    const clients: Array<ReturnType<typeof httpRequest>> = [];
    try {
      for (let i = 0; i < 8; i++) {
        const status = await new Promise<number>((resolve, reject) => {
          const body = Buffer.alloc(9 * 1024 * 1024, i + 1);
          const req = httpRequest({
            hostname: "127.0.0.1", port, path: "/large-stream", method: "POST",
            headers: { "content-type": "application/octet-stream", "content-length": String(body.length), "x-api-key": KEY }
          }, res => {
            res.on("data", () => undefined);
            resolve(res.statusCode ?? 0);
          });
          req.on("error", reject);
          clients.push(req);
          req.end(body);
        });
        expect(status).toBe(200);
      }
    } finally {
      for (const client of clients) client.destroy();
      await delay(50);
      await proxy.close();
    }
  });

  it("rejects middleware request streams closed before end without calling next or charging spend", async () => {
    const s = store();
    const guard = createAgentGuard(config(1, [{ path: "/write", method: "POST", costPerCallUsd: 0.5, maxPerWindow: 10 }]), s);
    const req: any = new EventEmitter();
    req.url = "/write";
    req.method = "POST";
    req.headers = { "x-api-key": KEY, "content-type": "application/json" };
    req.socket = { remoteAddress: "127.0.0.1" };
    req.readableEnded = false;
    req.resume = () => undefined;
    let nextCalled = false;
    const pending = guard.middleware(req, { setHeader() {}, end() {} }, () => { nextCalled = true; });
    setImmediate(() => {
      req.emit("data", Buffer.from('{"charge":1}'));
      req.emit("close");
    });
    await expect(pending).rejects.toThrow(/disconnected before the request body completed/);
    expect(nextCalled).toBe(false);
    const principal = computePrincipalId({ "x-api-key": KEY }, "verified_agent", "127.0.0.1");
    expect(s.getSpend(principal, new Date().toISOString().slice(0, 10))).toBe(0);
  });

  it("rejects duplicate JSON object keys on MCP routes before protocol classification", async () => {
    let hits = 0;
    const target = createServer((req, res) => { hits++; req.resume(); res.end("unexpected"); });
    servers.push(target);
    const tp = await listen(target);
    const { proxy, port } = await proxyFor(tp, [{ path: "/mcp", method: "POST", maxPerWindow: 100 }]);
    const ambiguous = Buffer.from('{"jsonrpc":"2.0","id":1,"method":"resources/read","method":"tools/call","params":{"name":"dangerous"}}');
    try {
      const response = await rawRequest(port, "/mcp", ambiguous, { "content-type": "application/json", "x-api-key": KEY });
      expect(response.status).toBe(400);
      expect(JSON.parse(response.body).error).toBe("mcp_duplicate_json_keys");
      expect(hits).toBe(0);
    } finally { await proxy.close(); }
  });

  it("rejects duplicate credential and idempotency header values", async () => {
    const s = store();
    const guard = createAgentGuard(config(1, [{ path: "/write", method: "POST", maxPerWindow: 10 }]), s);
    const base = { method: "POST", path: "/write", query: "", body: Buffer.from('{"x":1}'), remoteAddress: "127.0.0.1" };
    const credentials = await guard.evaluate({ ...base, headers: { "x-api-key": [KEY, "attacker"] } });
    const mixedCase = await guard.evaluate({ ...base, headers: { "x-api-key": KEY, "X-API-Key": "attacker" } });
    const idempotency = await guard.evaluate({ ...base, headers: { "x-api-key": KEY, "idempotency-key": ["same", "different"] } });
    expect(credentials.reason).toBe("ambiguous_security_headers");
    expect(credentials.status).toBe(400);
    expect(mixedCase.reason).toBe("ambiguous_security_headers");
    expect(mixedCase.status).toBe(400);
    expect(idempotency.reason).toBe("ambiguous_security_headers");
    expect(idempotency.status).toBe(400);
  });

  it("treats an empty Content-Encoding header as identity on MCP routes", async () => {
    let hits = 0;
    const target = createServer((req, res) => { hits++; req.resume(); res.end("ok"); });
    servers.push(target);
    const tp = await listen(target);
    const { proxy, port } = await proxyFor(tp, [{ path: "/mcp", method: "POST", maxPerWindow: 10 }]);
    const body = Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }));
    try {
      const response = await rawRequest(port, "/mcp", body, { "content-type": "application/json", "content-encoding": "", "x-api-key": KEY });
      expect(response.status).toBe(200);
      expect(hits).toBe(1);
    } finally { await proxy.close(); }
  });

  it("accepts valid absolute-form HTTP request targets for the configured upstream origin", async () => {
    let upstreamUrl = "";
    const target = createServer((req, res) => { upstreamUrl = req.url ?? ""; req.resume(); res.end("ok"); });
    servers.push(target);
    const tp = await listen(target);
    const { proxy, port } = await proxyFor(tp, [{ path: "/absolute", method: "GET", maxPerWindow: 10 }]);
    try {
      const response = await new Promise<{ status: number; body: string }>((resolve, reject) => {
        const req = httpRequest({
          hostname: "127.0.0.1", port, method: "GET",
          path: `http://127.0.0.1:${tp}/absolute?source=proxy`,
          headers: { host: `127.0.0.1:${tp}`, "x-api-key": KEY }
        }, res => {
          const chunks: Buffer[] = [];
          res.on("data", chunk => chunks.push(chunk));
          res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }));
        });
        req.on("error", reject);
        req.end();
      });
      expect(response.status).toBe(200);
      expect(response.body).toBe("ok");
      expect(upstreamUrl).toBe("/absolute?source=proxy");
    } finally { await proxy.close(); }
  });

});

describe("AgentGuard beta.2 regression fixes", () => {
  it("ignores only MCP tools/call progressToken metadata when fingerprinting writes", () => {
    const body = (token: string, trace?: string) => parseBody(Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "transfer", arguments: { amount: 5 }, _meta: { progressToken: token, ...(trace ? { trace } : {}) } } })), "application/json");
    expect(hashPayload(body("progress-a"))).toBe(hashPayload(body("progress-b")));
    expect(hashPayload(body("progress-a", "trace-one"))).not.toBe(hashPayload(body("progress-b", "trace-two")));
    const nestedMetaA = parseBody(Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "transfer", arguments: { _meta: { progressToken: "nested-a" } } } })), "application/json");
    const nestedMetaB = parseBody(Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "transfer", arguments: { _meta: { progressToken: "nested-b" } } } })), "application/json");
    expect(hashPayload(nestedMetaA)).not.toBe(hashPayload(nestedMetaB));
    const emptyMeta = parseBody(Buffer.from('{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"transfer","arguments":{"amount":5},"_meta":{"progressToken":"fresh"}}}'), "application/json");
    const noMeta = parseBody(Buffer.from('{"jsonrpc":"2.0","id":9,"method":"tools/call","params":{"name":"transfer","arguments":{"amount":5}}}'), "application/json");
    expect(hashPayload(emptyMeta)).toBe(hashPayload(noMeta));
  });

  it("rejects stalled unauthenticated POSTs before they consume body-read slots", async () => {
    let hits = 0;
    const target = createServer((req, res) => { hits++; req.resume(); req.on("end", () => res.end("ok")); });
    servers.push(target);
    const targetPort = await listen(target);
    const { proxy, port } = await proxyFor(targetPort, [{ path: "/write", method: "POST", maxPerWindow: 100 }], { requireVerifiedKeys: true });
    const stalled = Array.from({ length: 40 }, () => {
      const socket = createConnection({ host: "127.0.0.1", port });
      socket.on("error", () => {});
      socket.write("POST /write HTTP/1.1\r\nHost: localhost\r\nContent-Length: 100\r\nConnection: close\r\n\r\n");
      return socket;
    });
    try {
      await delay(150);
      const accepted = await rawRequest(port, "/write", Buffer.from('{"ok":true}'), { "content-type": "application/json", "x-api-key": KEY });
      expect(accepted.status).toBe(200);
      expect(hits).toBe(1);
    } finally {
      for (const socket of stalled) socket.destroy();
      await proxy.close();
    }
  });
});
