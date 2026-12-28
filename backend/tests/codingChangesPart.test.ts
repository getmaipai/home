// W1-E (C3): each finished turn ends with the files it changed (a `changes` part). Written first; fails until parseChangeFiles and the part exist.
import { afterEach, describe, expect, test } from "bun:test";
import { parseChangeFiles } from "@/lib/codingChanges";
import { createCodingSession } from "@/lib/codingSessions";
import { setCodingRuntime, submitTurn, turnFinished } from "@/lib/codingTurns";
import { createPiAgent } from "@/lib/codingPi";
import { listCodingMessages } from "@/lib/codingTranscript";
import type { ExecChunk, ExecInput, ExecSandbox } from "@/lib/codingSandbox";
import { input, owner, startRig, isVersionCheck, versionReply } from "./codingRig";

let rig: ReturnType<typeof startRig>;
afterEach(() => rig?.restore());
async function* play(chunks: ExecChunk[]) { for (const c of chunks) yield c; }

describe("parseChangeFiles", () => {
  test("rows keep their path and counts; a binary counts as zero; junk lines are skipped", () => {
    expect(parseChangeFiles("3\t1\tsrc/a.ts\n-\t-\timg.png\n1\t0\thello.txt\nwarning: no\n")).toEqual([
      { path: "src/a.ts", additions: 3, deletions: 1 },
      { path: "img.png", additions: 0, deletions: 0 },
      { path: "hello.txt", additions: 1, deletions: 0 },
    ]);
    expect(parseChangeFiles("")).toEqual([]);
  });
  test("a path with spaces survives", () => {
    expect(parseChangeFiles("2\t0\tmy notes/a b.md\n")).toEqual([{ path: "my notes/a b.md", additions: 2, deletions: 0 }]);
  });
});

/** A sandbox whose Changes read (an `sh` call that is not the Pi run) answers with `numstat`, and whose agent run says one line and exits. */
function sandboxWith(numstat: () => string): ExecSandbox {
  return {
    start: async () => undefined, stop: async () => undefined, destroy: async () => undefined,
    snapshot: async () => ({ id: "snap-1", files: 0 }), restoreCheckpoint: async () => undefined,
    exec: (i: ExecInput) => (isVersionCheck(i) ? versionReply() : i.argv[0] === "sh" && i.argv[3] !== "pi" ? play([{ stream: "stdout", text: numstat() }, { exit: 0 }]) : play([{ stream: "stdout", text: JSON.stringify({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "Done." } }) + "\n" }, { exit: 0 }])),
  };
}
const deps = (sandbox: ExecSandbox) => ({ sandbox, gatewayUrl: () => "http://192.0.2.1:3000/code/v1", canMintKeys: () => true, sessionKey: async () => "k" });

describe("the files-changed part", () => {
  test("a turn that left edits ends with one changes part naming the files; an identical second turn adds none", async () => {
    rig = startRig();
    const sandbox = sandboxWith(() => "3\t1\tsrc/a.ts\n2\t0\tsrc/b.ts\n1\t0\tc.txt\n4\t4\td.txt\n");
    setCodingRuntime({ agent: createPiAgent(deps(sandbox)), sandbox });
    const a = owner(); const s = createCodingSession(a, input({ mode: "auto_edit", confirm: "allow" }));
    const t1 = submitTurn(a, s.id, "go"); await turnFinished(t1.turn_id); await new Promise((r) => setTimeout(r, 50));
    const changes1 = listCodingMessages(a.id, s.id).flatMap((m) => m.parts).filter((p) => p.type === "changes");
    expect(changes1.length).toBe(1);
    expect(changes1[0]).toMatchObject({ type: "changes", total: 4, files: [{ path: "src/a.ts", additions: 3, deletions: 1 }, { path: "src/b.ts" }, { path: "c.txt" }, { path: "d.txt" }] });
    const t2 = submitTurn(a, s.id, "again"); await turnFinished(t2.turn_id); await new Promise((r) => setTimeout(r, 50));
    expect(listCodingMessages(a.id, s.id).flatMap((m) => m.parts).filter((p) => p.type === "changes").length).toBe(1);
  });
  test("a turn that left nothing adds no changes part", async () => {
    rig = startRig();
    const sandbox = sandboxWith(() => "");
    setCodingRuntime({ agent: createPiAgent(deps(sandbox)), sandbox });
    const a = owner(); const s = createCodingSession(a, input({ mode: "auto_edit", confirm: "allow" }));
    const t = submitTurn(a, s.id, "go"); await turnFinished(t.turn_id); await new Promise((r) => setTimeout(r, 50));
    expect(listCodingMessages(a.id, s.id).flatMap((m) => m.parts).filter((p) => p.type === "changes").length).toBe(0);
  });
});
