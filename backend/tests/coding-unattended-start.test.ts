// A run that works alone is the local coder on this home: it cycles and commits on its own branch here. Elsewhere it would not, so it is not started.
import { afterEach, describe, expect, test } from "bun:test";
import { createCodingSession } from "@/lib/codingSessions";
import { __resetCodingTurnsForTests, setCodingRuntime } from "@/lib/codingTurns";
import { fakeAgent } from "./codingFakes";
import { startRig, input, owner } from "./codingRig";

let rig: ReturnType<typeof startRig>;
afterEach(() => { __resetCodingTurnsForTests(); rig?.restore(); });

describe("starting a run that works alone", () => {
  test("is refused for an outside agent", () => {
    rig = startRig(); setCodingRuntime({ agent: fakeAgent().agent, sandbox: {} as never });
    expect(() => createCodingSession(owner(), input({ mode: "unattended", confirm: "allow", worker: "claude-code" }) as never)).toThrow(/works alone/i);
  });
  test("still needs the second yes", () => {
    rig = startRig(); setCodingRuntime({ agent: fakeAgent().agent, sandbox: {} as never });
    expect(() => createCodingSession(owner(), input({ mode: "unattended" }) as never)).toThrow(/Allow/);
  });
});
