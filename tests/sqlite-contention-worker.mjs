import { createSqliteStore } from "../dist/store.js";
const [db,principal,day,limit,count]=process.argv.slice(2);
let succeeded=0,rejected=0,errors=0;
try { const store=createSqliteStore(db); for(let i=0;i<Number(count);i++){ try { const r=store.reserveRequest({principalId:principal,day,amountUsd:0.01,budgetLimitUsd:Number(limit),ts:Date.now()}); if(r.ok)succeeded++;else rejected++; } catch { errors++; } } store.close(); }
catch { errors++; }
process.stdout.write(JSON.stringify({succeeded,rejected,errors}));