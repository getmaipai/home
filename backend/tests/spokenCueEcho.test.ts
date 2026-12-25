// COMPANION-PROMPT-01 (outside the switch): when a quick reaction was spoken for this turn, a main reply that starts by saying it again in other words loses that first sentence before it reaches speech.
import { afterEach, describe, expect, test } from "bun:test";
import type { TurnSignal } from "@maipai/spec/gen/ts/turn-signal.js";
import type { SafetyResult } from "@maipai/spec/gen/ts/safety-result.js";
import { __resetQuickReactionForTests, __setQuickReactionRunnerForTests } from "@/lib/quickReaction";
import { StatusChannel } from "@/lib/statusChannel";
import { streamTurnEvents } from "@/routes/turn";
import type { TurnStreamResult } from "@/lib/turnShared";

afterEach(() => __resetQuickReactionForTests());

function fakeResult(chunks: readonly string[]): Extract<TurnStreamResult, { ok: true; kind: "stream" }> {
  const status = new StatusChannel();
  status.close();
  async function* tokens(): AsyncGenerator<string, SafetyResult | undefined, void> {
    await new Promise((r) => setTimeout(r, 40));
    for (const c of chunks) yield c;
    return undefined;
  }
  return {
    ok: true, kind: "stream", conversationId: "conv-echo", turnId: "turn-echo", signal: { primary_act: "inform" } as unknown as TurnSignal,
    startedAt: Date.now(), cueSuppressed: false, bannedPhrases: [], status, tokens: tokens(),
    finalize: (replyText: string) => ({ reply: { text: replyText }, source: "model", safety: { flagged: false, categories: [], action: "allow", notify_parent: false, matched_signals: [], checked_at: "2026-12-25T00:00:00.000Z" }, conversation_id: "conv-echo", turn_id: "turn-echo" }),
  } as never;
}

async function run(reaction: string, chunks: readonly string[]): Promise<{ cue: string | undefined; spoken: string }> {
  __setQuickReactionRunnerForTests((async () => ({ ok: true, text: reaction })) as never);
  const events: { type: string; text?: string }[] = [];
  for await (const event of streamTurnEvents(fakeResult(chunks), "test-person", 5, undefined, false, undefined, "adult", undefined, undefined, { spokenTurn: true, utterance: "I got the job!", stillCueGapMs: 5000 })) events.push(event as never);
  return { cue: events.find((e) => e.type === "spoken_cue")?.text, spoken: events.filter((e) => e.type === "delta").map((e) => e.text).join("") };
}

describe("a reply that repeats the spoken reaction", () => {
  test("loses its first sentence when it says the reaction again in other words", async () => {
    const out = await run("REACT: That is wonderful news.", ["That is genuinely wonderful ", "news. I hope the role ", "is everything you wanted."]);
    expect(out.cue).toBe("That is wonderful news.");
    expect(out.spoken.trim()).toBe("I hope the role is everything you wanted.");
  });
  test("loses an identical first sentence", async () => {
    const out = await run("REACT: Oh no.", ["Oh no. ", "Is the car somewhere safe?"]);
    expect(out.spoken.trim()).toBe("Is the car somewhere safe?");
  });
  test("keeps a first sentence that only shares a word", async () => {
    const out = await run("REACT: That is rough.", ["That is a lot to carry on a Friday. ", "Take it slow."]);
    expect(out.spoken).toBe("That is a lot to carry on a Friday. Take it slow.");
  });
  test("keeps the whole reply when no reaction was spoken", async () => {
    const out = await run("NONE", ["That is wonderful news. ", "Tell me more."]);
    expect(out.cue).toBeUndefined();
    expect(out.spoken).toBe("That is wonderful news. Tell me more.");
  });
  test("keeps a reply that is only the repeated sentence, so the person still hears an answer", async () => {
    const out = await run("REACT: Oh no.", ["Oh no."]);
    expect(out.spoken.trim()).toBe("Oh no.");
  });
});
