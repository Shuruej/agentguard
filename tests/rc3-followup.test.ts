import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, request as httpRequest, type Server } from "node:http";
import net from "node:net";
import tls from "node:tls";
import type { AddressInfo } from "node:net";
import { createSqliteStore, type Store } from "../src/store.js";
import { hashPayload, parseBody, tokenizePayload, jaccard, canonicalizePath, normalizePathForForwarding, extractApiKey, hasConflictingApiCredentials } from "../src/detectors.js";
import { validateConfig, defaultConfig, loadConfig, type AgentGuardConfig } from "../src/config.js";
import { isGloballyRoutableAddress, runValidation } from "../src/validators.js";
import { createProxyServer } from "../src/proxy.js";
import { handleInspectionRequest, evaluateRequest, isMcpRoute } from "../src/guard.js";

const servers: Server[]=[]; const stores: Store[]=[];
const listen=(s:Server)=>new Promise<number>(resolve=>s.listen(0,"127.0.0.1",()=>resolve((s.address() as AddressInfo).port)));
const newStore=()=>{const s=createSqliteStore(":memory:");stores.push(s);return s;};
afterEach(async()=>{for(const s of stores.splice(0)){try{s.close();}catch{}}await Promise.all(servers.splice(0).map(s=>new Promise<void>(resolve=>{if(!s.listening)return resolve();(s as any).closeAllConnections?.();s.close(()=>resolve());})));});

const base=(extra:Partial<AgentGuardConfig>={})=>({mode:"enforce" as const,targetUrl:"http://127.0.0.1:1",listenPort:8080,listenHost:"127.0.0.1",verifiedKeys:["test-key"],defaultPolicy:"allow" as const,routes:[],mcp:{enabled:true},webhookAllowedOrigins:(extra.routes??[]).flatMap(route=>{try{return route.validation?.webhookUrl?[new URL(route.validation.webhookUrl).origin]:[];}catch{return [];}}),dbPath:":memory:",...extra});

describe("RC3 remaining review findings",()=>{
  it("loads UTF-8 JSON configuration files with a Windows BOM",()=>{
    const dir=mkdtempSync(join(tmpdir(),"agentguard-config-bom-"));const path=join(dir,"agentguard.json");
    try{writeFileSync(path,"\uFEFF"+JSON.stringify(base()),"utf8");expect(loadConfig(path).mode).toBe("enforce");}finally{rmSync(dir,{recursive:true,force:true});}
  });
  it("avoids materializing ordinary HTTP JSON objects without changing canonical fingerprints", () => {
    const raw = Buffer.from("{\"b\":2,\"a\":1}");
    const parsed = parseBody(raw, "application/json");
    const lightweight = parseBody(raw, "application/json", false);
    expect(lightweight.isJson).toBe(true);
    expect(lightweight.json).toBeNull();
    expect(hashPayload(lightweight)).toBe(hashPayload(parsed));
    const invalidUtf8 = Buffer.concat([Buffer.from("{\"value\":\""), Buffer.from([0xff]), Buffer.from("\"}")]);
    const validReplacement = Buffer.from("{\"value\":\"�\"}");
    const invalid = parseBody(invalidUtf8, "application/json", false);
    const replacement = parseBody(validReplacement, "application/json", false);
    expect(invalid.isJson).toBe(true);
    expect(hashPayload(invalid)).not.toBe(hashPayload(replacement));
    expect(parseBody(invalidUtf8, "application/json").isJson).toBe(false);
  });
  it("canonicalizes escaped strings but fast-paths unescaped strings without changing fingerprints", () => {
    const plain = parseBody(Buffer.from('{"value":"hello / world"}'), "application/json", false);
    const escaped = parseBody(Buffer.from('{"value":"hello \\/ world"}'), "application/json", false);
    expect(hashPayload(plain)).toBe(hashPayload(escaped));
    const unicode = parseBody(Buffer.from('{"value":"東京"}'), "application/json", false);
    const escapedUnicode = parseBody(Buffer.from('{"value":"\\u6771\\u4eac"}'), "application/json", false);
    expect(hashPayload(unicode)).toBe(hashPayload(escapedUnicode));
    const malformed = parseBody(Buffer.from('{"value":"a\nb"}'), "application/json", false);
    const valid = parseBody(Buffer.from('{"value":"a b"}'), "application/json", false);
    expect(hashPayload(malformed)).not.toBe(hashPayload(valid));
  });
  it("hashes canonical JSON from raw bytes without changing BOM, whitespace or key-order equivalence", () => {
    const plain = parseBody(Buffer.from("{\"a\":\"x\",\"b\":\"y\"}"), "application/json", false);
    const bom = parseBody(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("{\"a\":\"x\",\"b\":\"y\"}")]), "application/json", false);
    const reordered = parseBody(Buffer.from("{\"b\":\"y\",\"a\":\"x\"}"), "application/json", false);
    const spaced = parseBody(Buffer.from("{ \"a\" : \"x\", \"b\": \"y\" }"), "application/json", false);
    expect(hashPayload(plain)).toBe(hashPayload(bom));
    expect(hashPayload(plain)).toBe(hashPayload(reordered));
    expect(hashPayload(plain)).toBe(hashPayload(spaced));
  });
  it("preserves large JSON integer precision in write fingerprints",()=>{
    const a=parseBody(Buffer.from('{"amount":9007199254740992}'),"application/json");
    const b=parseBody(Buffer.from('{"amount":9007199254740993}'),"application/json");
    expect(a.json).toEqual(b.json); // JS Number loses the distinction.
    expect(hashPayload(a)).not.toBe(hashPayload(b));
  });
  it("keeps JSON object-key order canonical while preserving tool-call id semantics",()=>{
    const a=parseBody(Buffer.from('{"b":2,"a":1}'),"application/json");
    const b=parseBody(Buffer.from('{"a":1,"b":2}'),"application/json");
    expect(hashPayload(a)).toBe(hashPayload(b));
    const one=parseBody(Buffer.from('{"amount":1}'),"application/json");
    const oneDecimal=parseBody(Buffer.from('{"amount":1.0}'),"application/json");
    const oneExponent=parseBody(Buffer.from('{"amount":10e-1}'),"application/json");
    expect(hashPayload(one)).toBe(hashPayload(oneDecimal));expect(hashPayload(one)).toBe(hashPayload(oneExponent));
    const c=parseBody(Buffer.from('{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"x","arguments":{"id":1}}}'),"application/json");
    const d=parseBody(Buffer.from('{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"x","arguments":{"id":1}}}'),"application/json");
    expect(hashPayload(c)).toBe(hashPayload(d));
    const largeA=parseBody(Buffer.from('{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"charge","arguments":{"account":9007199254740992}}}'),"application/json");
    const largeB=parseBody(Buffer.from('{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"charge","arguments":{"account":9007199254740993}}}'),"application/json");
    expect(hashPayload(largeA)).not.toBe(hashPayload(largeB));
  });
  it("tokenizes Arabic, CJK and emoji instead of empty ASCII-only sets",()=>{
    const arabicText="\u0645\u0631\u062d\u0628\u0627 \u0628\u0627\u0644\u0639\u0627\u0644\u0645";
    const cjkText="\u6771\u4eac\u99c5\u3067\u98df\u4e8b";
    const emojiText="\u{1F680}\u{1F916}";
    const arabic=tokenizePayload(parseBody(Buffer.from(JSON.stringify({text:arabicText})),"application/json"));
    const cjk=tokenizePayload(parseBody(Buffer.from(JSON.stringify({text:cjkText})),"application/json"));
    const emoji=tokenizePayload(parseBody(Buffer.from(JSON.stringify({text:emojiText})),"application/json"));
    expect(arabic.length).toBeGreaterThan(1);expect(cjk).toContain("\u6771\u4eac");expect(emoji).toContain("\u{1F680}");
    const escapedCjk=parseBody(Buffer.from('{"text":"\\u6771\\u4eac\\u99c5\\u3067\\u98df\\u4e8b"}'),"application/json");expect(tokenizePayload(escapedCjk)).toEqual(cjk);
    expect(jaccard([],[])).toBe(0);expect(jaccard(arabic,tokenizePayload(parseBody(Buffer.from(JSON.stringify({text:arabicText})),"application/json")))).toBe(1);
  });
  it("parses API-key authorization schemes without backtracking regexes",()=>{
    expect(extractApiKey({authorization:"Bearer\t\tsecret-token"})).toBe("secret-token");
    expect(extractApiKey({authorization:"ApiKey   secret-token  "})).toBe("secret-token");
    expect(extractApiKey({authorization:"Basic secret-token"})).toBeNull();
    expect(extractApiKey({authorization:"Bearer\t\t"})).toBeNull();
    expect(hasConflictingApiCredentials({"x-api-key":"one",authorization:"Bearer two"})).toBe(true);
    expect(hasConflictingApiCredentials({"x-api-key":"one",authorization:"ApiKey one"})).toBe(false);
    expect(extractApiKey({authorization:"Bearer" + "\t".repeat(12000) + "token"})).toBe("token");
  });
  it("trims path suffix dots and spaces with linear scanning",()=>{
    expect(canonicalizePath("/admin" + ". ".repeat(20000) + "/safe")).toBe("/admin/safe");
  });
  it("preserves literal percent escapes and rejects double-encoded traversal delimiters",()=>{
    expect(canonicalizePath("/API/Customers/ABC123")).toBe("/api/customers/abc123");
    expect(normalizePathForForwarding("/API/Customers/ABC123")).toBe("/API/Customers/ABC123");
    expect(normalizePathForForwarding("/Files/A%20B")).toBe("/Files/A%20B");
    expect(normalizePathForForwarding("/Files/group%2Fproject")).toBe("/Files/group%2Fproject");
    expect(normalizePathForForwarding("/Files/a%3Bb%2Bc")).toBe("/Files/a%3Bb%2Bc");
    expect(normalizePathForForwarding("/api/items/")).toBe("/api/items/");
    expect(normalizePathForForwarding("/api/items")).toBe("/api/items");
    expect(normalizePathForForwarding("/")).toBe("/");
    expect(canonicalizePath("/files/100%25done")).toBe("/files/100%25done");
    expect(canonicalizePath("/files/%2520")).toBe("/files/%2520");
    expect(canonicalizePath("/files/A%20B")).toBe("/files/a%20b");
    expect(canonicalizePath("/admin;jsessionid=1/x")).toBe("/admin/x");
    expect(canonicalizePath("/admin./x")).toBe("/admin/x");
    expect(canonicalizePath("/admin%20/x")).toBe("/admin/x");
    expect(canonicalizePath("/api/group%2Fproject")).toBe("/api/group/project");
    expect(()=>canonicalizePath("/files/%252e%252e/secret")).toThrow();
    expect(()=>canonicalizePath("/files/%252fsecret")).toThrow();
    expect(()=>canonicalizePath("/files/%25252fsecret")).toThrow();
  });
  it("sends form/query/raw body representations to validation webhooks",async()=>{
    let received:any=null;const hook=createServer((req,res)=>{const chunks:Buffer[]=[];req.on("data",c=>chunks.push(c));req.on("end",()=>{received=JSON.parse(Buffer.concat(chunks).toString());res.setHeader("content-type","application/json");res.end('{"allow":true}');});});servers.push(hook);const port=await listen(hook);const raw="amount=5&memo=hello+world";
    const result=await runValidation({action:"webhook",webhookUrl:`http://127.0.0.1:${port}/validate`},{routePath:"/pay",method:"POST",path:"/pay",agentId:"agent",identity:"verified_agent",headers:{"content-type":"application/x-www-form-urlencoded"},body:null,bodyText:raw,bodyBase64:Buffer.from(raw).toString("base64"),contentType:"application/x-www-form-urlencoded",query:"?account=acct-1",ts:1},[`http://127.0.0.1:${port}`]);
    expect(result.allow).toBe(true);expect(received.contentType).toBe("application/x-www-form-urlencoded");expect(received.query).toBe("?account=acct-1");expect(received.bodyText).toBe(raw);expect(Buffer.from(received.bodyBase64,"base64").toString()).toBe(raw);
  });
  it("requires exact webhook origins to be explicitly allowlisted", () => {
    const webhookUrl = "https://validator.example.test/decision";
    const route = { path: "/pay", method: "POST", validation: { action: "webhook" as const, webhookUrl } };
    expect(() => validateConfig({ ...base(), routes: [route] })).toThrow(/webhookAllowedOrigins/);
    const allowed = validateConfig({ ...base(), webhookAllowedOrigins: ["https://validator.example.test"], routes: [route] });
    expect(allowed.webhookAllowedOrigins).toEqual(["https://validator.example.test"]);
    expect(() => validateConfig({ ...base(), webhookAllowedOrigins: ["https://validator.example.test/decision"], routes: [route] })).toThrow(/exact origins/);
  });

  it("rejects wildcard and credential configurations that would weaken policy", () => {
    expect(() => validateConfig({ ...base(), targetUrl: "https://user:secret@api.example.test" })).toThrow(/credentials/);
    expect(() => validateConfig({ ...base(), webhookAllowedOrigins: ["https://*.example.test"] })).toThrow(/exact origins/);
    expect(() => validateConfig({ ...base(), mcp: { enabled: true, readOnlyTools: ["get_*"] } })).toThrow(/exact tool names/);
    expect(() => validateConfig({ ...base(), routes: [{ path: "/api/*", method: "POST", readOnly: true }] })).toThrow(/wildcard paths/);
  });
  it("matches only explicitly configured MCP paths, not arbitrary URL segments named mcp", () => {
    const cfg = validateConfig({ ...base(), mcp: { enabled: true, paths: ["/mcp", "/internal/agent-protocol/*"] } });
    expect(isMcpRoute("/mcp", cfg)).toBe(true);
    expect(isMcpRoute("/internal/agent-protocol/tools", cfg)).toBe(true);
    expect(isMcpRoute("/admin/mcp/upload", cfg)).toBe(false);
    expect(isMcpRoute("/public/mcp", cfg)).toBe(false);
  });
  it("does not apply semantic-loop heuristics unless a route explicitly opts in", async () => {
    const store = newStore();
    const cfg = base({ maxSimilarCalls: 2, similarityThreshold: 0.8, routes: [{ path: "/api/search", method: "GET", maxPerWindow: 100 }] });
    const request = { method: "GET", path: "/api/search", query: "?q=weather", headers: { "x-api-key": "test-key" }, remoteAddress: "127.0.0.1", body: null };
    const results = await Promise.all([evaluateRequest(request, cfg, store), evaluateRequest(request, cfg, store), evaluateRequest(request, cfg, store), evaluateRequest(request, cfg, store)]);
    expect(results.every(result => result.verdict === "allowed")).toBe(true);
  });
  it("rejects IPv6 benchmarking addresses that are not globally reachable", () => {
    expect(isGloballyRoutableAddress("2001:2::1")).toBe(false);
    expect(isGloballyRoutableAddress("2001:2:0:ffff::1")).toBe(false);
    expect(isGloballyRoutableAddress("2606:4700::1111")).toBe(true);
  });

  it("rejects webhook hostnames that resolve to loopback even when their origin is allowlisted", async () => {
    const result = await runValidation({ action: "webhook", webhookUrl: "http://localhost:9/validate", timeoutMs: 1000 }, {
      routePath: "/pay", method: "POST", path: "/pay", agentId: "agent", identity: "verified_agent",
      headers: {}, body: null, bodyText: "", bodyBase64: null, contentType: "", query: "", ts: 1
    }, ["http://localhost:9"]);
    expect(result.allow).toBe(false);
    expect(result.detail).toContain("private, local, link-local or special-use");
  });

  it("rejects webhook responses larger than 64 KiB", async () => {
    const hook = createServer((req, res) => { req.resume(); res.writeHead(200, { "content-type": "application/json" }); res.end(Buffer.alloc(64 * 1024 + 1, 0x61)); });
    servers.push(hook);
    const port = await listen(hook);
    const result = await runValidation({ action: "webhook", webhookUrl: "http://127.0.0.1:" + port + "/validate", timeoutMs: 2000 }, {
      routePath: "/pay", method: "POST", path: "/pay", agentId: "agent", identity: "verified_agent",
      headers: {}, body: null, bodyText: "", bodyBase64: null, contentType: "", query: "", ts: 1
    }, ["http://127.0.0.1:" + port]);
    expect(result.allow).toBe(false);
    expect(result.detail).toContain("64 KiB");
  });

  it("rejects invalid and shadowed route configuration and unsafe public binds",()=>{
    const b=base();
    expect(()=>validateConfig({...b,routes:[{path:"/x",method:"TRACE"}]})).toThrow(/allowed HTTP method/);
    expect(()=>validateConfig({...b,similarityThreshold:0})).toThrow(/similarityThreshold/);
    expect(()=>validateConfig({...b,agentIdHeader:"x-agentguard-token"})).toThrow(/reserved transport header/);
    expect(validateConfig({...b,mcp:{enabled:true,paths:["/api/bridge/*"]}}).mcp?.paths).toEqual(["/api/bridge/*"]);
    expect(()=>validateConfig({...b,mcp:{enabled:true,paths:["/api/bridge*foo"]}})).toThrow(/wildcard/);
    expect(()=>validateConfig({...b,routes:[{path:"/api/*",method:"POST"},{path:"/api/pay",method:"POST"}]})).toThrow(/shadowed/);
    expect(()=>validateConfig({...b,routes:[{path:"/x",method:"POST",maxPerWindow:0}]})).toThrow(/positive integer/);
    expect(()=>validateConfig({...b,routes:[{path:"/x",method:"POST",readOnly:"yes" as any}]})).toThrow(/readOnly must be a boolean/);
    expect(()=>validateConfig({...b,routes:[{path:"/x",method:"POST",semanticLoopDetection:"yes" as any}]})).toThrow(/semanticLoopDetection/);
    expect(()=>validateConfig({...b,routes:[{path:"/x",method:"POST",releaseWriteOn4xx:"yes" as any}]})).toThrow(/releaseWriteOn4xx/);
    expect(()=>validateConfig({...b,requestBodyTimeoutMs:100})).toThrow(/greater than or equal/);
    expect(validateConfig({...b,routes:[{path:"/x",method:"POST",semanticLoopDetection:true}]}).routes?.[0]?.semanticLoopDetection).toBe(true);
    expect(()=>validateConfig({...b,routes:[{path:"/x",method:"POST",validation:{action:"webhook",webhookUrl:"http://127.0.0.1:4000",timeoutMs:60000}}]})).toThrow(/timeoutMs/);
    expect(()=>validateConfig({...b,listenHost:"0.0.0.0"})).toThrow(/inspectionToken/);
    expect(()=>validateConfig({...b,listenHost:"127.999.999.999"})).toThrow(/inspectionToken/);
    expect(()=>validateConfig({...b,listenHost:"127.0.0.2"})).not.toThrow();
    expect(()=>validateConfig({...b,routes:[{path:"/",method:"POST",readOnly:true}]})).not.toThrow();
    expect(()=>validateConfig({...b,listenHost:"0.0.0.0",inspectionToken:"short"})).toThrow(/32 characters/);
    expect(()=>validateConfig({...b,listenHost:"0.0.0.0",inspectionToken:"0123456789abcdef0123456789abcdef"})).not.toThrow();
  });
  it("validates exact MCP read-only tool names and rejects malformed or duplicate entries",()=>{
    const configured=validateConfig({...base(),mcp:{enabled:true,readOnlyTools:["safe_echo","lookup_record"]}});
    expect(configured.mcp?.readOnlyTools).toEqual(["safe_echo","lookup_record"]);
    expect(defaultConfig().mcp?.readOnlyTools).toEqual([]);
    expect(()=>validateConfig({...base(),mcp:{enabled:true,readOnlyTools:"safe_echo" as any}})).toThrow(/readOnlyTools must be an array/);
    expect(()=>validateConfig({...base(),mcp:{enabled:true,readOnlyTools:["safe_echo",""]}})).toThrow(/readOnlyTools must be an array/);
    expect(()=>validateConfig({...base(),mcp:{enabled:true,readOnlyTools:["safe_echo","safe_echo"]}})).toThrow(/duplicate tool names/);
  });

  it("allows repeated explicitly read-only MCP tools but protects unlisted tools as writes",async()=>{
    const store=newStore();
    const cfg=base({maxSimilarCalls:1000,similarityThreshold:1,mcp:{enabled:true,readOnlyTools:["safe_echo"]},routes:[{path:"/mcp",method:"POST",maxPerWindow:1000,readOnly:true}]});
    const request=(id:number,name:string)=>({method:"POST",path:"/mcp",query:"",headers:{"content-type":"application/json","x-api-key":"test-key"},remoteAddress:"127.0.0.1",body:Buffer.from(JSON.stringify({jsonrpc:"2.0",id,method:"tools/call",params:{name,arguments:{record:"A-100"}}}))});
    const safeOne=await evaluateRequest(request(1,"safe_echo"),cfg,store);
    const safeTwo=await evaluateRequest(request(2,"safe_echo"),cfg,store);
    expect(safeOne.verdict).toBe("allowed");expect(safeTwo.verdict).toBe("allowed");
    const writeOne=await evaluateRequest(request(3,"create_demo_record"),cfg,store);
    const writeTwo=await evaluateRequest(request(4,"create_demo_record"),cfg,store);
    expect(writeOne.verdict).toBe("allowed");expect(writeTwo.verdict).toBe("blocked");expect(writeTwo.reason).toBe("duplicate_write_blocked");
  });

  it("does not apply duplicate-write protection to protocol-defined MCP retrieval methods",async()=>{
    const store=newStore();
    const cfg=base({maxSimilarCalls:1000,similarityThreshold:1,mcp:{enabled:true},routes:[{path:"/mcp",method:"POST",maxPerWindow:1000}]});
    const methods=["resources/list","resources/templates/list","prompts/list","tools/list","resources/read","prompts/get","completion/complete","server/discover"];
    let id=100;
    for(const method of methods){
      const request=(requestId:number)=>({method:"POST",path:"/mcp",query:"",headers:{"content-type":"application/json","x-api-key":"test-key"},remoteAddress:"127.0.0.1",body:Buffer.from(JSON.stringify({jsonrpc:"2.0",id:requestId,method,params:{uri:"file:///project/README.md",name:"project_prompt",argument:"value"}}))});
      const first=await evaluateRequest(request(id++),cfg,store);
      const repeated=await evaluateRequest(request(id++),cfg,store);
      expect(first.verdict,method).toBe("allowed");
      expect(repeated.verdict,method).toBe("allowed");
    }
  });

  it("keeps route rate limits active for read-only resource-template listing",async()=>{
    const store=newStore();
    const cfg=base({maxSimilarCalls:1000,similarityThreshold:1,mcp:{enabled:true},routes:[{path:"/mcp",method:"POST",maxPerWindow:1}]});
    const request=(id:number,cursor:string)=>({method:"POST",path:"/mcp",query:"",headers:{"content-type":"application/json","x-api-key":"test-key"},remoteAddress:"127.0.0.1",body:Buffer.from(JSON.stringify({jsonrpc:"2.0",id,method:"resources/templates/list",params:{cursor}}))});
    expect((await evaluateRequest(request(20,"page-a"),cfg,store)).verdict).toBe("allowed");
    const limited=await evaluateRequest(request(21,"page-b"),cfg,store);
    expect(limited.verdict).toBe("blocked");expect(limited.reason).toBe("rate_limit_exceeded");
  });

  it("does not let route-level readOnly weaken unlisted MCP JSON-RPC methods",async()=>{
    const store=newStore();
    const cfg=base({maxSimilarCalls:1000,similarityThreshold:1,mcp:{enabled:true},routes:[{path:"/mcp",method:"POST",readOnly:true,maxPerWindow:100}]});
    const replay=()=>({method:"POST",path:"/mcp",query:"",headers:{"content-type":"application/json","x-api-key":"test-key"},remoteAddress:"127.0.0.1",body:Buffer.from(JSON.stringify({jsonrpc:"2.0",id:1,method:"resources/subscribe",params:{uri:"file:///project/README.md"}}))});
    expect((await evaluateRequest(replay(),cfg,store)).verdict).toBe("allowed");
    const repeated=await evaluateRequest(replay(),cfg,store);
    expect(repeated.verdict).toBe("blocked");expect(repeated.reason).toBe("duplicate_write_blocked");
  });

  it("allows an explicitly read-only HTTP POST route without treating it as a duplicate write",async()=>{
    const store=newStore();
    const cfg=base({maxSimilarCalls:1000,similarityThreshold:1,routes:[{path:"/search",method:"POST",readOnly:true,maxPerWindow:100}]});
    const request=(term:string)=>({method:"POST",path:"/search",query:"",headers:{"content-type":"application/json","x-api-key":"test-key"},remoteAddress:"127.0.0.1",body:Buffer.from(JSON.stringify({query:term,limit:10}))});
    const first=await evaluateRequest(request("agent guard"),cfg,store);
    const repeated=await evaluateRequest(request("agent guard"),cfg,store);
    expect(first.verdict).toBe("allowed");expect(repeated.verdict).toBe("allowed");
  });

  it("keeps rate limits, budget and validation active on explicitly read-only HTTP POST routes",async()=>{
    const request=(term:string)=>({method:"POST",path:"/search",query:"",headers:{"content-type":"application/json","x-api-key":"test-key"},remoteAddress:"127.0.0.1",body:Buffer.from(JSON.stringify({query:term,limit:10}))});
    const rateStore=newStore();
    const rateConfig=base({maxSimilarCalls:1000,similarityThreshold:1,routes:[{path:"/search",method:"POST",readOnly:true,maxPerWindow:1}]});
    expect((await evaluateRequest(request("one"),rateConfig,rateStore)).verdict).toBe("allowed");
    const limited=await evaluateRequest(request("two"),rateConfig,rateStore);
    expect(limited.reason).toBe("rate_limit_exceeded");

    const budgetStore=newStore();
    const budgetConfig=base({maxSimilarCalls:1000,similarityThreshold:1,dailyBudgetUsd:0.001,routes:[{path:"/search",method:"POST",readOnly:true,maxPerWindow:100,costPerCallUsd:0.001}]});
    expect((await evaluateRequest(request("one"),budgetConfig,budgetStore)).verdict).toBe("allowed");
    expect((await evaluateRequest(request("two"),budgetConfig,budgetStore)).reason).toBe("budget_exceeded");

    const validationStore=newStore();
    const validationConfig=base({maxSimilarCalls:1000,similarityThreshold:1,routes:[{path:"/search",method:"POST",readOnly:true,maxPerWindow:100,validation:{action:"block"}}]});
    const denied=await evaluateRequest(request("safe query"),validationConfig,validationStore);
    expect(denied.reason).toBe("validation_rejected");
  });

  it("keeps route rate limits, budget limits and validation active for read-only MCP tools",async()=>{
    const request=(id:number,message:string)=>({method:"POST",path:"/mcp",query:"",headers:{"content-type":"application/json","x-api-key":"test-key"},remoteAddress:"127.0.0.1",body:Buffer.from(JSON.stringify({jsonrpc:"2.0",id,method:"tools/call",params:{name:"safe_echo",arguments:{message}}}))});
    const rateStore=newStore();
    const rateConfig=base({maxSimilarCalls:1000,similarityThreshold:1,mcp:{enabled:true,readOnlyTools:["safe_echo"]},routes:[{path:"/mcp",method:"POST",maxPerWindow:1}]});
    expect((await evaluateRequest(request(1,"first"),rateConfig,rateStore)).verdict).toBe("allowed");
    const rateLimited=await evaluateRequest(request(2,"second"),rateConfig,rateStore);
    expect(rateLimited.verdict).toBe("blocked");expect(rateLimited.reason).toBe("rate_limit_exceeded");

    const budgetStore=newStore();
    const budgetConfig=base({maxSimilarCalls:1000,similarityThreshold:1,dailyBudgetUsd:0.001,mcp:{enabled:true,readOnlyTools:["safe_echo"]},routes:[{path:"/mcp",method:"POST",maxPerWindow:100,costPerCallUsd:0.001}]});
    expect((await evaluateRequest(request(3,"first"),budgetConfig,budgetStore)).verdict).toBe("allowed");
    const budgetLimited=await evaluateRequest(request(4,"second"),budgetConfig,budgetStore);
    expect(budgetLimited.verdict).toBe("blocked");expect(budgetLimited.reason).toBe("budget_exceeded");

    const validationStore=newStore();
    const validationConfig=base({maxSimilarCalls:1000,similarityThreshold:1,mcp:{enabled:true,readOnlyTools:["safe_echo"]},routes:[{path:"/mcp",method:"POST",maxPerWindow:100,validation:{action:"block"}}]});
    const validation=await evaluateRequest(request(5,"safe but still validated"),validationConfig,validationStore);
    expect(validation.verdict).toBe("blocked");expect(validation.reason).toBe("validation_rejected");
  });

  it("requires a non-empty verifiedKeys list for strict identity enforcement",()=>{
    expect(()=>validateConfig({...base(),requireVerifiedKeys:true,verifiedKeys:[]})).toThrow(/requires at least one configured verifiedKeys entry/);
    expect(validateConfig({...base(),requireVerifiedKeys:true}).requireVerifiedKeys).toBe(true);
    expect(()=>validateConfig({...base(),requireVerifiedKeys:"yes" as any})).toThrow(/requireVerifiedKeys must be a boolean/);
  });
  it("denies unmatched routes in generated defaults while preserving library compatibility",()=>{
    const cfg=validateConfig({...base(),defaultPolicy:"deny"});expect(cfg.defaultPolicy).toBe("deny");expect(defaultConfig().defaultPolicy).toBe("deny");expect(defaultConfig().inspectionToken).toHaveLength(64);expect(defaultConfig().inspectionToken).not.toBe(defaultConfig().inspectionToken);expect(defaultConfig().mode).toBe("observe");expect(defaultConfig().routes).toEqual([]);expect(defaultConfig().verifiedKeys).toEqual([]);expect(defaultConfig().requireVerifiedKeys).toBe(false);
    const compatible=validateConfig(base());expect(compatible.defaultPolicy).toBe("allow");
  });
  it("does not trust non-loopback peers for inspection endpoints",async()=>{
    const cfg=base({inspectionToken:"secret-token"});const store=newStore();let status=200;let body="";const res:any={setHeader(){},end(v:string){body=v;}};Object.defineProperty(res,"statusCode",{get:()=>status,set:v=>status=v});
    const handled=await handleInspectionRequest({url:"/__agentguard/stats",headers:{},socket:{remoteAddress:"10.0.0.8"}},res,cfg,store);expect(handled).toBe(true);expect(status).toBe(401);expect(JSON.parse(body).error).toBe("unauthorized");
  });
  it("strips inspection token from middleware requests before application handling",async()=>{
    const {createAgentGuard}=await import("../src/guard.js");const guard=createAgentGuard(base(),newStore());const req:any={url:"/ordinary",method:"GET",headers:{"x-agentguard-token":"middleware-secret"},rawHeaders:["x-agentguard-token","middleware-secret","accept","*/*"],socket:{remoteAddress:"127.0.0.1"}};const res:any={setHeader(){},end(){}};let downstreamToken:string|undefined;
    await guard.middleware(req,res,()=>{downstreamToken=req.headers["x-agentguard-token"];});expect(downstreamToken).toBeUndefined();expect(req.rawHeaders).toEqual(["accept","*/*"]);
  });
  it("does not treat loopback peer identity as inspection authorization",async()=>{
    const cfg=base();const store=newStore();let status=200;let body="";const res:any={setHeader(){},end(v:string){body=v;}};Object.defineProperty(res,"statusCode",{get:()=>status,set:v=>status=v});
    const handled=await handleInspectionRequest({url:"/__agentguard/events",headers:{},socket:{remoteAddress:"127.0.0.1"}},res,cfg,store);expect(handled).toBe(true);expect(status).toBe(401);expect(JSON.parse(body).error).toBe("unauthorized");
    status=200;body="";const encoded=await handleInspectionRequest({url:"/%5f%5fagentguard/%73tats",headers:{},socket:{remoteAddress:"127.0.0.1"}},res,cfg,store);expect(encoded).toBe(true);expect(status).toBe(401);
  });
  it("rejects direct TLS and HTTP/2 prior-knowledge traffic at the documented HTTP/1.1 boundary",async()=>{
    let upstreamHits=0;const target=createServer((req,res)=>{upstreamHits++;req.resume();res.end("unexpected");});servers.push(target);const port=await listen(target);const proxy=createProxyServer(base({targetUrl:`http://127.0.0.1:${port}`}),newStore());const addr=await proxy.listen();
    try{
      const tlsResult=await new Promise<string>(resolve=>{const socket=tls.connect({host:"127.0.0.1",port:addr.port});const timer=setTimeout(()=>{socket.destroy();resolve("timeout");},1500);socket.once("secureConnect",()=>{clearTimeout(timer);socket.destroy();resolve("accepted");});socket.once("error",()=>{clearTimeout(timer);resolve("rejected");});});
      const h2Result=await new Promise<string>(resolve=>{const socket=net.connect(addr.port,"127.0.0.1");let response="";const timer=setTimeout(()=>{socket.destroy();resolve(response);},1500);socket.once("connect",()=>socket.write("PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n"));socket.on("data",chunk=>response+=chunk.toString("latin1"));socket.once("close",()=>{clearTimeout(timer);resolve(response);});socket.once("error",()=>{clearTimeout(timer);resolve(response);});});
      expect(tlsResult).toBe("rejected");expect(h2Result).toContain("400");expect(upstreamHits).toBe(0);
    }finally{await proxy.close();}
  });
  it("never forwards the AgentGuard inspection token upstream",async()=>{
    let leaked:string|undefined;const target=createServer((req,res)=>{leaked=req.headers["x-agentguard-token"] as string|undefined;req.resume();res.end("ok");});servers.push(target);const port=await listen(target);const proxy=createProxyServer(base({targetUrl:`http://127.0.0.1:${port}`,inspectionToken:"secret-token"}),newStore());const addr=await proxy.listen();
    try{const response=await fetch(`http://127.0.0.1:${addr.port}/ordinary`,{headers:{"x-agentguard-token":"secret-token"}});expect(response.status).toBe(200);await response.text();expect(leaked).toBeUndefined();}finally{await proxy.close();}
  });
  it("accepts only the exact inspection token", async () => {
    const cfg = base({ inspectionToken: "constant-time-test-token" });
    const store = newStore();
    let status = 200;
    let body = "";
    const res: any = { setHeader() {}, end(value: string) { body = value; } };
    Object.defineProperty(res, "statusCode", { get: () => status, set: (value) => { status = value; } });
    for (const supplied of ["wrong-token", "constant-time-test-tokeX"]) {
      status = 200; body = "";
      const handled = await handleInspectionRequest({ url: "/__agentguard/stats", headers: { "x-agentguard-token": supplied } }, res, cfg, store);
      expect(handled).toBe(true);
      expect(status).toBe(401);
    }
    status = 200; body = "";
    const accepted = await handleInspectionRequest({ url: "/__agentguard/stats", headers: { "x-agentguard-token": "constant-time-test-token" } }, res, cfg, store);
    expect(accepted).toBe(true);
    expect(status).toBe(200);
  });

  it("applies conservative and opted-in 4xx write outcomes in middleware mode", async () => {
    const { createAgentGuard } = await import("../src/guard.js");
    for (const releaseWriteOn4xx of [false, true]) {
      const store = newStore();
      const cfg = base({ mode: "enforce", routes: [{ path: "/middleware-write", method: "POST", maxPerWindow: 10, releaseWriteOn4xx }] });
      const guard = createAgentGuard(cfg, store);
      const makeReq = () => ({ url: "/middleware-write", method: "POST", headers: { "x-api-key": "test-key", "content-type": "application/json" }, body: Buffer.from('{"value":1}'), socket: { remoteAddress: "127.0.0.1" } });
      const makeRes = (statusCode = 200) => {
        const listeners = new Map<string, () => void>();
        return { statusCode, setHeader() {}, end() {}, once(event: string, callback: () => void) { listeners.set(event, callback); }, emit(event: string) { listeners.get(event)?.(); } } as any;
      };
      const firstRes = makeRes(400);
      let firstNext = false;
      await guard.middleware(makeReq(), firstRes, () => { firstNext = true; });
      expect(firstNext).toBe(true);
      firstRes.emit("finish");
      const retryRes = makeRes();
      let retryNext = false;
      await guard.middleware(makeReq(), retryRes, () => { retryNext = true; });
      expect(retryNext).toBe(releaseWriteOn4xx);
      expect(retryRes.statusCode).toBe(releaseWriteOn4xx ? 200 : 409);
      expect(store.getUnresolvedWrites(10)[0]?.state).toBe(releaseWriteOn4xx ? "pending" : "uncertain");
    }
  });

});


