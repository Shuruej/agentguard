import { afterEach, describe, expect, it } from "vitest";
import { createServer, request as httpRequest, type Server } from "node:http";
import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { createSqliteStore, type Store } from "../src/store.js";
import { createProxyServer } from "../src/proxy.js";
import { evaluateRequest } from "../src/guard.js";
import { validateConfig, type AgentGuardConfig } from "../src/config.js";
import { canonicalizePath, parseBody } from "../src/detectors.js";

const KEY = "rc2-verified-key";
const servers: Server[] = [];
const stores: Store[] = [];
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

function listen(server: Server): Promise<number> {
  return new Promise(resolve => server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port)));
}
function store(): Store { const s = createSqliteStore(":memory:"); stores.push(s); return s; }
function config(targetPort: number, routes: AgentGuardConfig["routes"], overrides: Partial<AgentGuardConfig> = {}): AgentGuardConfig {
  return {
    mode: "enforce", targetUrl: `http://127.0.0.1:${targetPort}`, listenPort: 0, listenHost: "127.0.0.1",
    verifiedKeys: [KEY], defaultPolicy: "allow", dailyBudgetUsd: 100, windowSec: 60,
    maxSimilarCalls: 1000, similarityThreshold: 1, writeDedupWindowSec: 60, routes,
    mcp: { enabled: true }, webhookAllowedOrigins: overrides.webhookAllowedOrigins ?? (routes ?? []).flatMap((route) => { try { return route.validation?.webhookUrl ? [new URL(route.validation.webhookUrl).origin] : []; } catch { return []; } }), dbPath: ":memory:", upstreamTimeoutMs: 3000, ...overrides
  };
}
function request(port: number, path: string, body: unknown, headers: Record<string,string> = {}): Promise<{status:number;body:string}> {
  return new Promise((resolve,reject) => {
    const req = httpRequest({ hostname:"127.0.0.1", port, path, method:"POST", headers:{"x-api-key":KEY,...headers,"content-type":"application/json"} }, res => {
      const chunks:Buffer[]=[];res.on("data",c=>chunks.push(c));res.on("end",()=>resolve({status:res.statusCode??0,body:Buffer.concat(chunks).toString("utf8")}));
    });
    req.on("error",reject);req.end(JSON.stringify(body));
  });
}
async function proxyFor(targetPort:number,routes:AgentGuardConfig["routes"],overrides:Partial<AgentGuardConfig>={}) {
  const s=store();const p=createProxyServer(config(targetPort,routes,overrides),s);const address=await p.listen();return {proxy:p,port:address.port,store:s};
}
afterEach(async()=>{
  for(const s of stores.splice(0)){try{s.close();}catch{}}
  await Promise.all(servers.splice(0).map(s=>new Promise<void>(resolve=>{if(!s.listening)return resolve();(s as any).closeAllConnections?.();s.close(()=>resolve());})));
});

describe("AgentGuard RC2 P0/P1 hardening",()=>{
  it("rejects MCP JSON-RPC batch arrays before webhook or upstream execution",async()=>{
    let targetHits=0,webhookHits=0;
    const target=createServer((req,res)=>{targetHits++;req.resume();res.end("unexpected");});servers.push(target);const targetPort=await listen(target);
    const webhook=createServer((req,res)=>{webhookHits++;req.resume();res.setHeader("content-type","application/json");res.end(JSON.stringify({allow:true}));});servers.push(webhook);const webhookPort=await listen(webhook);
    const {proxy,port}=await proxyFor(targetPort,[{path:"/mcp",method:"POST",validation:{action:"webhook",webhookUrl:`http://127.0.0.1:${webhookPort}/validate`}}]);
    try{
      const batch=[{jsonrpc:"2.0",id:1,method:"tools/call",params:{name:"restricted",arguments:{}}}];
      const result=await request(port,"/mcp",batch);
      expect(result.status).toBe(400);
      expect(JSON.parse(result.body)).toEqual({error:"mcp_batch_not_supported",instruction_for_agent:"Send one JSON-RPC request at a time; batch arrays are disabled."});
      expect(targetHits).toBe(0);expect(webhookHits).toBe(0);
    }finally{await proxy.close();}
    const observe=await proxyFor(targetPort,[{path:"/mcp",method:"POST",costPerCallUsd:1}],{mode:"observe",dailyBudgetUsd:0});
    try {
      const batch=[{jsonrpc:"2.0",id:2,method:"tools/call",params:{name:"restricted",arguments:{}}}];
      expect((await request(observe.port,"/mcp",batch)).status).toBe(400);
      expect(targetHits).toBe(0);
    } finally { await observe.proxy.close(); }
  });

  it("canonicalizes policy paths and upstream paths, rejecting encoded separators and nulls",async()=>{
    const forwarded:string[]=[];
    const target=createServer((req,res)=>{forwarded.push(req.url??"");req.resume();res.end("unexpected");});servers.push(target);const targetPort=await listen(target);
    const {proxy,port}=await proxyFor(targetPort,[{path:"/api/danger",method:"POST",validation:{action:"block"}}]);
    try{
      for(const path of ["/api/danger","/api/danger/","/api//danger","/api/./danger","/API/danger","/api%2fdanger","/api;jsessionid=1/danger","/api./danger","/api%20/danger"]){
        const result=await request(port,path,{action:"blocked"});
        expect(result.status, path).toBe(403);
      }
      for(const path of ["/api%5cdanger","/api%00danger"]){
        const result=await request(port,path,{action:"ambiguous"});
        expect(result.status, path).toBe(400);
        expect(JSON.parse(result.body).error).toBe("invalid_path");
      }
      expect(forwarded).toEqual([]);
    }finally{await proxy.close();}
  });

  it("preserves the exact encoded upstream path while policy matching normalizes equivalent paths",async()=>{
    let seen="";
    const target=createServer((req,res)=>{seen=req.url??"";req.resume();res.end("ok");});servers.push(target);const targetPort=await listen(target);
    const {proxy,port}=await proxyFor(targetPort,[{path:"/api/safe/item",method:"POST"},{path:"/files/*",method:"POST"}]);
    try{
      const result=await request(port,"/API//SAFE/./ITEM/",{ok:true});
      expect(result.status).toBe(200);expect(seen).toBe("/API//SAFE/./ITEM/");
      const encoded=await request(port,"/Files/group%2Fproject",{ok:true});
      expect(encoded.status).toBe(200);expect(seen).toBe("/Files/group%2Fproject");
      const reserved=await request(port,"/Files/a%3Bb%2Bc",{ok:true});
      expect(reserved.status).toBe(200);expect(seen).toBe("/Files/a%3Bb%2Bc");
    }finally{await proxy.close();}
  });

  it("keeps a write uncertain after upstream 4xx unless the route explicitly opts into release",async()=>{
    let hits=0;
    const target=createServer((req,res)=>{hits++;req.resume();res.statusCode=400;res.end("rejected after application handling");});servers.push(target);const targetPort=await listen(target);
    const {proxy,port}=await proxyFor(targetPort,[{path:"/conservative400",method:"POST",maxPerWindow:100}]);
    try{
      const first=await request(port,"/conservative400",{charge:1},{"idempotency-key":"key-conservative-400"});
      const retry=await request(port,"/conservative400",{charge:1},{"idempotency-key":"key-conservative-400"});
      expect(first.status).toBe(400);expect(retry.status).toBe(409);expect(JSON.parse(retry.body).state).toBe("uncertain");expect(hits).toBe(1);
    }finally{await proxy.close();}
  });

  it("releases a write reservation after an upstream 4xx so a legitimate retry reaches upstream",async()=>{
    let hits=0;
    const target=createServer((req,res)=>{hits++;req.resume();res.statusCode=400;res.end("rejected");});servers.push(target);const targetPort=await listen(target);
    const {proxy,port}=await proxyFor(targetPort,[{path:"/fail400",method:"POST",maxPerWindow:100,releaseWriteOn4xx:true}]);
    try{
      const first=await request(port,"/fail400",{charge:1},{"idempotency-key":"key-400"});
      const second=await request(port,"/fail400",{charge:1},{"idempotency-key":"key-400"});
      const keyConflict=await request(port,"/fail400",{charge:2},{"idempotency-key":"key-400"});
      expect(first.status).toBe(400);expect(second.status).toBe(400);
      expect(keyConflict.status).toBe(422);expect(JSON.parse(keyConflict.body).error).toBe("idempotency_key_conflict");
      expect(hits).toBe(2);
    }finally{await proxy.close();}
  });

  it("marks a write uncertain after upstream 5xx and blocks retries with explicit state",async()=>{
    let hits=0;
    const target=createServer((req,res)=>{hits++;req.resume();res.statusCode=500;res.end("failure");});servers.push(target);const targetPort=await listen(target);
    const {proxy,port}=await proxyFor(targetPort,[{path:"/fail500",method:"POST",maxPerWindow:100}]);
    try{
      expect((await request(port,"/fail500",{charge:2})).status).toBe(500);
      const retry=await request(port,"/fail500",{charge:2});
      expect(retry.status).toBe(409);expect(JSON.parse(retry.body).state).toBe("uncertain");expect(JSON.parse(retry.body).detail).toContain("state=uncertain");expect(hits).toBe(1);
    }finally{await proxy.close();}
  });

  it("marks a write uncertain after timeout and blocks a retry while side-effect outcome is unknown",async()=>{
    let hits=0;
    const target=createServer((req,res)=>{hits++;req.resume();req.on("end",()=>setTimeout(()=>{if(!res.destroyed){res.statusCode=200;res.end("late");}},450));});servers.push(target);const targetPort=await listen(target);
    const {proxy,port}=await proxyFor(targetPort,[{path:"/timeout",method:"POST",maxPerWindow:100}],{upstreamTimeoutMs:100});
    try{
      const first=await request(port,"/timeout",{charge:3});expect(first.status).toBe(502);
      const retry=await request(port,"/timeout",{charge:3});
      expect(retry.status).toBe(409);expect(JSON.parse(retry.body).state).toBe("uncertain");expect(JSON.parse(retry.body).detail).toContain("state=uncertain");expect(hits).toBe(1);
      await delay(500);
    }finally{await proxy.close();}
  });

  it("rejects Idempotency-Key reuse with a different payload and does not let random keys bypass dedup",async()=>{
    let hits=0;
    const target=createServer((req,res)=>{hits++;req.resume();res.end("ok");});servers.push(target);const targetPort=await listen(target);
    const {proxy,port}=await proxyFor(targetPort,[{path:"/write",method:"POST",maxPerWindow:100}]);
    try{
      expect((await request(port,"/write",{amount:1},{"idempotency-key":"same-key"})).status).toBe(200);
      const conflict=await request(port,"/write",{amount:2},{"idempotency-key":"same-key"});
      expect(conflict.status).toBe(422);expect(JSON.parse(conflict.body).error).toBe("idempotency_key_conflict");
      const random=await request(port,"/write",{amount:1},{"idempotency-key":"different-random-key"});
      expect(random.status).toBe(409);expect(hits).toBe(1);
    }finally{await proxy.close();}
  });

  it("rejects unknown top-level, route, validation and MCP config keys",()=>{
    const base={mode:"enforce",targetUrl:"http://127.0.0.1:3000",routes:[],mcp:{enabled:true}};
    expect(()=>validateConfig({...base,defualtPolicy:"deny"})).toThrow(/defualtPolicy is unknown/);
    expect(()=>validateConfig({...base,routes:[{path:"/x",maxPerWindwo:2}]})).toThrow(/routes\[0\]\.maxPerWindwo is unknown/);
    expect(()=>validateConfig({...base,routes:[{path:"/x",validation:{action:"block",timeOutMs:10}}]})).toThrow(/validation\.timeOutMs is unknown/);
    expect(()=>validateConfig({...base,mcp:{enabled:true,enable:true}})).toThrow(/mcp\.enable is unknown/);
  });

  it("defaults to allow with a warning-compatible value and enforces explicit deny",async()=>{
    const allowed=validateConfig({mode:"enforce",targetUrl:"http://127.0.0.1:3000",routes:[]});
    expect(allowed.defaultPolicy).toBe("allow");
    const denied=validateConfig({mode:"enforce",targetUrl:"http://127.0.0.1:3000",defaultPolicy:"deny",routes:[]});
    const d=await evaluateRequest({method:"POST",path:"/unmatched",query:"",headers:{"x-api-key":KEY},body:Buffer.from(JSON.stringify({x:1}))},denied,store());
    expect(d.status).toBe(403);expect(d.reason).toBe("default_policy_denied");
  });

  it("canonicalizes dot segments, duplicate separators, case and safe percent encoding",()=>{
    expect(canonicalizePath("/API//x/./y/../Z/")).toBe("/api/x/z");
    expect(canonicalizePath("/files/A%20B/")).toBe("/files/a%20b");
  });

  it("recognizes JSON-RPC batch arrays after leading whitespace without a JSON content-type",()=>{
    const parsed=parseBody(Buffer.from("  \n  [{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"tools/call\"}]"),"text/plain");
    expect(parsed.isJson).toBe(true);expect(Array.isArray(parsed.json)).toBe(true);
  });

  it("migrates an existing RC1 write_cache schema before creating RC2 indexes",()=>{
    const dir=mkdtempSync(join(tmpdir(),"agentguard-rc2-migration-"));const dbPath=join(dir,"legacy.db");
    const legacy=new Database(dbPath);
    legacy.exec("CREATE TABLE write_cache (id INTEGER PRIMARY KEY AUTOINCREMENT,agent_id TEXT NOT NULL,route_key TEXT NOT NULL,payload_hash TEXT NOT NULL,ts INTEGER NOT NULL); CREATE INDEX idx_write_cache ON write_cache(agent_id,route_key,payload_hash,ts);");
    legacy.close();
    const migrated=createSqliteStore(dbPath);
    try{
      migrated.addWrite("principal","POST:/x","payload",Date.now(),"legacy-key");
      expect(migrated.checkWrite("principal","POST:/x","payload",Date.now()-1000,"legacy-key").reason).toBe("duplicate_write_blocked");
    }finally{migrated.close();rmSync(dir,{recursive:true,force:true});}
  });
});
