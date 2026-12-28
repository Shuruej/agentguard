import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultConfig } from "../src/config.js";
import { createSqliteStore } from "../src/store.js";
import { handleInspectionRequest } from "../src/guard.js";

const prior = process.env.AGENTGUARD_CONFIG_PATH;
afterEach(() => { if (prior === undefined) delete process.env.AGENTGUARD_CONFIG_PATH; else process.env.AGENTGUARD_CONFIG_PATH = prior; });

function response() {
  return { statusCode: 0, headers: {} as Record<string,string>, body: "",
    setHeader(k:string,v:string){ this.headers[k]=v; }, end(v:string){ this.body=v ?? ""; } };
}
function request(url:string, method="GET", token="b".repeat(64), payload?:unknown) {
  return { url, method, headers: { "x-agentguard-token": token }, readableEnded: payload === undefined,
    on(event:string, cb:(chunk?:Buffer)=>void) { if(event==="data" && payload!==undefined) cb(Buffer.from(JSON.stringify(payload))); if(event==="end"){this.readableEnded=true;cb();} return this; } };
}

describe("desktop inspection API", () => {
  it("serves live policy and atomically persists supported policy toggles", async () => {
    const dir=mkdtempSync(join(tmpdir(),"agentguard-policy-")); const path=join(dir,"config.json");
    const config={...defaultConfig(),inspectionToken:"b".repeat(64)};
    writeFileSync(path,JSON.stringify(config),{mode:0o600}); process.env.AGENTGUARD_CONFIG_PATH=path;
    const store=createSqliteStore(":memory:");
    try {
      const get=response(); await handleInspectionRequest(request("/__agentguard/policy","GET",config.inspectionToken),get,config,store);
      expect(get.statusCode).toBe(200); expect(JSON.parse(get.body).loopDetection.enabled).toBe(true);
      const patch=response(); await handleInspectionRequest(request("/__agentguard/policy","PATCH",config.inspectionToken,{loopDetection:{enabled:false},writeDedup:{enabled:false}}),patch,config,store);
      expect(patch.statusCode).toBe(200); expect(JSON.parse(patch.body).persisted).toBe(true);
      expect(config.loopDetectionEnabled).toBe(false); expect(config.writeDedupEnabled).toBe(false);
      const saved=JSON.parse(readFileSync(path,"utf8")); expect(saved.loopDetectionEnabled).toBe(false); expect(saved.writeDedupEnabled).toBe(false);
    } finally { store.close(); rmSync(dir,{recursive:true,force:true}); }
  });

  it("returns filtered real audit events and event details", async () => {
    const config={...defaultConfig(),inspectionToken:"b".repeat(64)}; const store=createSqliteStore(":memory:");
    try {
      store.recordEvent({ts:Date.now(),agentId:"agent-a",identity:"unverified",method:"POST",path:"/orders",routeKey:"POST:/orders",verdict:"would_block",reason:"duplicate_write_blocked",spendUsd:0,detail:"duplicate"});
      const list=response(); await handleInspectionRequest(request("/__agentguard/activity?decision=would_block", "GET",config.inspectionToken),list,config,store);
      expect(list.statusCode).toBe(200); const events=JSON.parse(list.body).events; expect(events).toHaveLength(1); expect(events[0].path).toBe("/orders");
      const detail=response(); await handleInspectionRequest(request("/__agentguard/activity/"+events[0].id,"GET",config.inspectionToken),detail,config,store);
      expect(detail.statusCode).toBe(200); expect(JSON.parse(detail.body).event.reason).toBe("duplicate_write_blocked");
    } finally { store.close(); }
  });

  it("exports real audit rows as CSV instead of routing export as an event ID", async () => {
    const config={...defaultConfig(),inspectionToken:"b".repeat(64)}; const store=createSqliteStore(":memory:");
    try {
      store.recordEvent({ts:Date.now(),agentId:"agent-a",identity:"unverified",method:"GET",path:"/health",routeKey:"GET:/health",verdict:"allowed",reason:"allowed",spendUsd:0});
      store.recordEvent({ts:Date.now(),agentId:"agent-a",identity:"unverified",method:"POST",path:"/orders",routeKey:"POST:/orders",verdict:"blocked",reason:"budget_exceeded",spendUsd:0});
      const res=response(); await handleInspectionRequest(request("/__agentguard/activity/export?decision=allowed","GET",config.inspectionToken),res,config,store);
      expect(res.statusCode).toBe(200); expect(res.headers["content-type"]).toContain("text/csv"); expect(res.body).toContain("GET"); expect(res.body).toContain("/health"); expect(res.body).not.toContain("/orders");
    } finally { store.close(); }
  });

  it("rejects unauthorized inspection API requests", async () => {
    const config={...defaultConfig(),inspectionToken:"b".repeat(64)}; const store=createSqliteStore(":memory:");
    try { const res=response(); await handleInspectionRequest(request("/__agentguard/policy","GET","wrong"),res,config,store); expect(res.statusCode).toBe(401); }
    finally { store.close(); }
  });
  it("rejects null and malformed policy sections without throwing", async () => {
    const config={...defaultConfig(),inspectionToken:"b".repeat(64)};
    const store=createSqliteStore(":memory:");
    try {
      for (const payload of [{loopDetection:null},{writeDedup:[]},{loopDetection:{enabled:true,unexpected:true}},{}]) {
        const res=response();
        await handleInspectionRequest(request("/__agentguard/policy","PATCH",config.inspectionToken,payload),res,config,store);
        expect(res.statusCode).toBe(400);
        expect(JSON.parse(res.body).error).toBe("invalid_policy_patch");
      }
    } finally { store.close(); }
  });

  it("neutralizes spreadsheet formulas in untrusted audit fields", async () => {
    const config={...defaultConfig(),inspectionToken:"b".repeat(64)};
    const store=createSqliteStore(":memory:");
    try {
      store.recordEvent({ts:Date.now(),agentId:"=HYPERLINK(attacker.invalid)",identity:"unverified",method:"GET",path:"/safe",routeKey:"GET:/safe",verdict:"allowed",reason:"allowed",spendUsd:0});
      const res=response();
      await handleInspectionRequest(request("/__agentguard/activity/export","GET",config.inspectionToken),res,config,store);
      expect(res.statusCode).toBe(200);
      expect(res.body).toContain("'=HYPERLINK");
    } finally { store.close(); }
  });

});
