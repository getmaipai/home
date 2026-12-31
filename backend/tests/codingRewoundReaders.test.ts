// CODE-REWIND readers: the context figure ignores turns a rewind hides (Undo brings them back), and each fresh worker history removes the session's older ones.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCodingSession } from "@/lib/codingSessions";
import { appendCodingMessage } from "@/lib/codingTranscript";
import { __resetCodingWindowCacheForTests, sessionContext } from "@/lib/codingContext";
import { PRUNE_OLD_HISTORY_SH } from "@/lib/codingPi";
import { input, owner, startRig } from "./codingRig";

let rig: ReturnType<typeof startRig>; let base = "";
beforeEach(() => { rig = startRig(); base = mkdtempSync(join(tmpdir(), "rw-readers-")); __resetCodingWindowCacheForTests(); });
afterEach(() => { rig.restore(); rmSync(base, { recursive: true, force: true }); });

describe("the context figure", () => {
  test("a rewound turn's engine numbers and text do not count; after Undo they do", async () => {
    const a = owner(); const s = createCodingSession(a, input());
    appendCodingMessage({ sessionId: s.id, personId: a.id, role: "user", parts: [{ type: "text", text: "x".repeat(400) }] });
    const second = appendCodingMessage({ sessionId: s.id, personId: a.id, role: "user", parts: [{ type: "text", text: "y".repeat(4000) }] });
    appendCodingMessage({ sessionId: s.id, personId: a.id, role: "system", parts: [{ type: "usage", input: 9000, output: 500 }] });
    expect(await sessionContext(a, s.id)).toMatchObject({ used_tokens: 9500, source: "engine" });
    const marker = appendCodingMessage({ sessionId: s.id, personId: a.id, role: "system", parts: [{ type: "rewind", from_seq: second.seq, to_seq: second.seq + 1, checkpoint_id: null, safety_checkpoint_id: null }] });
    expect(await sessionContext(a, s.id)).toMatchObject({ used_tokens: 100, source: "estimate" });
    appendCodingMessage({ sessionId: s.id, personId: a.id, role: "system", parts: [{ type: "rewind", from_seq: second.seq, to_seq: second.seq + 1, checkpoint_id: null, safety_checkpoint_id: null, undo_of: marker.id }] });
    expect(await sessionContext(a, s.id)).toMatchObject({ used_tokens: 9500, source: "engine" });
  });
});

describe("older worker histories", () => {
  const sh = (cwd: string, sessionHistory: string) => spawnSync("sh", ["-c", PRUNE_OLD_HISTORY_SH], { cwd, env: { PATH: process.env.PATH ?? "", PI_SESSION_DIR: sessionHistory }, encoding: "utf8" });
  test("a fresh history removes only the older histories of its own session", () => {
    const mine = join(base, "sess-a"); const other = join(base, "sess-b");
    for (const d of ["history", "history-1", "history-2", "history-3", "extensions"]) { mkdirSync(join(mine, d), { recursive: true }); writeFileSync(join(mine, d, "f"), "x"); }
    mkdirSync(join(other, "history"), { recursive: true }); writeFileSync(join(other, "history", "f"), "x");
    const res = sh(base, join(mine, "history-2"));
    expect(res.status).toBe(0);
    expect(existsSync(join(mine, "history-2", "f"))).toBe(true); // the current one stays
    expect(existsSync(join(mine, "history"))).toBe(false); expect(existsSync(join(mine, "history-1"))).toBe(false); // older ones go
    expect(existsSync(join(mine, "history-3", "f"))).toBe(true); // a newer one is never touched
    expect(existsSync(join(mine, "extensions", "f"))).toBe(true); // not a history folder
    expect(existsSync(join(other, "history", "f"))).toBe(true); // another session's folder
  });
  test("it never fails the round: a missing folder or a bad path exits 0 and removes nothing", () => {
    expect(sh(base, join(base, "nope", "history-4")).status).toBe(0);
    expect(sh(base, "").status).toBe(0);
    expect(existsSync(base)).toBe(true);
  });
  test("the launch script runs it", async () => {
    const { piCommand } = await import("@/lib/codingPi");
    expect(piCommand("m", false, []).join(" ")).toContain(PRUNE_OLD_HISTORY_SH);
  });
});
