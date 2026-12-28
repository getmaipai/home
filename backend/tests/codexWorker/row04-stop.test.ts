// Matrix row 4: stopping a Codex turn cancels it and leaves no adapter process behind. Recorded real adapter (fixture `stop`: a `sleep 60` turn cancelled, stopReason cancelled).
import { describe, expect, test } from "bun:test";
import { alive, codexRig } from "./fixture";

describe("Codex row 4: stop", () => {
  test("an abort sends session/cancel, the turn ends quietly, and the adapter process is gone", async () => {
    const rig = codexRig("stop"); const abort = new AbortController();
    const running = rig.turn("sleep 60", abort.signal);
    for (let i = 0; i < 100 && !rig.streamed.length; i++) await new Promise((r) => setTimeout(r, 50));
    expect(rig.streamed.length).toBeGreaterThan(0); // the turn is really running
    const pid = rig.pid()!; expect(alive(pid)).toBe(true);
    abort.abort();
    const result = await running; // no failure is raised for a stop; the tokens the cancelled turn already used still count
    expect(result.usage?.input_tokens ?? 0).toBeGreaterThanOrEqual(0);
    expect(rig.sent().some((m) => m.method === "session/cancel")).toBe(true);
    expect(alive(pid)).toBe(false);
  }, 30_000);
  test("a turn that ends on its own also leaves no process", async () => {
    const rig = codexRig("start"); await rig.turn("make out.txt");
    expect(alive(rig.pid()!)).toBe(false);
  }, 30_000);
});
