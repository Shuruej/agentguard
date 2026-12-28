import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultConfig } from "../src/config.js";
import { createSqliteStore } from "../src/store.js";
import { handleInspectionRequest } from "../src/guard.js";

const prior = process.env.AGENTGUARD_CONFIG_PATH;
afterEach(() => { if (prior === undefined) delete process.env.AGENTGUARD_CONFIG_PATH; else process.env.AGENTGUARD_CONFIG_PATH = prior; });
function response() { return { statusCode:0, headers:{} as Record<string,string>, body:"",
  setHeader(k:string,v:string){this.headers[k]=v;}, end(v:string){this.body=v??"";} }; }
function request(url:string,method="POST",payload?:unknown,token="c".repeat(64)) {
 return {url,method,headers:{"x-agentguard-token":token},readableEnded:payload===undefined,
  on(event:string,cb:(chunk?:Buffer)=>void){if(event==="data"&&payload!==undefined)cb(Buffer.from(JSON.stringify(payload)));if(event==="end"){this.readableEnded=true;cb();}return this;}};
}
describe("desktop enforcement mode API",()=>{
 it("atomically persists observe/enforce mode changes",async()=>{
  const dir=mkdtempSync(join(tmpdir(),"agentguard-mode-"));const path=join(dir,"config.json");
  const config={...defaultConfig(),inspectionToken:"c".repeat(64),mode:"observe" as const};
  writeFileSync(path,JSON.stringify(config),{mode:0o600});process.env.AGENTGUARD_CONFIG_PATH=path;
  const store=createSqliteStore(":memory:");
  try {
   const res=response();await handleInspectionRequest(request("/__agentguard/mode","POST",{mode:"enforce"},config.inspectionToken),res,config,store);
   expect(res.statusCode).toBe(200);expect(JSON.parse(res.body)).toMatchObject({ok:true,persisted:true,mode:"enforce"});
   expect(config.mode).toBe("enforce");expect(JSON.parse(readFileSync(path,"utf8")).mode).toBe("enforce");
  } finally {store.close();rmSync(dir,{recursive:true,force:true});}
 });
 it("rejects invalid modes without mutating active configuration",async()=>{
  const config={...defaultConfig(),inspectionToken:"c".repeat(64)};const store=createSqliteStore(":memory:");
  try {const res=response();await handleInspectionRequest(request("/__agentguard/mode","POST",{mode:"disabled"},config.inspectionToken),res,config,store);
   expect(res.statusCode).toBe(400);expect(config.mode).toBe("observe");}
  finally {store.close();}
 });
 it("rejects extra mode payload keys",async()=>{
  const config={...defaultConfig(),inspectionToken:"c".repeat(64)};const store=createSqliteStore(":memory:");
  try {const res=response();await handleInspectionRequest(request("/__agentguard/mode","POST",{mode:"enforce",extra:true},config.inspectionToken),res,config,store);
   expect(res.statusCode).toBe(400);expect(config.mode).toBe("observe");}
  finally {store.close();}
 });

});
