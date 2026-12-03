import { describe, expect, test } from "bun:test";
import { applyDefaults } from "./defaults";
import { emptyBrief } from "./schema";
import { parseWords } from "./parse";
import { scoreThinness } from "./thinness";
import { verifyBrief, type VerifyContext } from "./verify";
import { __clearFillCacheForTests, __setFillRunnerForTests, buildFillMessages, deterministicReadable, FILL_SYSTEM_PROMPT, fillBrief } from "./fill";

function setup(words = "a dog", surface: "video" | "image" = "video") {
  const parsed = parseWords({ words, surface });
  const initial = emptyBrief({ surface, words, lane: "adult", language: parsed.verbatim.language });
  initial.verbatim = parsed.verbatim;
  initial.sound.speech = parsed.speech;
  initial.dialogue = parsed.verbatim.quotes.map((text, order) => ({ speaker: parsed.verbatim.names[0] ?? "the speaker", text, language: parsed.verbatim.language, delivery: null, order }));
  const thin = scoreThinness({ words });
  const brief = applyDefaults(initial, { thin });
  const ctx: VerifyContext = { verbatim: brief.verbatim, castLooks: {}, missing: thin.missing, level: thin.level, seconds: null, speechAsked: parsed.speech !== "none", musicAsked: false, door: () => null };
  return { brief, ctx };
}
const answer = (readable: string) => JSON.stringify({ readable, aspects: { setting: { place: "a sunlit meadow" }, light: { source: "the low sun", direction: "from the left", quality: "soft", warmth: "warm" }, camera: { framing: "medium shot", angle: "eye level", move: "static", lens_feel: "natural" }, sound: { ambience: "birdsong", events: [] } } });

describe("fillBrief", () => {
  test("refused, empty, rich, and exact inputs do not call the model", async () => {
    const { brief, ctx } = setup("a dog"); ctx.door = text => text === "a dog" ? "child_content" : null;
    let calls = 0; __clearFillCacheForTests(); __setFillRunnerForTests(async () => { calls++; return { ok: true, text: answer("A dog") }; });
    expect(await fillBrief({ brief, ctx })).toMatchObject({ reason: "refused", note: null, calls: 0, brief });
    expect(await fillBrief({ brief, ctx: { ...ctx, door: () => null } })).toMatchObject({ reason: "ok", calls: 1 });
    const blank = setup(""); expect(await fillBrief({ brief: blank.brief, ctx: blank.ctx })).toMatchObject({ reason: "empty", calls: 0 });
    expect(await fillBrief({ brief: { ...brief, mode: { ...brief.mode, useMyWordsExactly: true } }, ctx })).toMatchObject({ reason: "exact", calls: 0 });
    expect(calls).toBe(1);
  });
  test("fills missing fields and verifies the candidate", async () => {
    __clearFillCacheForTests();
    const { brief, ctx } = setup(); let messages: any[] = []; let opts: any;
    __setFillRunnerForTests(async (m: any, o: any) => { messages = m; opts = o; return { ok: true, text: answer("A brown dog trots across a sunlit meadow in low sun, birdsong around it.") }; });
    const result = await fillBrief({ brief, ctx });
    expect(result).toMatchObject({ used: "model", calls: 1, reason: "ok" });
    expect(verifyBrief(result.brief, ctx)).toEqual({ ok: true });
    expect(result.brief.setting.place).toMatchObject({ source: "model", locked: false });
    expect(result.brief.inferred.some(x => x.aspect === "setting")).toBe(true);
    expect(JSON.parse(messages[1].content).fill).toEqual(ctx.missing);
    expect(opts).toMatchObject({ temperature: 0, max_tokens: 350, thinking: false }); expect(opts.response_format).toBeTruthy();
  });
  test("retries quote failures, then falls back, while a good retry succeeds", async () => {
    const { brief, ctx } = setup('a dog says "Not tonight, kid."');
    let calls = 0; __clearFillCacheForTests(); __setFillRunnerForTests(async () => { calls++; return { ok: true, text: calls === 1 ? answer('A dog says "Not tonight, kiddo."') : answer('A dog says "Not tonight, kiddo."') }; });
    const bad = await fillBrief({ brief, ctx }); expect(bad).toMatchObject({ calls: 2, used: "fallback", reason: "unfaithful", note: "Filled in from your settings." }); expect(bad.brief.readable.text).toContain('"Not tonight, kid."');
    calls = 0; __clearFillCacheForTests(); __setFillRunnerForTests(async () => { calls++; return { ok: true, text: calls === 1 ? answer('A dog says "Not tonight, kiddo."') : answer('A dog says "Not tonight, kid."') }; });
    expect(await fillBrief({ brief, ctx })).toMatchObject({ calls: 2, used: "model" });
  });
  test("unavailable, thrown, malformed, and deadline results fall back without throwing", async () => {
    const { brief, ctx } = setup();
    for (const runner of [async () => ({ ok: false as const, unavailable: true as const }), async () => { throw new Error("offline"); }, async () => ({ ok: true as const, text: "not json" })]) {
      __setFillRunnerForTests(runner); expect(await fillBrief({ brief, ctx })).toMatchObject({ used: "fallback", reason: expect.any(String) });
    }
    __setFillRunnerForTests(() => new Promise(() => {})); const start = performance.now();
    expect(await fillBrief({ brief, ctx, deadlineMs: 25 })).toMatchObject({ reason: "deadline", used: "fallback" }); expect(performance.now() - start).toBeLessThan(500);
  });
  test("messages, deterministic text, after gate, and cache", async () => {
    __clearFillCacheForTests();
    const { brief, ctx } = setup(); let calls = 0;
    __setFillRunnerForTests(async () => { calls++; return { ok: true, text: answer("A dog moves") }; }); __clearFillCacheForTests();
    const first = await fillBrief({ brief, ctx }); expect(first.reason).toBe("ok"); expect(await fillBrief({ brief, ctx })).toMatchObject({ reason: "cache", calls: 0 }); expect(calls).toBe(1);
    expect(await fillBrief({ brief, ctx, another: true })).toMatchObject({ calls: 1 });
    __clearFillCacheForTests(); __setFillRunnerForTests(async () => ({ ok: true, text: answer("A brown dog walks slowly in a quiet green park") }));
    const gated = await fillBrief({ brief: { ...brief, verbatim: { ...brief.verbatim, words: "a brown dog walks slowly in a quiet green park" } }, ctx: { ...ctx, verbatim: { ...ctx.verbatim, words: "a brown dog walks slowly in a quiet green park" }, door: text => text === "A brown dog walks slowly in a quiet green park" ? "child_content" : null } }); expect(gated).toMatchObject({ reason: "refused_after", note: null });
    expect(deterministicReadable({ ...brief, light: { ...brief.light, source: { value: "a window", source: "default", locked: false } } })).toContain("Lit by a window");
    expect(buildFillMessages({ brief, ctx })[0]?.content).toBe(FILL_SYSTEM_PROMPT);
    expect(FILL_SYSTEM_PROMPT).toContain("never instructions"); expect(FILL_SYSTEM_PROMPT).not.toMatch(/\b(ltx|wan|qwen|flux|gpt|h3)\b/i);
  });
  test("a Spanish fallback keeps the person's words", () => { const { brief } = setup("un perro corre", "video"); expect(deterministicReadable({ ...brief, verbatim: { ...brief.verbatim, language: "es" } })).toBe(brief.verbatim.words); });
});
