// Matrix row 6: per-turn tokens, and the 5 hour and weekly limits with reset times. Recorded real adapter (fixture `start`).
import { describe, expect, test } from "bun:test";
import { CodingEventBody } from "@maipai/spec/gen/ts/coding-event-body.js";
import { codexLimitsFor, __resetCodexForTests } from "@/lib/codingAcpCodex";
import { answerTo, codexRig, recorded } from "./fixture";

describe("Codex row 6: usage and limits", () => {
  test("the turn reports the adapter's own token counts, and the limits reach the usage stream and the person's limits store", async () => {
    __resetCodexForTests();
    const real = answerTo(recorded("start"), "session/prompt").usage;
    const seen: unknown[] = [];
    const rig = codexRig("start", { hooks: { onLimits: (_p, l) => { seen.push(l); } } });
    const result = await rig.turn("make out.txt");
    expect(result.usage).toEqual({ input_tokens: real.inputTokens, output_tokens: real.outputTokens });
    const usage = rig.streamed.filter((e) => e.kind === "usage");
    for (const e of usage) expect(CodingEventBody.safeParse(e).success).toBe(true);
    expect(usage.some((e) => e.detail.input_tokens === real.inputTokens && e.detail.cached_tokens === real.cachedReadTokens)).toBe(true);
    const limits = usage.flatMap((e) => (e.detail.limits as { window: string; used_percent: number; resets_at?: string }[] | undefined) ?? []);
    expect(limits.map((l) => l.window)).toEqual(["five_hour", "seven_day"]);
    expect(limits.every((l) => l.used_percent >= 0 && !!l.resets_at)).toBe(true);
    expect(codexLimitsFor("p1")!.limits.windows.length).toBe(2);
    expect(seen.length).toBe(2); // read before the turn and again after it
  }, 30_000);
});
