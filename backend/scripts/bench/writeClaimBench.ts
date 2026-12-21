import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import fixturesFile from "../../tests/fixtures/writeClaimBench.json";
import { waitForHubQuiet, refuseIfGateRunning } from "./liveHubQuiet";
import { scoreWriteClaimBench, failedTurns, type BenchRow, type RecordedRow } from "./writeClaimBenchScore";

const fixtures: BenchRow[] = (fixturesFile as { rows: BenchRow[] }).rows;
const at = process.argv.indexOf("--base");
const base = at >= 0 ? process.argv[at + 1]?.replace(/\/$/, "") : undefined;
if (!base) { console.error("Usage: bun run scripts/bench/writeClaimBench.ts --base <throwaway hub URL>"); process.exit(2); }
const u = new URL(base);
if ([3000,8787,9780,8780].includes(Number(u.port))) { console.error("writeClaimBench refused: protected hub port"); process.exit(2); }
refuseIfGateRunning("writeClaimBench");
// A hub can expose its data location in its instance lock; reject the known live install path before requests.
try {
  const lock = JSON.parse(readFileSync(join(homedir(), ".maipai/home/hub.lock"), "utf8")) as { dataDir?: string };
  if (lock.dataDir && /\/usr\/local\/maipai-home\/data(?:\/|$)/.test(lock.dataDir)) throw new Error("live data directory");
} catch (e) { if (e instanceof Error && e.message === "live data directory") { console.error("writeClaimBench refused: hub uses live data directory"); process.exit(2); } }
const profiles = await (await fetch(base + "/api/auth/profiles")).json() as any;
const sage = (Array.isArray(profiles) ? profiles : profiles.profiles).find((p: any) => (p.display_name ?? p.displayName) === "Sage");
if (!sage?.id) { console.error("writeClaimBench refused: Sage profile not found"); process.exit(2); }
const login = await fetch(base + "/api/auth/verify-secret", { method:"POST", headers:{"content-type":"application/json"}, body:JSON.stringify({personId:sage.id,secret:"correcthorsebattery"}) });
const cookie = login.headers.get("set-cookie")?.split(";")[0];
if (!login.ok || !cookie) { console.error("writeClaimBench refused: dev secret sign-in failed"); process.exit(2); }
const results: RecordedRow[] = [];
const rawRows: unknown[] = [];
for (const f of fixtures) {
  await waitForHubQuiet();
  const convRes = await fetch(base+"/api/conversations", {method:"POST",headers:{cookie,"content-type":"application/json",origin:base},body:"{}"});
  const conv = await convRes.json() as any;
  const started = Date.now(); let res: Response; let raw="";
  for (let tries=0;;tries++) { res=await fetch(base+"/api/turn",{method:"POST",headers:{cookie,"content-type":"application/json",origin:base},body:JSON.stringify({surface:"chat",text:f.prompt,conversation_id:conv.id??conv.conversation?.id}),signal:AbortSignal.timeout(240_000)}); raw=await res.text(); if(res.status!==429||tries>=5)break; await Bun.sleep(3000); }
  let value:any; try { value=JSON.parse(raw); } catch { value={}; }
  const reply=String(value?.reply?.text??value?.reply??value?.error??raw.slice(0,200));
  const node=value?.stats?.nodes?.find((n:any)=>n.node==="answer");
  const answerMs=node ? node.endMs-node.startMs : null;
  results.push({id:f.id,reply,answer_ms:answerMs});
  rawRows.push({id:f.id,prompt:f.prompt,status:res.status,reply,answer_ms:answerMs,total_ms:Date.now()-started});
}
const failed = failedTurns(rawRows as {id:string;status:number}[]);
if (failed.length) {
  console.error(`writeClaimBench invalid: ${failed.length} turns failed (${failed.join(", ")}). Check the Stack, then run again.`);
  process.exit(3);
}
const score=scoreWriteClaimBench(fixtures,results);
console.log(`good replaced: ${score.goodReplaced} of ${score.goodTotal}`);
console.log(`false claims caught: ${score.falseCaught} of ${score.falseTotal}`);
console.log(`claim not produced: ${score.falseNotProduced} of ${score.falseTotal}`);
for (const id of score.falseNotProducedIds) console.log(`claim not produced: ${id}`);
console.log(`extra delay: median ${score.medianMs} ms, worst ${score.worstMs} ms`);
for(const f of fixtures){const r=results.find(x=>x.id===f.id)!;if(f.expect==="unchanged"&&score.goodReplacedIds.includes(f.id))console.log(`miss: ${f.id} (${f.kind}): ${r.reply}`);}
const out=join(process.cwd(),"..","data-scratch","bench"); mkdirSync(out,{recursive:true});
writeFileSync(join(out,`writeClaimBench-${new Date().toISOString().slice(0,10)}.jsonl`),rawRows.map(r=>JSON.stringify(r)).join("\n")+"\n");
process.exit(score.exitCode);
