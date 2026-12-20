// TRUTH-08: when a turn fails after streaming has begun, the server-side log
// line names the turn and the error's own name, so one failure can be matched
// to its trace. The message text stays out of that line: no prompt words, no
// person name, no host.
import { describe, expect, test, beforeEach, afterEach, spyOn } from "bun:test";
import type { TurnSignal } from "@maipai/spec/gen/ts/turn-signal.js";
import type { SafetyResult } from "@maipai/spec/gen/ts/safety-result.js";
import { resetDb } from "./reset-db";
import { owner } from "./support/testAuth";
import { streamTurnEvents } from "@/routes/turn";
import { StatusChannel } from "@/lib/statusChannel";
import type { TurnStreamResult } from "@/lib/turnShared";

beforeEach(() => resetDb());

/** A mid-stream failure with a message carrying a marker string, so the test
 * can tell what the log line kept (the turn id, the error's name) from what it
 * dropped (the message). */
class NovaCrash extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NovaCrash";
  }
}

const MARKER = "sage-at-example.com";

async function* failingTokens(): AsyncGenerator<string, SafetyResult | undefined, void> {
  yield "Comets ";
  yield "are made of ice.";
  throw new NovaCrash(`socket to ${MARKER} closed mid-reply`);
}

function streamResult(turnId: string): Extract<TurnStreamResult, { ok: true; kind: "stream" }> {
  const status = new StatusChannel();
  status.close();
  return {
    ok: true,
    kind: "stream",
    conversationId: "conv-truth08",
    turnId,
    signal: { primary_act: "inform" } as unknown as TurnSignal,
    startedAt: Date.now(),
    cueSuppressed: false,
    bannedPhrases: [],
    status,
    tokens: failingTokens(),
    finalize: (replyText: string) => ({
      reply: { text: replyText },
      source: "model",
      safety: { flagged: false, categories: [], action: "allow", notify_parent: false, matched_signals: [], checked_at: "2026-10-04T00:00:00.000Z" },
      conversation_id: "conv-truth08",
      turn_id: turnId,
    }),
  };
}

describe("[turn/stream] failed mid-stream", () => {
  let errors: ReturnType<typeof spyOn>;
  afterEach(() => errors.mockRestore());

  test("the log line carries the turn id and the error's name, and not the message", async () => {
    await owner();
    errors = spyOn(console, "error").mockImplementation(() => undefined);
    const events: Array<{ type: string; text?: string }> = [];
    for await (const event of streamTurnEvents(streamResult("turn-truth08"), "person-truth08")) events.push(event);

    const line = errors.mock.calls.map((call: unknown[]) => call.map((arg) => String(arg)).join(" ")).find((text: string) => text.includes("[turn/stream] failed mid-stream:"));
    expect(line).toBeDefined();
    expect(line).toContain("turn-truth08");
    expect(line).toContain("NovaCrash");
    expect(line).not.toContain(MARKER);
  });

  test("the stream itself still sends what streamed before the failure, then one error event", async () => {
    await owner();
    errors = spyOn(console, "error").mockImplementation(() => undefined);
    const events: Array<{ type: string; text?: string }> = [];
    for await (const event of streamTurnEvents(streamResult("turn-truth08b"), "person-truth08b")) events.push(event);

    expect(events.filter((event) => event.type === "delta").map((event) => event.text)).toEqual(["Comets ", "are made of ice."]);
    expect(events.filter((event) => event.type === "error")).toHaveLength(1);
    expect(events.some((event) => event.type === "done")).toBe(false);
  });
});