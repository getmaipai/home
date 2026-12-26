// Review nits for the local coder: one approval line for a timed-out ask, the context meter (cache tokens, forgotten with the session), the two copies of a failure
// sentence that name each other, and the compact request behind a context prefix. The idle end's single line is asserted in code_local_r16_watchdog.test.ts.
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { listCodingEvents } from "@/lib/codingEvents";
import { listCodingMessages } from "@/lib/codingTranscript";
import { turnFinished } from "@/lib/codingTurns";
import { __setLocalAskTimeoutForTests, ASK_TIMED_OUT_NOTICE } from "@/lib/codingLocalAskTimeout";
import { isLocalCompactRequest, LOCAL_COMPACT_REQUEST } from "@/lib/codingLocalCompact";
import { __resetLocalContextForTests, forgetLocalContext, localContextMeter, localContextUsed, observeLocal, recordLocalContext } from "@/lib/codingLocalContext";
import { destroyOrOwe, setOwedStore, type OwedEnd, type OwedStore } from "@/lib/codingLocalOrphan";
import { LOCAL_FAILURE_COPY } from "@/lib/codingLocalFailureCopy";
import { commandsScript, localRig, until } from "./codeLocalRig";

let rig: Awaited<ReturnType<typeof localRig>> | undefined;
afterEach(() => { __setLocalAskTimeoutForTests(null); setOwedStore(null); __resetLocalContextForTests(); rig?.restore(); rig = undefined; });

describe("a timed-out ask leaves one approval line", () => {
  test("the trail says timed_out once, with the same fields as any other answer, and the card still reads denied with its plain notice", async () => {
    __setLocalAskTimeoutForTests(60);
    rig = await localRig(commandsScript(["echo one"]));
    const id = await rig.create("ask"); const sent = await rig.say(id, "go");
    await until(async () => { const v = await rig!.view(id); return v.requests[0] && v.session.state === "needs_you" ? v.requests[0] : false; }, "a pending request card");
    await turnFinished(sent.body.turn_id!);
    const lines = listCodingEvents(rig.owner.id, id).filter((e) => e.kind === "approval");
    expect(lines).toHaveLength(1);
    expect(lines[0]!.detail).toMatchObject({ what: "command", answer: "timed_out", scope: "once" });
    const parts = listCodingMessages(rig.owner.id, id).flatMap((m) => m.parts);
    expect(parts.filter((p) => p.type === "approval").map((p) => (p as { status: string }).status)).toEqual(["denied"]);
    expect(parts.find((p) => p.type === "notice")).toMatchObject({ text: ASK_TIMED_OUT_NOTICE });
  });
  test("an ask the person answers records its own answer, not timed_out", async () => {
    rig = await localRig(commandsScript(["echo one"]));
    const id = await rig.create("ask"); const sent = await rig.say(id, "go");
    const card = await until(async () => { const v = await rig!.view(id); return v.requests[0] ?? false; }, "a pending request card");
    await rig.answer(id, card.request_id, { answer: "deny", scope: "once" }); await turnFinished(sent.body.turn_id!);
    expect(listCodingEvents(rig.owner.id, id).filter((e) => e.kind === "approval").map((e) => (e.detail as { answer: string }).answer)).toEqual(["deny"]);
  });
});

describe("the context meter", () => {
  test("it counts everything the next message starts from: input, output and the cache's read and write", () => {
    observeLocal("csess-aaaaaa", { type: "message_end", message: { role: "assistant", usage: { input: 100, output: 20, cacheRead: 300, cacheWrite: 50, totalTokens: 470 } } });
    expect(localContextUsed("csess-aaaaaa")).toBe(470);
    observeLocal("csess-aaaaaa", { type: "message_end", message: { role: "assistant", usage: { input: 10, output: 5 } } }); // a reply with no cache fields still counts
    expect(localContextUsed("csess-aaaaaa")).toBe(15);
    expect(localContextMeter("csess-aaaaaa", 1000)).toEqual({ used: 15, size: 1000 });
  });
  test("a deleted or purged session's reading goes with it", async () => {
    const rows = new Map<string, OwedEnd>();
    const store: OwedStore = { owe: (id, action) => { rows.set(id, { sessionId: id, action, since: "", attempts: 0 }); }, owed: () => [...rows.values()], owedFor: (id) => rows.get(id) ?? null, settled: (id, action) => { if (rows.get(id)?.action === action) rows.delete(id); }, failed: () => undefined };
    setOwedStore(store);
    recordLocalContext("csess-aaaaaa", 500); recordLocalContext("csess-bbbbbb", 700);
    await destroyOrOwe({ stop: async () => undefined, destroy: async () => undefined }, "csess-aaaaaa");
    expect(localContextUsed("csess-aaaaaa")).toBeNull(); expect(localContextUsed("csess-bbbbbb")).toBe(700);
    await expect(destroyOrOwe({ stop: async () => undefined, destroy: async () => { throw new Error("down"); } }, "csess-bbbbbb")).rejects.toThrow(); // even a destroy that fails: the session is gone
    expect(localContextUsed("csess-bbbbbb")).toBeNull();
    forgetLocalContext("csess-never"); // forgetting what was never there is harmless
  });
});

describe("one sentence, two places", () => {
  const root = join(import.meta.dir, "../../..");
  test("the app's stopped row and the backend's failure line name each other, and every local line gives one step", () => {
    expect(readFileSync(join(root, "frontend/src/apps/code/codeTranscript.ts"), "utf8")).toContain("codingLocalFailureCopy.ts");
    expect(readFileSync(join(root, "backend/src/lib/codingLocalFailureCopy.ts"), "utf8")).toContain("frontend/src/apps/code/codeTranscript.ts");
    for (const line of Object.values(LOCAL_FAILURE_COPY)) expect(line).toMatch(/Tap Retry|tap Retry|Ask an admin/);
  });
});

describe("the compact request behind a context prefix", () => {
  const prefix = "Earlier steps were summarized: the thermostat tests pass.\n\nuser: fix the bug\n\nagent: done\n\n";
  test("the bare request, in any case and with spaces, and the request after the compaction context, are the compact request", () => {
    expect(LOCAL_COMPACT_REQUEST).toBe("/compact");
    for (const message of ["/compact", "  /Compact \n", `${prefix}/compact`, `${prefix}  /COMPACT\n`]) expect(isLocalCompactRequest(message)).toBe(true);
  });
  test("a message that only mentions it is not", () => {
    for (const message of ["", "please /compact", "/compact now", "/compactor", `${prefix}please compact`, `${prefix}/compact then fix the bug`, "use /compact\nthen go"]) expect(isLocalCompactRequest(message)).toBe(false);
  });
});
