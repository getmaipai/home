// Matrix row 17, the Codex part of the watchdog: a turn that goes quiet (measured on the real adapter: with the network gone a prompt hangs for minutes
// with no word) is stopped with a plain line and leaves no process. A turn that is waiting for the person's answer is not a hung turn.
import { describe, expect, test } from "bun:test";
import { codingFailureLine } from "@/lib/codingFailureCopy";
import { alive, codexRig, replayLaunch } from "./fixture";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const reasonOf = async (run: Promise<unknown>): Promise<string> => { try { await run; return "no failure"; } catch (e) { return String((e as { reason?: string }).reason ?? e); } };

describe("Codex row 17: watchdog", () => {
  test("a prompt that never answers is stopped after the quiet time, with a line that says what to do, and the adapter process is gone", async () => {
    const log = join(mkdtempSync(join(tmpdir(), "codex-hang-")), "sent.ndjson");
    const rig = codexRig("start", { quietMs: 400, launch: () => ({ ...replayLaunch("start"), env: { REPLAY_LOG: log, REPLAY_OK: "session/set_config_option", REPLAY_HANG: "session/prompt" } }) });
    const at = Date.now();
    expect(await reasonOf(rig.turn("say ok"))).toBe("outside_network");
    expect(Date.now() - at).toBeLessThan(8_000);
    const pid = readFileSync(log, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).find((l) => l.pid !== undefined).pid as number;
    for (let i = 0; i < 40 && alive(pid); i++) await new Promise((r) => setTimeout(r, 50));
    expect(alive(pid)).toBe(false);
    expect(codingFailureLine("outside_network")).toMatch(/could not reach.*Retry/);
  }, 30_000);
  test("a turn held at an ask is not a hung turn: the quiet time does not run while the person decides", async () => {
    const rig = codexRig("permission", { quietMs: 300 });
    rig.host.permit = async (r) => { rig.asked.push(r); await new Promise((res) => setTimeout(res, 1500)); return "allow"; };
    expect(await reasonOf(rig.turn("call home_ping"))).toBe("no failure");
    expect(rig.asked.length).toBe(1);
  }, 30_000);
});
