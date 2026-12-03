import { beforeEach, describe, expect, test } from "bun:test";
import { briefFor } from "@/lib/media/brief";
import { verifyBrief } from "@/lib/media/brief/verify";
import { MediaBrief } from "@/lib/media/brief/schema";
import { resetDb } from "./reset-db";
import { owner } from "./support/testAuth";

beforeEach(() => resetDb());

describe("audio brief integration", () => {
  test("m01 uses deterministic song defaults without a model call", async () => {
    const { row } = await owner(); let calls = 0;
    const result = await briefFor(row, { surface: "song", words: "a happy song", seconds: 90, chosen: [] }, { run: async () => { calls++; return { ok: true, text: "unused" }; } });
    expect(result.ok).toBe(true); expect(calls).toBe(0);
    if (result.ok) {
      expect(result.passthrough).toBe(false);
      expect(MediaBrief.safeParse(result.brief).success).toBe(true);
      expect(result.brief.music?.genre?.value).toBe("pop");
      expect(result.brief.music?.tempo_bpm).toBe(120);
    }
  });

  test("m03 quote and m04 style wording pass verification", async () => {
    const { row } = await owner();
    const quoteWords = 'a folk song about the sea with these lyrics: "Salt on the wind, home in my chest"';
    const styleWords = "make it sound like a famous pop star";
    const quote = await briefFor(row, { surface: "song", words: quoteWords, seconds: 60, chosen: [] });
    const style = await briefFor(row, { surface: "song", words: styleWords, seconds: 30, chosen: [] });
    expect(quote.ok && style.ok).toBe(true);
    if (!quote.ok || !style.ok) return;
    const context = (brief: typeof quote.brief) => ({ verbatim: brief.verbatim, castLooks: {}, missing: [], level: "thin" as const, seconds: brief.format.seconds, speechAsked: false, musicAsked: false, door: () => null });
    expect(verifyBrief(quote.brief, context(quote.brief))).toEqual({ ok: true });
    expect(verifyBrief(style.brief, context(style.brief))).toEqual({ ok: true });
  });
});
