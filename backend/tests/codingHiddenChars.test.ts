// An ask that holds invisible, zero-width, bidi or control characters cannot be allowed: the card could read as something else than what would run.
import { afterEach, describe, expect, test } from "bun:test";
import { createCodingSession } from "@/lib/codingSessions";
import { answerQuestion, submitTurn, turnFinished } from "@/lib/codingTurns";
import { listCodingMessages } from "@/lib/codingTranscript";
import { answerHostRequest, pendingRequestsFor } from "@/lib/codingBridge";
import { hasHiddenChars, showHiddenChars } from "@/lib/hiddenChars";
import { input, owner, settled, startRig } from "./codingRig";

let rig: ReturnType<typeof startRig>;
afterEach(() => rig?.restore());

describe("hidden characters", () => {
  test.each([
    ["right-to-left override", "cat a\u202etxt"], ["zero width space", "rm -r src\u200b"], ["escape control", "echo \u001b[2K"], ["carriage return", "echo ok\rrm x"],
    ["soft hyphen", "a\u00adb"], ["byte order mark", "\ufeffls"], ["arabic letter mark", "ls \u061c"], ["line separator", "ls\u2028rm"], ["tag letter", "ls\u{E0041}"], ["hangul filler", "a\u3164"],
    ["bare variation selector", "a\ufe0f"],
  ])("%s is hidden", (_name, text) => expect(hasHiddenChars(text)).toBe(true));
  test.each(["bun test", "line one\nline two\tend", "caf\u00e9 \u2014 ok", "git commit -m 'done \u2714\ufe0f'", "Screenshot 3.00\u202fPM.png"])("%s is not hidden", (text) => expect(hasHiddenChars(text)).toBe(false));
  test("each is written as its code", () => expect(showHiddenChars("a\u202eb\u{E0041}")).toBe("a\u27e8U+202E\u27e9b\u27e8U+E0041\u27e9"));
});

describe("an ask with a hidden character", () => {
  test.each([
    ["command", { effect: "command" as const, detail: { command: "rm notes\u202e.txt" } }],
    ["read-only command, which would otherwise run without a card", { effect: "command" as const, detail: { command: "cat notes\u202e.txt" } }],
    ["path", { effect: "file_write" as const, detail: { path: "src/a\u200b.ts" } }],
    ["host", { effect: "host_new" as const, detail: { host: "example\u200d.com" } }],
    ["file a delete lists", { effect: "file_write" as const, detail: { path: "src" }, change: { kind: "delete" as const, complete: true, count: 1, unsaved: ["a\u202e.ts"] } }],
  ])("is refused as an allow, and can still be denied: %s", async (_name, ask) => {
    const answers: string[] = [];
    rig = startRig({ script: async (host) => { answers.push(await host.permit(ask)); } });
    const a = owner(); const s = createCodingSession(a, input({ mode: "ask" }));
    const sent = submitTurn(a, s.id, "go"); await settled();
    const [req] = pendingRequestsFor(a.id, s.id);
    expect(() => answerHostRequest(a, s.id, req!.request_id, "allow")).toThrow("hidden characters");
    expect(() => answerHostRequest(a, s.id, req!.request_id, "allow", "session")).toThrow("hidden characters");
    expect(pendingRequestsFor(a.id, s.id)).toHaveLength(1);
    answerHostRequest(a, s.id, req!.request_id, "deny", "once", "use a plain name"); await settled();
    expect(answers).toEqual(["deny"]);
    rig.agent.finishAll(); await turnFinished(sent.turn_id);
  });
});

describe("a question with a hidden character", () => {
  test("a ready-made answer is refused; the person's own words are taken", async () => {
    rig = startRig({ script: async (host) => { host.emit({ kind: "question", question: "Delete a\u202e.ts?", options: ["Yes ", "No"] }); } });
    const a = owner(); const s = createCodingSession(a, input({ mode: "ask" }));
    const sent = submitTurn(a, s.id, "go"); await settled();
    const [card] = listCodingMessages(a.id, s.id).flatMap((m) => m.parts).filter((p) => p.type === "question");
    const id = card!.type === "question" ? card!.request_id : "";
    expect(() => answerQuestion(a, s.id, id, "Yes")).toThrow("hidden characters");
    rig.agent.finishAll(); await turnFinished(sent.turn_id);
    const own = answerQuestion(a, s.id, id, "No, rename it first");
    await settled(); rig.agent.finishAll(); if ("turn_id" in own) await turnFinished(own.turn_id!);
  });
});
