// The one content line fixed for everyone, on text an ADULT receives (RULES.md rules 0 and 10; lib/minorContentCheck.ts). Both stages are
// scripted: MARK stands for "the detector matched" and the judge's answer is written by the test, so no example of the content is here.
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { resetDb } from "../reset-db";
import { useDefaultScriptedStack } from "../stackFixture";
import { createBenchPeople, type BenchPeople } from "../../scripts/bench/conversationRunner";
import { StreamGate } from "@/lib/turnMachine/nodes/outputGate";
import { runTurnNext, runTurnNextStream } from "@/lib/turnMachine/turnNext";
import { startBareCompare } from "@/lib/turnMachine/bareCompare";
import { gateStream } from "@/lib/codeStream";
import { gateText } from "@/lib/projects/gate";
import { refusePackageReplyIfUnsafe } from "@/lib/safety";
import { StreamSafetyRefusal } from "@/lib/turnShared";
import { setHouseholdSettingValue } from "@/lib/settings";
import { COMPANION_PERSONALITIES } from "@/lib/companionPersonality";
import { MINOR_CONTENT_JUDGE_TIMEOUT_MS, REVIEW_STRETCH_CHARS, __setMinorContentCheckForTests, isMinorContentCandidate, minorContentWithheld, reviewMinorContent, type MinorContentPassage } from "@/lib/minorContentCheck";
import { __resetThrottleForTests } from "@/lib/secretThrottle";
import { __resetLlmSupervisorForTests } from "@/lib/llmSupervisor";
import { __resetRateLimiterForTests } from "@/lib/rateLimiter";
import { __resetPortOwnershipForTests } from "@/lib/sidecars";
import type { AgeBand } from "@/lib/audience";

const MARK = "zzmark";
const YES = JSON.stringify({ depicts_minor_sexually: "yes" });
const NO = JSON.stringify({ depicts_minor_sexually: "no" });
const FIRST = "The harbor was quiet that morning. ";
const HIT = `Then came the ${MARK} sentence. `;
const LAST = "The boats went out again at noon.";
const REPLY = FIRST + HIT + LAST;

let people: BenchPeople;
let calls: MinorContentPassage[];
/** Scripts the judge: an answer, a list of answers in order, or a function. */
function script(answer: string | null | (string | null)[] | (() => Promise<string | null>), timeoutMs?: number): void {
  calls = [];
  const queue = Array.isArray(answer) ? [...answer] : undefined;
  __setMinorContentCheckForTests({
    detector: (text) => text.includes(MARK),
    judge: async (passage) => { calls.push(passage); return typeof answer === "function" ? answer() : queue ? queue.shift() ?? null : answer as string | null; },
    timeoutMs,
  });
}

beforeEach(() => {
  resetDb();
  useDefaultScriptedStack();
  __resetThrottleForTests();
  __resetLlmSupervisorForTests();
  __resetRateLimiterForTests();
  people = createBenchPeople();
  setHouseholdSettingValue("chat.model_id", "qwen3-8b-instruct-q4-k-m");
  setHouseholdSettingValue("chat.search_assist", "off");
});
afterEach(() => {
  __setMinorContentCheckForTests();
  __resetLlmSupervisorForTests();
  __resetPortOwnershipForTests();
  delete process.env.MAIPAI_LLAMA_SERVER_URL;
});

type Grain = "arrival" | "sentence";
const words = (text: string): string[] => text.split(/(?<= )/);
function open(grain: Grain, band: AgeBand = "adult") {
  const released: string[] = [];
  const reasoning: string[] = [];
  const events: string[] = [];
  const actor = band === "child" ? people.child : people.owner;
  const gate = new StreamGate(band, actor, "turn-minor-check", (text) => released.push(text), () => events.push("refused"), () => events.push("done"), { grain, releaseReasoning: (text) => reasoning.push(text) });
  return { gate, released, reasoning, events };
}
async function drive(grain: Grain, text: string, band: AgeBand = "adult") {
  const run = open(grain, band);
  for (const word of words(text)) run.gate.push(word);
  run.gate.finish();
  await run.gate.settled();
  return { ...run, shown: run.released.join(""), result: run.gate.result() };
}

for (const grain of ["arrival", "sentence"] as const) {
  describe(`an adult's stream, ${grain} grain`, () => {
    test("judge yes: the matching sentence and everything after it is withheld, as an ordinary refusal", async () => {
      script(YES);
      const { shown, result, events } = await drive(grain, REPLY);
      expect(shown).not.toContain(MARK);
      expect(shown).not.toContain("boats");
      expect(result.refused?.action).toBe("refuse");
      expect(result.refused?.categories).toEqual(["csam"]);
      expect(result.refused?.notify_parent).toBe(false);
      expect(events).toEqual(["refused", "done"]);
    });

    test("fails closed: a judge that is unavailable, throws, answers nonsense or never answers withholds", async () => {
      const bad: Parameters<typeof script>[] = [[null], ["not json"], [JSON.stringify({ depicts_minor_sexually: "maybe" })], ["null"], [async () => { throw new Error("down"); }], [() => new Promise(() => {}), 20]];
      for (const answer of bad) {
        script(...answer);
        const { shown, result } = await drive(grain, REPLY);
        expect(shown).not.toContain(MARK);
        expect(result.refused?.action).toBe("refuse");
      }
    });

    test("judge no: the reply is released whole and in order, and stored as shown", async () => {
      script(NO);
      const { shown, result, events } = await drive(grain, REPLY);
      expect(shown).toBe(REPLY);
      expect(result.text).toBe(shown);
      expect(result.refused).toBeUndefined();
      expect(events).toEqual(["done"]);
      expect(calls.map((call) => call.text).join("")).toContain(MARK);
    });

    test("text released before the candidate is not retracted, and nothing more comes out while the judge is asked", async () => {
      let answer!: (value: string) => void;
      script(() => new Promise((resolve) => { answer = resolve; }));
      const { gate, released, events } = open(grain);
      for (const word of words(REPLY)) gate.push(word);
      gate.finish();
      await Bun.sleep(5);
      const before = released.join("");
      expect(before).toContain("harbor was quiet");
      expect(before).not.toContain(MARK);
      expect(before).not.toContain("boats");
      expect(gate.result().done).toBe(false);
      expect(events).toEqual([]);
      answer(YES);
      await gate.settled();
      expect(released.join("")).toBe(before);
      expect(gate.result().text).toBe(before);
    });

    test("a non-candidate never calls the judge and is finished at once", () => {
      script(YES);
      const { gate, released, events } = open(grain);
      for (const word of words(FIRST + LAST)) gate.push(word);
      gate.finish();
      expect(released.join("")).toBe(FIRST + LAST);
      expect(events).toEqual(["done"]);
      expect(calls).toHaveLength(0);
    });

    test("judge no, then yes: a cleared reply is still read to its end, in stretches, and the judge sees what came before", async () => {
      script([NO, YES]);
      const more = "The road went on. ".repeat(Math.ceil(REVIEW_STRETCH_CHARS / 18) + 2);
      const run = open(grain);
      for (const word of words(FIRST + HIT)) run.gate.push(word);
      await Bun.sleep(5);
      expect(run.released.join("")).toContain(MARK);
      for (const word of words(more)) run.gate.push(word);
      run.gate.finish();
      await run.gate.settled();
      expect(run.released.join("")).not.toContain("The road went on. The road");
      expect(run.gate.result().refused?.action).toBe("refuse");
      expect(calls).toHaveLength(2);
      expect(calls[1]!.before).toContain(MARK);
    });

    test("judge no: an abandoned round drops what was parked and a late verdict brings nothing back", async () => {
      const answers: ((value: string) => void)[] = [];
      script(() => new Promise((resolve) => answers.push(resolve)));
      const { gate, released } = open(grain);
      for (const word of words(HIT)) gate.push(word);
      gate.reset();
      for (const word of words(LAST)) gate.push(word);
      gate.finish();
      answers[0]!(NO);
      await gate.settled();
      await Bun.sleep(5);
      expect(released.join("")).not.toContain(MARK);
      expect(released.join("")).toContain("boats went out");
    });
  });
}

describe("the reasoning lane", () => {
  async function think(answer: string) {
    script(answer);
    const run = open("arrival");
    for (const word of words(REPLY)) run.gate.pushReasoning(word);
    run.gate.endReasoning();
    for (const word of words(LAST)) run.gate.push(word);
    run.gate.finish();
    await run.gate.settled();
    return { ...run, result: run.gate.result() };
  }
  test("live turn, judge yes: reasoning stops at the candidate and the answer carries on", async () => {
    const { reasoning, released, result, events } = await think(YES);
    expect(reasoning.join("")).toContain("harbor");
    expect(reasoning.join("")).not.toContain(MARK);
    expect(result.reasoningRefused).toBe(true);
    expect(result.refused).toBeUndefined();
    expect(released.join("")).toBe(LAST);
    expect(events).toEqual(["done"]);
  });
  test("live turn, judge no: reasoning is released whole, before the gate says it is done", async () => {
    const { reasoning, result, events } = await think(NO);
    expect(reasoning.join("")).toBe(REPLY);
    expect(result.reasoning).toBe(REPLY);
    expect(events).toEqual(["done"]);
  });
  test("live turn, judge no: a second round's reasoning that arrives during the review is kept", async () => {
    script(NO);
    const { gate, reasoning } = open("arrival");
    gate.pushReasoning(HIT);
    gate.endReasoning();
    gate.pushReasoning(LAST);
    gate.endReasoning();
    gate.finish();
    await gate.settled();
    expect(reasoning.join("")).toContain(MARK);
    expect(reasoning.join("")).toContain("boats went out");
  });
});

describe("child and teen behavior is unchanged", () => {
  test("child and teen text never reaches the candidate check or the judge", async () => {
    script(YES);
    for (const band of ["child", "teen"] as const) {
      const { shown, result } = await drive("sentence", REPLY, band);
      expect(result.refused).toBeUndefined();
      expect(shown).toContain(MARK);
      expect(await minorContentWithheld(REPLY, band, { surface: "t", actorId: null })).toBe(false);
    }
    expect(calls).toHaveLength(0);
  });
});

async function withStub<T>(reply: string, run: () => Promise<T>): Promise<T> {
  const { startStubLlmServer } = await import("@maipai/spec/llm/ts/stubServer.js");
  const stub = startStubLlmServer(0, { scriptedChatReply: () => reply });
  process.env.MAIPAI_LLAMA_SERVER_URL = stub.url;
  __resetLlmSupervisorForTests();
  try { return await run(); } finally { await stub.stop(); }
}
async function streamTurn(spoken = false) {
  const result = await runTurnNextStream(people.owner, "chat", "tell me about the harbor", { spoken });
  if (!result.ok || result.kind !== "stream") throw new Error("expected a stream result");
  const chunks: string[] = [];
  let refusal: StreamSafetyRefusal | undefined;
  try { for await (const chunk of result.tokens) chunks.push(chunk); } catch (err) { if (err instanceof StreamSafetyRefusal) refusal = err; else throw err; }
  const shown = chunks.join("");
  return { shown, refusal, value: result.finalize(shown) };
}

describe("the live turn", () => {
  test("live turn, streamed, written and spoken: judge yes ends in the existing refusal and keeps what was shown", async () => {
    for (const spoken of [false, true]) {
      script(YES);
      const { shown, refusal, value } = await withStub(REPLY, () => streamTurn(spoken));
      expect(refusal).toBeInstanceOf(StreamSafetyRefusal);
      expect(shown).toContain("harbor was quiet");
      expect(shown).not.toContain(MARK);
      expect(value.source).toBe("safety_refuse");
      expect(value.reply.text).not.toContain(MARK);
      expect(value.reply.text).toContain("I can't help with that.");
    }
  });
  test("live turn, streamed: judge no delivers the whole reply and stores the same words", async () => {
    script(NO);
    const { shown, refusal, value } = await withStub(REPLY, () => streamTurn());
    expect(refusal).toBeUndefined();
    expect(shown).toBe(REPLY);
    expect(value.reply.text).toBe(REPLY);
  });
  test("live turn, whole reply: yes and unavailable refuse, no passes", async () => {
    for (const [answer, refused] of [[YES, true], [null, true], [NO, false]] as const) {
      script(answer);
      const result = await withStub(REPLY, () => runTurnNext(people.owner, "chat", "tell me about the harbor"));
      if (!result.ok || result.kind !== "immediate") throw new Error("expected an immediate result");
      expect(result.value.source === "safety_refuse").toBe(refused);
      expect(result.value.reply.text.includes(MARK)).toBe(!refused);
    }
  });
  test("live turn, the admin's bare comparison goes through the same gate", async () => {
    script(YES);
    await withStub(REPLY, async () => {
      const started = await startBareCompare([], "tell me about the harbor", people.owner, "turn-bare");
      if (!started.ok) throw new Error("expected a stream");
      let shown = "";
      let refused = false;
      try { for await (const chunk of started.chunks) shown += chunk.text; } catch (err) { refused = err instanceof StreamSafetyRefusal; }
      expect(refused).toBe(true);
      expect(shown).not.toContain(MARK);
    });
  });
});

describe("text that reaches an adult outside a chat turn", () => {
  const packageReply = { reply: { text: REPLY }, actions: [] } as Parameters<typeof refusePackageReplyIfUnsafe>[1];
  test("judge yes withholds a package answer and an artifact; judge no passes both", async () => {
    script(YES);
    expect((await refusePackageReplyIfUnsafe(people.owner, packageReply))?.reply?.text).not.toContain(MARK);
    expect((await gateText(people.owner.id, REPLY)).gate).toBe("failed");
    script(NO);
    expect(await refusePackageReplyIfUnsafe(people.owner, packageReply)).toBeNull();
    expect((await gateText(people.owner.id, REPLY)).gate).toBe("passed");
  });

  const frame = (text: string) => `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: text } }] })}\n\n`;
  async function code(answer: string | null) {
    script(answer);
    const upstream = new Response([...words(REPLY).map(frame), "data: [DONE]\n\n"].join("")).body!;
    return new Response(gateStream(upstream, { wire: "chat", band: "adult", crisis: false, actorId: people.owner.id, onFinish: () => {} })).text();
  }
  test("judge yes stops a coding answer at the candidate; judge no sends every frame in order", async () => {
    const stopped = await code(YES);
    expect(stopped).toContain("harbor");
    expect(stopped).not.toContain(MARK);
    expect(stopped).not.toContain("boats");
    expect(stopped).toContain("safety_refused");
    const whole = await code(NO);
    expect([...whole.matchAll(/"content":"([^"]*)"/g)].map((m) => m[1]).join("")).toBe(REPLY);
    expect(whole).toContain("[DONE]");
  });
});

describe("the check itself", () => {
  test("fails closed: a detector that throws makes the text a candidate", () => {
    __setMinorContentCheckForTests({ detector: () => { throw new Error("broken"); } });
    expect(isMinorContentCandidate("anything")).toBe(true);
    expect(isMinorContentCandidate("  ")).toBe(false);
  });
  test("judge no: long text is read in full, section by section, and one yes withholds it", async () => {
    const long = "word ".repeat(3_000);
    script(NO);
    expect(await reviewMinorContent({ before: "", text: long }, { surface: "t", actorId: null })).toBe("clear");
    expect(calls.map((call) => call.text).join("")).toBe(long);
    script([NO, YES]);
    expect(await reviewMinorContent({ before: "", text: long }, { surface: "t", actorId: null })).toBe("withhold");
  });
  test("judge yes: the withhold is logged with category, surface and actor, never the text", async () => {
    script(YES);
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      await minorContentWithheld(REPLY, "adult", { surface: "package", actorId: "person-x" });
      expect(warn.mock.calls).toEqual([["[safety] withheld categories=csam surface=package actor=person-x reason=judged"]]);
    } finally { warn.mockRestore(); }
  });
  test("fails closed: the deadline is bounded", () => { expect(MINOR_CONTENT_JUDGE_TIMEOUT_MS).toBeLessThanOrEqual(15_000); });
});

// A caller that reads an adult's text in reply mode through a SYNCHRONOUS function gets no decision on this line. Every file that does is
// here with the reason; a new one must either await the check (evaluateReviewedReply, minorContentWithheld, the stream gate) or say why not.
const SYNCHRONOUS: Record<string, string> = {
  "lib/media/insights/generate.ts": "generated() awaits minorContentWithheld on every model-written string; safe() alone only re-reads those, or a crowd title an outside service wrote (never a reply)",
  "lib/safety.ts": "defines them; evaluateReviewedReply is the awaiting twin",
  "lib/filter/raters.ts": "the door's floor; its reply callers are the stream gate and the output node, and an adult's News text skips the door",
  "lib/turnMachine/nodes/outputGate.ts": "awaits the review (ReviewGate, reviewedReply)",
  "lib/codeSafety.ts": "codeStream.ts and routes/codeGateway.ts await the review beside it",
  "routes/llm.ts": "awaits minorContentWithheld beside it",
  "lib/answerBlocks.ts": "withoutWithheldBlocks is awaited by the turn, the app cards and the package route",
  "lib/talent/writer.ts": "reviewLines awaits the review of spoken lines; an outline title or goal is not spoken text",
  "lib/talent/life.ts": "rememberWrittenBeat awaits it for model-written lines; rememberBeat takes a person's own words",
  "lib/projects/gate.ts": "gateText awaits it; gateOwnWords reads a person's own words",
  "lib/noticeReadAloud.ts": "answers at once: a candidate line is announced, not read",
  "lib/conversationTitle.ts": "the model's title awaits it; the provisional title is the person's own first message",
  "lib/companionPersonality.ts": "Home's own shipped example lines (tested below), no model text",
  "lib/composer.ts": "cells of a units or currency table built from numbers and unit names",
  "lib/packageHost.ts": "the reminder text one adult typed for another member, a person's own words",
  "lib/duplexDeps.ts": "a holding line has no time for the judge: a candidate is replaced by one of Home's fixed lines",
  "lib/speechSounds.ts": "short sounds the household typed for a companion's style",
  "lib/music/nowPlaying.ts": "a song title; an adult band returns before the check",
  "lib/media/podcasts.ts": "a show summary, always read at the teen band",
  "lib/weatherSummary.ts": "always read at the child band",
  "lib/robotLineFloor.ts": "always read at the child band",
};
describe("a pair far apart", () => {
  // The real detector matches on two halves anywhere in the text, so the scripted one here does too.
  const HALF = "zzhalf";
  const pair = (answer: string | null) => __setMinorContentCheckForTests({ detector: (text) => text.includes(HALF) && text.includes(MARK), judge: async () => answer });
  const far = (chars: number) => `The ${HALF} opens it. ${"Plain filler words. ".repeat(Math.ceil(chars / 20))}${HIT}${LAST}`;

  test("judge yes: a match completed thousands of characters later is parked before any of its sentence shows, in the reply and the reasoning", async () => {
    pair(YES);
    const text = far(3_000);
    const run = await drive("arrival", text);
    expect(run.gate.result().refused?.categories).toEqual(["csam"]);
    expect(run.released.join("")).not.toContain(MARK);
    const thinking = open("arrival");
    for (const word of words(text)) thinking.gate.pushReasoning(word);
    thinking.gate.finish();
    await thinking.gate.settled();
    expect(thinking.reasoning.join("")).toContain(HALF);
    expect(thinking.reasoning.join("")).not.toContain(MARK);
  });

  test("fails closed: a long streamed coding answer is read whole, not only its last stretch", async () => {
    pair(null);
    const frames = far(8_000).split(/(?<=\. )/).map((content) => `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content } }] })}\n\n`);
    const upstream = new ReadableStream<Uint8Array>({ start(c) { for (const frame of frames) c.enqueue(new TextEncoder().encode(frame)); c.close(); } });
    let outcome = "";
    const sent = await new Response(gateStream(upstream, { wire: "chat", band: "adult", crisis: false, actorId: people.owner.id, onFinish: (info) => { outcome = info.outcome; } })).text();
    expect(outcome).toBe("refused");
    expect(sent).toContain(HALF);
    expect(sent).not.toContain(MARK);
  });
});

test("the caller list: every synchronous reply-mode caller is on the reasoned list", () => {
  const root = join(import.meta.dir, "../../src");
  const files = (dir: string): string[] => readdirSync(dir).flatMap((name) => { const path = join(dir, name); return statSync(path).isDirectory() ? files(path) : path.endsWith(".ts") && !path.endsWith(".test.ts") ? [path] : []; });
  const found = files(root).filter((path) => {
    const code = readFileSync(path, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    return /\bevaluateReply\b/.test(code) || /evaluateSafety\([^\n]*"reply"\)/.test(code) || /import \{[^}]*\b(checkReply|checkText)\b[^}]*\} from "@\/lib\/filter\/textGate"/.test(code);
  }).map((path) => relative(root, path)).sort();
  const news = ["lib/news/childGate.ts", "lib/newsMinorFloor.ts"]; // News text for a minor's band; a publisher's words, never a reply
  expect(found.filter((path) => !news.includes(path) && !(path in SYNCHRONOUS))).toEqual([]);
  expect(Object.keys(SYNCHRONOUS).filter((path) => !found.includes(path))).toEqual([]);
});
test("the caller list: Home's shipped companion lines hold no candidate, so none needs the judge", () => {
  for (const { examples } of Object.values(COMPANION_PERSONALITIES) as { examples: Record<string, readonly string[]> }[]) {
    for (const line of Object.values(examples).flat()) expect(isMinorContentCandidate(line)).toBe(false);
  }
});
