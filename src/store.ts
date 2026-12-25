import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

export type Identity = "verified_agent" | "unverified_agent" | "unverified_bot" | "human";
export type Verdict = "allowed" | "blocked" | "would_block";
export type WriteState = "pending" | "committed" | "released" | "uncertain";
export interface AuditEventInput { ts:number; agentId:string; identity:Identity; method:string; path:string; routeKey:string; verdict:Verdict; reason:string; spendUsd:number; detail?:string; }
export interface AuditEvent extends AuditEventInput { id:number; }
export interface Stats { allowed:number; blocked:number; wouldBlock:number; byReason:Record<string,number>; totalSpendUsd:number; totalEvents:number; }
export interface LoopEntry { tokens:string[]; ts:number; }
export interface RequestReservation {
 principalId:string; day:string; amountUsd:number; budgetLimitUsd?:number;
 routeKey?:string; rateLimit?:number; rateSinceTs?:number; ts:number;
 payloadHash?:string; writeSinceTs?:number; idempotencyKey?:string;
}
export interface ReservationResult {
 ok:boolean; reason?:"budget_exceeded"|"rate_limit_exceeded"|"duplicate_write_blocked"|"idempotency_key_conflict";
 spendReserved:boolean; rateHitId?:number; writeId?:number; count?:number; writeState?:WriteState;
}
export interface Store {
 recordEvent(e:AuditEventInput):void; addSpend(agentId:string,day:string,usd:number):void; getSpend(agentId:string,day:string):number;
 reserveSpend(principalId:string,day:string,amount:number,limit:number):boolean; refundSpend(principalId:string,day:string,amount:number):void;
 reserveRequest(input:RequestReservation):ReservationResult; rollbackRequest(reservation:ReservationResult,principalId:string,day:string,amountUsd:number):void;
 completeWrite(writeId:number,state:Exclude<WriteState,"pending">):void;
 addRateHit(agentId:string,routeKey:string,ts:number):void; countRateHits(agentId:string,routeKey:string,sinceTs:number):number;
 hasWrite(agentId:string,routeKey:string,payloadHash:string,sinceTs:number):boolean;
 checkWrite(agentId:string,routeKey:string,payloadHash:string,sinceTs:number,idempotencyKey?:string):{reason?:"duplicate_write_blocked"|"idempotency_key_conflict";state?:WriteState};
 addWrite(agentId:string,routeKey:string,payloadHash:string,ts:number,idempotencyKey?:string):void;
 addLoopEvent(agentId:string,routeKey:string,tokens:string[],ts:number):void; getLoopEvents(agentId:string,routeKey:string,sinceTs:number):LoopEntry[];
 prune(beforeTs:number):void; getStats():Stats; getEvents(limit:number):AuditEvent[];
 getUnresolvedWrites(limit:number):Array<{id:number;agentId:string;routeKey:string;ts:number;state:WriteState}>;
 reconcileWrite(writeId:number,state:"committed"|"released"):boolean; close():void;
}
const toMicro=(usd:number):number=>Math.round(usd*1_000_000);
const SPEND_RETENTION_DAYS=90;
const SCHEMA=`
CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY AUTOINCREMENT,ts INTEGER NOT NULL,agent_id TEXT NOT NULL,identity TEXT NOT NULL,method TEXT NOT NULL,path TEXT NOT NULL,route_key TEXT NOT NULL,verdict TEXT NOT NULL,reason TEXT NOT NULL,spend_usd REAL NOT NULL DEFAULT 0,detail TEXT);
CREATE INDEX IF NOT EXISTS idx_events_ts ON events(ts);
CREATE TABLE IF NOT EXISTS daily_spend (agent_id TEXT NOT NULL,day TEXT NOT NULL,spend_usd REAL NOT NULL DEFAULT 0,spend_micro INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(agent_id,day));
CREATE TABLE IF NOT EXISTS rate_hits (id INTEGER PRIMARY KEY AUTOINCREMENT,agent_id TEXT NOT NULL,route_key TEXT NOT NULL,ts INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_rate_hits ON rate_hits(agent_id,route_key,ts);
CREATE TABLE IF NOT EXISTS write_cache (id INTEGER PRIMARY KEY AUTOINCREMENT,agent_id TEXT NOT NULL,route_key TEXT NOT NULL,payload_hash TEXT NOT NULL,ts INTEGER NOT NULL,state TEXT NOT NULL DEFAULT 'committed',idempotency_key TEXT,day TEXT,spend_micro INTEGER NOT NULL DEFAULT 0,rate_hit_id INTEGER);
CREATE TABLE IF NOT EXISTS loop_events (id INTEGER PRIMARY KEY AUTOINCREMENT,agent_id TEXT NOT NULL,route_key TEXT NOT NULL,tokens TEXT NOT NULL,ts INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_loop_events ON loop_events(agent_id,route_key,ts);`;
export function createSqliteStore(dbPath:string):Store {
 if(dbPath!==":memory:"&&!dbPath.startsWith("file:")) mkdirSync(dirname(dbPath),{recursive:true});
 const db=new Database(dbPath);
 db.exec("PRAGMA busy_timeout=5000");
 const busy=(e:unknown)=>{const x=e as {code?:string;message?:string};return x?.code==="SQLITE_BUSY"||x?.code==="SQLITE_LOCKED"||/database is locked|database table is locked/i.test(x?.message??"");};
 const retryBusy=<T>(fn:()=>T):T=>{
  for(let attempt=0;;attempt++){
   try{return fn();}
   catch(e){if(!busy(e)||attempt>=7)throw e;Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,10+Math.floor(Math.random()*20)*(attempt+1));}
  }
 };
 if(dbPath!==":memory:") retryBusy(()=>db.exec("PRAGMA journal_mode=WAL"));
 // Reservations must survive a power loss before the upstream side effect is sent.
 // FULL syncs the WAL commit; NORMAL can lose recent committed reservations on power failure.
 db.exec("PRAGMA synchronous=FULL");
 // Serialize first-time schema creation and legacy migrations across processes.
 retryBusy(()=>{
  db.exec("BEGIN IMMEDIATE");
  try{
   db.exec(SCHEMA);
   const cols=db.prepare("PRAGMA table_info(daily_spend)").all() as Array<{name:string}>;
   if(!cols.some(c=>c.name==="spend_micro")) {
    db.exec("ALTER TABLE daily_spend ADD COLUMN spend_micro INTEGER NOT NULL DEFAULT 0");
    db.exec("UPDATE daily_spend SET spend_micro=CAST(ROUND(spend_usd*1000000) AS INTEGER)");
   }
   const writeCols=db.prepare("PRAGMA table_info(write_cache)").all() as Array<{name:string}>;
   if(!writeCols.some(c=>c.name==="state")) db.exec("ALTER TABLE write_cache ADD COLUMN state TEXT NOT NULL DEFAULT 'committed'");
   if(!writeCols.some(c=>c.name==="idempotency_key")) db.exec("ALTER TABLE write_cache ADD COLUMN idempotency_key TEXT");
   if(!writeCols.some(c=>c.name==="day")) db.exec("ALTER TABLE write_cache ADD COLUMN day TEXT");
   if(!writeCols.some(c=>c.name==="spend_micro")) db.exec("ALTER TABLE write_cache ADD COLUMN spend_micro INTEGER NOT NULL DEFAULT 0");
   if(!writeCols.some(c=>c.name==="rate_hit_id")) db.exec("ALTER TABLE write_cache ADD COLUMN rate_hit_id INTEGER");
   db.exec("CREATE INDEX IF NOT EXISTS idx_write_cache ON write_cache(agent_id,route_key,payload_hash,ts)");
   db.exec("CREATE INDEX IF NOT EXISTS idx_write_cache_state ON write_cache(agent_id,route_key,payload_hash,ts,state)");
   db.exec("CREATE INDEX IF NOT EXISTS idx_write_idempotency ON write_cache(agent_id,route_key,idempotency_key,ts)");
   db.exec("COMMIT");
  }catch(e){try{db.exec("ROLLBACK");}catch{}throw e;}
 });
 // Reuse a bounded set of static prepared statements instead of allocating a
 // new native SQLite statement for every audit event and request operation.
 const statementCache = new Map<string, any>();
 const q=(sql:string):any=>{
  let statement=statementCache.get(sql);
  if(!statement){statement=db.prepare(sql);statementCache.set(sql,statement);}
  return statement;
 };
 const immediate=<T>(fn:()=>T):T=>retryBusy(()=>{
  db.exec("BEGIN IMMEDIATE");
  try{const value=fn();db.exec("COMMIT");return value;}
  catch(e){try{db.exec("ROLLBACK");}catch{}throw e;}
 });
 const get=q("SELECT spend_micro,spend_usd FROM daily_spend WHERE agent_id=? AND day=?");
 const addMicro=q("INSERT INTO daily_spend(agent_id,day,spend_usd,spend_micro) VALUES(?,?,?,?) ON CONFLICT(agent_id,day) DO UPDATE SET spend_micro=daily_spend.spend_micro+excluded.spend_micro,spend_usd=(daily_spend.spend_micro+excluded.spend_micro)/1000000.0");
 const rateCount=q("SELECT COUNT(*) c FROM rate_hits WHERE agent_id=? AND route_key=? AND ts>=?");
 const activeWrite=q("SELECT id,state FROM write_cache WHERE agent_id=? AND route_key=? AND payload_hash=? AND state IN ('pending','committed','uncertain') AND (state IN ('pending','uncertain') OR ts>=?) LIMIT 1");
 const keyWrite=q("SELECT id,state,payload_hash FROM write_cache WHERE agent_id=? AND route_key=? AND idempotency_key=? AND state IN ('pending','committed','uncertain','released') AND (state IN ('pending','uncertain') OR ts>=?) ORDER BY id DESC LIMIT 1");
 const unresolvedWrites=q("SELECT id,agent_id,route_key,ts,state FROM write_cache WHERE state IN ('pending','uncertain') ORDER BY ts ASC LIMIT ?");
 const reconcileWriteStmt=q("UPDATE write_cache SET state=? WHERE id=? AND state IN ('pending','uncertain')");
 const loopAdd=q("INSERT INTO loop_events(agent_id,route_key,tokens,ts) VALUES(?,?,?,?)");
 const loopGet=q("SELECT tokens,ts FROM loop_events WHERE agent_id=? AND route_key=? AND ts>=?");
 const checkWrite=(id:string,key:string,hash:string,since:number,idem?:string)=>{
  if(idem){const prior=keyWrite.get(id,key,idem,since) as any;if(prior&&prior.payload_hash!==hash)return {reason:"idempotency_key_conflict" as const};if(prior&&prior.state!=="released")return {reason:"duplicate_write_blocked" as const,state:prior.state as WriteState};}
  const prior=activeWrite.get(id,key,hash,since) as any;
  return prior?{reason:"duplicate_write_blocked" as const,state:prior.state as WriteState}:{};
 };
 return {
 recordEvent(e){immediate(()=>q("INSERT INTO events(ts,agent_id,identity,method,path,route_key,verdict,reason,spend_usd,detail) VALUES(?,?,?,?,?,?,?,?,?,?)").run(e.ts,e.agentId,e.identity,e.method,e.path,e.routeKey,e.verdict,e.reason,e.spendUsd,e.detail??null));},
 addSpend(id,day,usd){immediate(()=>addMicro.run(id,day,usd,toMicro(usd)));},
 getSpend(id,day){const row=get.get(id,day) as any;return row?Number(row.spend_micro??toMicro(Number(row.spend_usd??0)))/1_000_000:0;},
 reserveSpend(id,day,amount,limit){return immediate(()=>{const row=get.get(id,day) as any;const spent=Number(row?.spend_micro??toMicro(Number(row?.spend_usd??0)));const cost=toMicro(amount),cap=toMicro(limit);if(spent>=cap||spent+cost>cap)return false;if(cost>0)addMicro.run(id,day,cost/1_000_000,cost);return true;});},
 refundSpend(id,day,amount){immediate(()=>q("UPDATE daily_spend SET spend_micro=MAX(0,spend_micro-?),spend_usd=MAX(0,spend_micro-?)/1000000.0 WHERE agent_id=? AND day=?").run(toMicro(amount),toMicro(amount),id,day));},
 reserveRequest(input){
  return immediate(()=>{
   const since=input.writeSinceTs??0;
   if(input.routeKey!==undefined&&input.payloadHash){const existing=checkWrite(input.principalId,input.routeKey,input.payloadHash,since,input.idempotencyKey);if(existing.reason)return {ok:false,reason:existing.reason,spendReserved:false,writeState:existing.state} as ReservationResult;}
   const row=get.get(input.principalId,input.day) as any;const spent=Number(row?.spend_micro??toMicro(Number(row?.spend_usd??0)));const cost=toMicro(input.amountUsd);
   if(input.budgetLimitUsd!==undefined){const cap=toMicro(input.budgetLimitUsd);if(spent>=cap||spent+cost>cap)return {ok:false,reason:"budget_exceeded",spendReserved:false} as ReservationResult;}
   if(input.routeKey!==undefined&&input.rateLimit!==undefined){const count=Number((rateCount.get(input.principalId,input.routeKey,input.rateSinceTs??0) as any)?.c??0);if(count>=input.rateLimit)return {ok:false,reason:"rate_limit_exceeded",spendReserved:false,count} as ReservationResult;}
   if(cost>0)addMicro.run(input.principalId,input.day,cost/1_000_000,cost);
   let rateHitId:number|undefined,writeId:number|undefined;
   if(input.routeKey!==undefined&&input.rateLimit!==undefined)rateHitId=Number(q("INSERT INTO rate_hits(agent_id,route_key,ts) VALUES(?,?,?)").run(input.principalId,input.routeKey,input.ts).lastInsertRowid);
   if(input.routeKey!==undefined&&input.payloadHash)writeId=Number(q("INSERT INTO write_cache(agent_id,route_key,payload_hash,ts,state,idempotency_key,day,spend_micro,rate_hit_id) VALUES(?,?,?,?,'pending',?,?,?,?)").run(input.principalId,input.routeKey,input.payloadHash,input.ts,input.idempotencyKey??null,input.day,cost,rateHitId??null).lastInsertRowid);
   return {ok:true,spendReserved:cost>0,rateHitId,writeId} as ReservationResult;
  });
 },
 rollbackRequest(reservation,principalId,day,amountUsd){immediate(()=>{if(reservation.rateHitId!==undefined)q("DELETE FROM rate_hits WHERE id=?").run(reservation.rateHitId);if(reservation.writeId!==undefined)q("UPDATE write_cache SET state='released' WHERE id=? AND state='pending'").run(reservation.writeId);if(reservation.spendReserved){const amount=toMicro(amountUsd);q("UPDATE daily_spend SET spend_micro=MAX(0,spend_micro-?),spend_usd=MAX(0,spend_micro-?)/1000000.0 WHERE agent_id=? AND day=?").run(amount,amount,principalId,day);}});},
 completeWrite(writeId,state){immediate(()=>q("UPDATE write_cache SET state=? WHERE id=? AND state='pending'").run(state,writeId));},
 addRateHit(id,key,ts){immediate(()=>q("INSERT INTO rate_hits(agent_id,route_key,ts) VALUES(?,?,?)").run(id,key,ts));},
 countRateHits(id,key,since){return Number((rateCount.get(id,key,since) as any)?.c??0);},
 hasWrite(id,key,hash,since){return activeWrite.get(id,key,hash,since)!==undefined;},
 checkWrite(id,key,hash,since,idem){return checkWrite(id,key,hash,since,idem);},
 addWrite(id,key,hash,ts,idem){immediate(()=>q("INSERT INTO write_cache(agent_id,route_key,payload_hash,ts,state,idempotency_key) VALUES(?,?,?,?,'committed',?)").run(id,key,hash,ts,idem??null));},
 addLoopEvent(id,key,tokens,ts){immediate(()=>loopAdd.run(id,key,JSON.stringify(tokens),ts));},
 getLoopEvents(id,key,since){return (loopGet.all(id,key,since) as any[]).map(r=>{let tokens:string[]=[];try{const p=JSON.parse(r.tokens);if(Array.isArray(p)&&p.every((x:any)=>typeof x==="string"))tokens=p;}catch{}return {tokens,ts:Number(r.ts)};});},
 prune(before){immediate(()=>{q("DELETE FROM rate_hits WHERE ts<?").run(before);q("DELETE FROM write_cache WHERE ts<? AND state IN ('committed','released')").run(before);q("DELETE FROM loop_events WHERE ts<?").run(before);q("DELETE FROM events WHERE ts<?").run(Date.now()-30*24*60*60*1000);q("DELETE FROM daily_spend WHERE day<date('now', ?) AND NOT EXISTS (SELECT 1 FROM write_cache w WHERE w.agent_id=daily_spend.agent_id AND w.day=daily_spend.day AND w.state IN ('pending','uncertain'))").run("-"+SPEND_RETENTION_DAYS+" days");});},
 getStats(){const rows=q("SELECT verdict,COUNT(*) c FROM events GROUP BY verdict").all() as any[];const byReason:Record<string,number>={};for(const r of q("SELECT reason,COUNT(*) c FROM events WHERE verdict!='allowed' GROUP BY reason").all() as any[])byReason[r.reason]=Number(r.c);const spend=Number((q("SELECT COALESCE(SUM(spend_usd),0) s FROM events").get() as any).s);const counts={allowed:0,blocked:0,wouldBlock:0,totalEvents:0};for(const r of rows){const n=Number(r.c);counts.totalEvents+=n;if(r.verdict==="allowed")counts.allowed=n;else if(r.verdict==="blocked")counts.blocked=n;else if(r.verdict==="would_block")counts.wouldBlock=n;}return {...counts,byReason,totalSpendUsd:spend};},
 getEvents(limit){return (q("SELECT id,ts,agent_id,identity,method,path,route_key,verdict,reason,spend_usd,detail FROM events ORDER BY id DESC LIMIT ?").all(limit) as any[]).map(r=>({id:Number(r.id),ts:Number(r.ts),agentId:r.agent_id,identity:r.identity,method:r.method,path:r.path,routeKey:r.route_key,verdict:r.verdict,reason:r.reason,spendUsd:Number(r.spend_usd),detail:r.detail??undefined}));},
 getUnresolvedWrites(limit){return (unresolvedWrites.all(Math.max(1,Math.min(1000,Math.floor(limit)))) as any[]).map(r=>({id:Number(r.id),agentId:String(r.agent_id),routeKey:String(r.route_key),ts:Number(r.ts),state:r.state as WriteState}));},
 reconcileWrite(writeId,state){return immediate(()=>{const row=q("SELECT agent_id,day,spend_micro,rate_hit_id FROM write_cache WHERE id=? AND state IN ('pending','uncertain')").get(writeId) as any;if(!row)return false;reconcileWriteStmt.run(state,writeId);if(state==="released"){const amount=Number(row.spend_micro??0);if(amount>0&&row.day)q("UPDATE daily_spend SET spend_micro=MAX(0,spend_micro-?),spend_usd=MAX(0,spend_micro-?)/1000000.0 WHERE agent_id=? AND day=?").run(amount,amount,row.agent_id,row.day);if(row.rate_hit_id!==null&&row.rate_hit_id!==undefined)q("DELETE FROM rate_hits WHERE id=?").run(row.rate_hit_id);}return true;});},
 close(){db.close();}
 };
}
