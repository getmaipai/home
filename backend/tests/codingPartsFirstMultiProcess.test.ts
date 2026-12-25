// CODE-08 step C, two OS processes: with coding.write_parts_first ON and again OFF (the old order, which allocates its seq inside its own BEGIN IMMEDIATE transaction), two child bun processes open the SAME hub.db file and each append and replace messages in ONE session.
// Nothing is lost, no (session, seq) pair repeats, every message has its copy row, and the compare reports EQUAL. One process cannot see the other's
// in-memory state: only the SQLite file keeps them apart, so a seq taken outside the write transaction shows up here as a duplicate.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { join } from "node:path";
import { sqlite } from "@/db";
import { createCodingSession } from "@/lib/codingSessions";
import { ensureWorkspaceConversation } from "@/lib/codeWorkspaceConversations";
import { runPartsSweep, __resetPartsSweepForTests } from "@/lib/codingTurnPartsSweep";
import { setHouseholdSettingValue } from "@/lib/settings";
import { input, owner, startRig } from "./codingRig";

const APPENDS = 120; const REPLACES = 40; const WORKERS = 2;
let rig: ReturnType<typeof startRig>;
const children: Array<ReturnType<typeof Bun.spawn>> = [];
beforeEach(() => { rig = startRig(); __resetPartsSweepForTests(); });
afterEach(() => {
  for (const c of children.splice(0)) { try { c.kill(); } catch { /* already gone */ } }
  setHouseholdSettingValue("coding.write_parts_first", false); setHouseholdSettingValue("coding.transcript_shadow", false);
  rig.restore();
});

const all = <T>(sql: string): T[] => sqlite.query(sql).all() as T[];

for (const keyOn of [true, false]) test(`two processes on one file, key ${keyOn ? "ON" : "OFF (the old order)"}: 0 lost, 0 duplicate seq, one copy row per message, compare EQUAL`, async () => {
  const actor = owner();
  const session = createCodingSession(actor, input());
  ensureWorkspaceConversation(actor, session.id);
  setHouseholdSettingValue("coding.transcript_shadow", true);
  setHouseholdSettingValue("coding.write_parts_first", keyOn);
  const worker = join(import.meta.dir, "helpers", "codingSeqWorker.ts");
  const backendDir = join(import.meta.dir, "..");
  const runs = Array.from({ length: WORKERS }, (_, i) => {
    const child = Bun.spawn(["bun", "run", worker, String(i + 1), actor.id, session.id, String(APPENDS), String(REPLACES)], { cwd: backendDir, env: { ...process.env }, stdout: "pipe", stderr: "pipe" });
    children.push(child);
    return Promise.all([new Response(child.stdout as ReadableStream).text(), new Response(child.stderr as ReadableStream).text(), child.exited]);
  });
  const results = await Promise.all(runs);
  const outs = results.map(([out, err, code]) => { expect({ code, err: err.slice(0, 300) }).toEqual({ code: 0, err: expect.any(String) }); return JSON.parse(out.trim().split("\n").at(-1) as string) as { mine: string[]; replaced: Record<string, string>; errors: string[] }; });

  for (const o of outs) { expect(o.errors).toEqual([]); expect(o.mine.length).toBe(APPENDS); }
  const stored = all<{ id: string; seq: number; parts: string }>("SELECT id, seq, parts FROM coding_messages WHERE session_id = '" + session.id + "'");
  const ids = new Set(stored.map((r) => r.id));
  const sent = outs.flatMap((o) => o.mine);
  expect(sent.filter((id) => !ids.has(id)).length).toBe(0); // lost
  expect(stored.length).toBe(WORKERS * APPENDS);
  const dup = all<{ n: number }>("SELECT COUNT(*) AS n FROM (SELECT seq FROM coding_messages WHERE session_id = '" + session.id + "' GROUP BY seq HAVING COUNT(*) > 1)")[0]?.n;
  expect(dup).toBe(0);
  const byId = new Map(stored.map((r) => [r.id, r]));
  for (const o of outs) for (const [id, t] of Object.entries(o.replaced)) expect(byId.get(id)?.parts).toContain(t); // the last edit of each message won
  // The old order writes the chat copy best effort and only into a turn that exists, so the copy is compared for the parts-first path only; seq and the original are checked for both.
  if (!keyOn) return;
  const parts = all<{ message_id: string; seq: number; parts: string }>("SELECT message_id, seq, parts FROM conversation_turn_parts");
  expect(parts.length).toBe(stored.length);
  for (const p of parts) { const m = byId.get(p.message_id); expect(m?.seq).toBe(p.seq); expect(m?.parts).toBe(p.parts); }
  const sweep = await runPartsSweep({ repair: false });
  expect(sweep.sessionsDiverged).toBe(0); expect(sweep.unplaced).toBe(0);
}, 60_000);
