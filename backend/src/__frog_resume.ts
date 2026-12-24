import { db } from "@/db";
import { people } from "@/db/schema";
import { eq } from "drizzle-orm";
import { startPackJob, readPackJob, approvePackStage, __setPackDepsForTests } from "@/lib/companionPackMaker";
import { checkCompanionArt } from "@/lib/companionArtCheck";
import { setHouseholdSettingValue } from "@/lib/settings";
import type { PersonRow } from "@/types";
// Logging wrapper only: the real check runs unchanged; its result is printed so a refusal can be diagnosed.
__setPackDepsForTests({ checkArt: async (c, p, a, k, au) => { const r = await checkCompanionArt(c, p, a, k, au); if (!r.ok) console.log("CHECK-NOT-OK", JSON.stringify({ labels: a.map((x) => x.label), r }).slice(0, 1200)); return r; } });
// Real product path: the failed job resumes through startPackJob; no stand-ins, no env patches. Approval C is given when the job waits for it.
setHouseholdSettingValue("engines.stack.url", "http://127.0.0.1:8770");
const actor = db.select().from(people).where(eq(people.id, "frog-owner")).get() as PersonRow;
const cid = "hc-felt-frog";
const eyes = { left: [[406, 178], [440, 146], [478, 176], [440, 212]], right: [[548, 178], [585, 146], [626, 176], [585, 212]] };
const started = await startPackJob({ actor, companionId: cid, stillId: "v-1", shapes: "stylised", box: [400, 278, 230, 45], face_height_px: 235, eyes });
console.log("START", JSON.stringify(started.ok ? { ok: true, resumed: started.resumed } : started));
if (!started.ok) process.exit(3);
let last = "", gaveC = false;
for (;;) {
  await Bun.sleep(3000);
  const r = readPackJob(cid)!;
  const line = `${new Date().toISOString().slice(11, 19)} status=${r.status} waiting=${r.waiting_for} ` + Object.entries(r.stages).map(([k, v]) => `${k}:${v.status}`).join(" ") + ` err=${r.error ?? ""}`;
  if (line.slice(9) !== last.slice(9)) { console.log(line); last = line; }
  if (r.status === "waiting_approval" && r.waiting_for === "C" && !gaveC) { gaveC = true; console.log("APPROVE C", JSON.stringify(await approvePackStage(cid, actor, "C").then((x) => (x.ok ? "ok" : x)))); }
  if (["done", "failed", "cancelled"].includes(r.status)) { console.log("FINAL", JSON.stringify(Object.fromEntries(Object.entries(r.stages).map(([k, v]) => [k, { s: v.status, reasons: v.reasons, report: v.report }]))).slice(0, 6000)); console.log("NOTES", JSON.stringify(r.notes)); break; }
}
process.exit(0);
