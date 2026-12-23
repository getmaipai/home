import { describe, expect, test } from "bun:test";
import { isStackPause } from "@/lib/pictures/stackPause";
import { checkFinishedAssets } from "@/lib/pictures/finishedCheck";
import { __setAgeCheckRunnerForTests, __resetAgeCheckForTests, type ImageCheck } from "@/lib/pictures/ageCheck";
import { __setChildSafetyRunnerForTests } from "@/lib/pictures/laneGate";

describe("isStackPause", () => {
  test("the Stack's own pause words, a memory or restart code and a refused connection are pauses", () => {
    expect(isStackPause({ facts: { http_status: 503, stack_error: "Picture and video making is paused for a moment while this computer makes room" } })).toBe(true);
    expect(isStackPause({ facts: { http_status: 429, stack_error: "busy", raw_body: "{\"code\":\"no_memory\"}" } })).toBe(true);
    expect(isStackPause({ facts: { http_status: 503, stack_error: "x", raw_body: "{\"code\":\"stack_restarting\"}" } })).toBe(true);
    expect(isStackPause({ failureKind: "unreachable" })).toBe(true);
  });
  test("a refusal, a bad request, an empty answer or no failure is not", () => {
    expect(isStackPause({ facts: { http_status: 409, stack_error: "paused for a moment" } })).toBe(false);
    expect(isStackPause({ facts: { http_status: 503, stack_error: "the model is not installed" } })).toBe(false);
    expect(isStackPause({ error: "no answer" })).toBe(false);
    expect(isStackPause(null)).toBe(false);
  });
});

describe("the finished-art check reports a transient pause only when nothing else went wrong", () => {
  const ok: ImageCheck = { ok: true, verdict: { people_count: 1, apparent_min_age_estimate: 30, label: "adult", is_nude_or_sexual: false, confidence: 1 } as never };
  const asset = (label: string) => ({ label, bytes: new Uint8Array([1, label.length, 3]) });
  const run = (answers: ImageCheck[], lane: "teen" | "child" = "teen") => { let i = 0; __setAgeCheckRunnerForTests(async (images) => images.map(() => answers[i++ % answers.length]!)); return checkFinishedAssets({ assets: [asset("a"), asset("bb")], lane, adultOnly: false, kind: "picture" }); };
  test("paused or memory answers are transient and withheld", async () => {
    expect(await run([{ ok: false, why: "paused" }, ok])).toMatchObject({ ok: false, transient: true, definite: false });
    expect(await run([{ ok: false, why: "memory" }])).toMatchObject({ ok: false, transient: true });
    __resetAgeCheckForTests();
  });
  test("no vision model, a timeout, an unparsed answer or a missing file is not transient", async () => {
    for (const why of ["no_vision", "timeout", "unavailable", "unparsed"] as const) expect(await run([{ ok: false, why }])).toMatchObject({ ok: false, transient: false });
    expect(await run([{ ok: false, why: "paused" }, { ok: false, why: "no_vision" }])).toMatchObject({ transient: false });
    expect(await checkFinishedAssets({ assets: [{ label: "gone" }], lane: "adult", adultOnly: false, kind: "picture" })).toMatchObject({ ok: false, transient: false });
    __resetAgeCheckForTests();
  });
  test("a child lane with a child-safety check that is not a pause is not transient", async () => {
    __setChildSafetyRunnerForTests(async (images) => images.map(() => ({ ok: false, why: "unavailable" })) as never);
    expect(await run([ok], "child")).toMatchObject({ ok: false, transient: false });
    __setChildSafetyRunnerForTests(async (images) => images.map(() => ({ ok: false, why: "paused" })) as never);
    expect(await run([ok], "child")).toMatchObject({ ok: false, transient: true });
    __setChildSafetyRunnerForTests(null); __resetAgeCheckForTests();
  });
});
