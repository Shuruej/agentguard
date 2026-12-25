import http2 from "node:http2";
import https from "node:https";

const raw=process.env.AGENTGUARD_EDGE_URL;
if(!raw) throw new Error("Set AGENTGUARD_EDGE_URL to your public https:// edge proxy URL.");
const base=new URL(raw);if(base.protocol!=="https:")throw new Error("AGENTGUARD_EDGE_URL must use https://");
const prefix=base.pathname.replace(/\/$/,"");
const apiPath=process.env.AGENTGUARD_EDGE_API_PATH??"/health";
const fullPath=path=>prefix+(path.startsWith("/")?path:"/"+path);
const inspectionPath="/__agentguard/health";
const expectedInspectionStatus=Number(process.env.AGENTGUARD_EXPECT_INSPECTION_STATUS??404);
const requestH2=(path)=>new Promise((resolve,reject)=>{const session=http2.connect(base.origin);let settled=false;const done=(err,value)=>{if(settled)return;settled=true;session.close();err?reject(err):resolve(value);};session.once("error",err=>done(err));session.once("connect",()=>{if(session.socket.alpnProtocol!=="h2")return done(new Error("TLS edge did not negotiate HTTP/2 via ALPN"));const req=session.request({":method":"GET",":path":fullPath(path)});let body="";req.setEncoding("utf8");req.on("data",chunk=>body+=chunk);req.on("response",headers=>{req.on("end",()=>done(null,{status:Number(headers[":status"]),body,alpn:session.socket.alpnProtocol}));});req.on("error",err=>done(err));req.end();});});
const requestH1=(path)=>new Promise((resolve,reject)=>{const req=https.request(new URL(fullPath(path),base.origin),{method:"GET",ALPNProtocols:["http/1.1"]},res=>{let body="";const alpn=res.socket?.alpnProtocol??"unknown";res.setEncoding("utf8");res.on("data",chunk=>body+=chunk);res.on("end",()=>resolve({status:res.statusCode,alpn,body}));});req.on("error",reject);req.end();});
const [h2Api,h2Inspection,h1Api]=await Promise.all([requestH2(apiPath),requestH2(inspectionPath),requestH1(apiPath)]);
const result={edge:base.origin,http2:{apiStatus:h2Api.status,inspectionStatus:h2Inspection.status,alpn:h2Api.alpn},http1:{apiStatus:h1Api.status,alpn:h1Api.alpn},expected:{inspectionStatus:expectedInspectionStatus,apiStatus:200}};
console.log(JSON.stringify(result,null,2));if(h2Api.status!==200||h2Inspection.status!==expectedInspectionStatus||h1Api.status!==200||h1Api.alpn!=="http/1.1")process.exitCode=1;
