import http from "node:http";
import { createProxyServer } from "../dist/proxy.js";
import { createSqliteStore } from "../dist/store.js";
const target=process.env.AGENTGUARD_HTTPS_UPSTREAM_URL;if(!target)throw new Error("Set AGENTGUARD_HTTPS_UPSTREAM_URL to a trusted https:// upstream URL.");const url=new URL(target);if(url.protocol!=="https:")throw new Error("HTTPS upstream URL required.");
const store=createSqliteStore(":memory:");const proxy=createProxyServer({mode:"enforce",targetUrl:url.origin,listenPort:0,listenHost:"127.0.0.1",defaultPolicy:"allow",routes:[],inspectionToken:"https-upstream-smoke-token",mcp:{enabled:true},dbPath:":memory:",upstreamTimeoutMs:10000},store);const addr=await proxy.listen();
try{const path=url.pathname+url.search;const response=await fetch(`http://127.0.0.1:${addr.port}${path}`);const body=await response.text();console.log(JSON.stringify({upstream:url.origin,status:response.status,bodyPreview:body.slice(0,200),tlsVerified:true},null,2));if(!response.ok)process.exitCode=1;}finally{await proxy.close();store.close();}
