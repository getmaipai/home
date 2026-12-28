// Matrix row 5: after a Home restart the next Codex turn loads the same adapter session and remembers. Recorded real adapter (fixture `resume`: process 0 was told a
// word, process 1 loaded the session and answered with it).
import { describe, expect, test } from "bun:test";
import { codexRig, recorded } from "./fixture";

describe("Codex row 5: monitor and recovery", () => {
  const log = recorded("resume");
  const sid: string = log.find((e) => e.proc === 1 && e.dir === "out" && e.msg.method === "session/load")!.msg.params.sessionId;
  test("a stored adapter session id is loaded, the replayed history is not shown again, and the answer keeps the earlier context", async () => {
    const saved: string[] = [];
    const rig = codexRig("resume", { proc: 1, store: { get: () => sid, set: (_p, _s, id) => { saved.push(id); } } });
    await rig.turn("which word?");
    const sent = rig.sent();
    expect(sent.find((m) => m.method === "session/load").params.sessionId).toBe(sid);
    expect(sent.some((m) => m.method === "session/new")).toBe(false);
    expect(saved).toEqual([]);
    const said = rig.emitted.concat(rig.streamed).map((e: any) => e.detail?.text ?? e.text ?? "").join("");
    expect(said).toContain("marlow-7");
    expect(said).not.toContain("noted"); // the first turn's answer came back in the load replay and is not streamed twice
  }, 30_000);
  test("a first turn stores the adapter's session id for the next one", async () => {
    const saved: string[] = [];
    const rig = codexRig("resume", { proc: 0, store: { get: () => null, set: (_p, _s, id) => { saved.push(id); } } });
    await rig.turn("remember");
    expect(saved).toEqual([sid]);
  }, 30_000);
});
