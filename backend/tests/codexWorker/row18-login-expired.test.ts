// Matrix row 18: the login runs out in the middle of a turn. The turn stops cleanly with "connect your account again", no process is left, the Codex session
// is kept, and after the person connects again the next message carries on in the same session. The error shape is the real adapter's own
// "Authentication required" (-32000, fixture `failure-signed-out`), answered to a prompt here because a login cannot be made to run out on demand.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { codingFailureLine } from "@/lib/codingFailureCopy";
import { alive, answerTo, codexRig, recorded, replayLaunch } from "./fixture";

const reasonOf = async (run: Promise<unknown>): Promise<string> => { try { await run; return "no failure"; } catch (e) { return String((e as { reason?: string }).reason ?? e); } };
const real = answerTo(recorded("failure-signed-out"), "quota/status");

describe("Codex row 18: the login runs out mid-turn", () => {
  test("the turn stops as 'not signed in', the session id is kept, and the next turn after reconnecting loads the same session", async () => {
    expect(real.code).toBe(-32000);
    const kept = new Map<string, string>(); const store = { get: (_p: string, s: string) => kept.get(s) ?? null, set: (_p: string, s: string, id: string) => { kept.set(s, id); } };
    const log = join(mkdtempSync(join(tmpdir(), "codex-expired-")), "sent.ndjson");
    const expired = codexRig("start", { store, launch: () => ({ ...replayLaunch("start"), env: { REPLAY_LOG: log, REPLAY_OK: "session/set_config_option", REPLAY_FAIL: `session/prompt:${real.code}:${real.message}` } }) });
    expect(await reasonOf(expired.turn("make out.txt", undefined, "csess-row18a"))).toBe("outside_login");
    const lines = readFileSync(log, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
    expect(lines.some((l) => l.method === "session/prompt")).toBe(true); // it was mid-turn, not refused at the start
    const pid = lines.find((l) => l.pid !== undefined).pid as number;
    for (let i = 0; i < 40 && alive(pid); i++) await new Promise((r) => setTimeout(r, 50));
    expect(alive(pid)).toBe(false);
    expect(codingFailureLine("outside_login")).toMatch(/Settings, Account, Connected accounts/);
    const sid = kept.get("csess-row18a"); expect(sid).toBeTruthy();

    const again = codexRig("resume", { proc: 1, store });
    await again.turn("carry on", undefined, "csess-row18a");
    expect(again.sent().find((m) => m.method === "session/load").params.sessionId).toBe(sid);
    expect(again.sent().some((m) => m.method === "session/new")).toBe(false);
  }, 30_000);
});
