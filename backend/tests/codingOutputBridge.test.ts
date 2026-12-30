// PREP-31 slice 7: the bridge keeps a cut tail's full text in the store, redacted, and counts it against the person's storage.
import { afterEach, describe, expect, test } from "bun:test";
import { createTurnHost, OUTPUT_KEEP } from "@/lib/codingBridge";
import { heldBytes } from "@/lib/codingImport";
import { readCommandOutput } from "@/lib/codingOutputStore";
import { createCodingSession } from "@/lib/codingSessions";
import { listCodingMessages } from "@/lib/codingTranscript";
import { input, owner, startRig } from "./codingRig";

let rig: ReturnType<typeof startRig>;
afterEach(() => rig?.restore());
const token = ["maipai", "A1b2C3d4E5f6", "G7h8J9k0L1m2N3p4Q5r6"].join("_");

describe("kept command output through the bridge", () => {
  test("a long output keeps its full text and no credential, even across the tail cut", async () => {
    rig = startRig();
    const me = owner();
    const session = createCodingSession(me, input({ mode: "ask" }));
    const host = createTurnHost({ sessionId: session.id, personId: me.id, signal: new AbortController().signal });
    const before = await heldBytes(me.id, "");
    const output = `${"a\n".repeat(20_000)}${token}${"b".repeat(OUTPUT_KEEP - 10)}`; // the tail cut falls inside the token
    host.emit({ kind: "command", command: "bun test", exit_code: 1, duration_ms: 5, output });
    const part = listCodingMessages(me.id, session.id).flatMap((m) => m.parts).find((p) => p.type === "tool")!;
    if (part.type !== "tool") throw new Error("no tool part");
    expect(part.output).not.toContain(token.slice(-8));
    const full = readCommandOutput(session.id, part.output_ref!)!;
    expect(full.bytes).toBe(part.output_bytes!);
    expect(full.text).not.toContain(token.slice(-8));
    expect(await heldBytes(me.id, "")).toBeGreaterThanOrEqual(before + full.bytes);
  });
});
