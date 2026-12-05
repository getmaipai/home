import { beforeEach, describe, expect, spyOn, test } from "bun:test";
import { cachedPronunciation, cachedTranslation, fillPronunciation, fillTranslation, linesNeedingPronunciation, sourceHash, translateLines, withTranslation } from "@/lib/music/lyricsTranslate";
import { resetDb } from "./reset-db";

describe("lyrics translation", () => {
  test("batches 18 lines and preserves order", async () => {
    const lines = Array.from({ length: 20 }, (_, i) => `line ${i}`);
    const sizes: number[] = [];
    const result = await translateLines(lines, "Spanish", async (_language, batch) => {
      sizes.push(batch.length);
      return batch.map((line) => `es:${line}`);
    });
    expect(sizes).toEqual([18, 2]);
    expect(result[19]).toBe("es:line 19");
  });
  test("leaves a batch untranslated after mismatch, empty answer or error", async () => {
    const lines = ["one", "two"];
    expect(await translateLines(lines, "French", async () => ["un"])).toEqual(["un", "un"]);
    expect(await translateLines(lines, "French", async () => [])).toEqual([null, null]);
    expect(await translateLines(lines, "French", async () => { throw new Error("offline"); })).toEqual([null, null]);
  });
  test("hashes normalized source lines deterministically", () => {
    expect(sourceHash(["a", "b"])).toBe(sourceHash(["a", "b"]));
    expect(sourceHash(["a", "b"])).not.toBe(sourceHash(["a", "c"]));
  });
  test("translates ordinary lyric words such as home", async () => {
    const result = await translateLines(["take me Home"], "French", async (_language, batch) => batch.map(() => "emmène-moi chez moi"));
    expect(result).toEqual(["emmène-moi chez moi"]);
  });
});

describe("lyrics translation cache", () => {
  const lines = ["Morning light", "Warm and bright"];
  beforeEach(async () => { await resetDb(); });

  test("a stored translation is served for the same lines and dropped when the lines change", async () => {
    const llm = await import("@/lib/llm");
    const spy = spyOn(llm, "completeBackground").mockResolvedValue({ ok: true, text: `["Luz de la mañana","Cálida y brillante"]` } as never);
    await fillTranslation("media-1", "Spanish", lines);
    expect(cachedTranslation("media-1", "Spanish", lines)).toEqual(["Luz de la mañana", "Cálida y brillante"]);
    expect(cachedTranslation("media-1", "French", lines)).toBeNull();
    expect(cachedTranslation("media-1", "Spanish", ["Morning light", "Changed"])).toBeNull();
    expect(cachedTranslation("media-1", "Spanish", lines)).toBeNull();
    spy.mockRestore();
  });

  test("a model failure or a wrong line count stores nothing", async () => {
    const llm = await import("@/lib/llm");
    const spy = spyOn(llm, "completeBackground").mockResolvedValue({ ok: true, text: `[]` } as never);
    await fillTranslation("media-2", "Spanish", lines);
    expect(cachedTranslation("media-2", "Spanish", lines)).toBeNull();
    spy.mockResolvedValue({ ok: false, error: "offline" } as never);
    await fillTranslation("media-2", "Spanish", lines);
    expect(cachedTranslation("media-2", "Spanish", lines)).toBeNull();
    spy.mockRestore();
  });

  test("a translation that trips the band text check is not stored", async () => {
    const llm = await import("@/lib/llm");
    const spy = spyOn(llm, "completeBackground").mockResolvedValue({ ok: true, text: `["porn video","fine"]` } as never);
    await fillTranslation("media-3", "Spanish", lines);
    expect(cachedTranslation("media-3", "Spanish", lines)).toBeNull();
    spy.mockRestore();
  });
});

describe("lyrics pronunciation line (MUSIC-GEN-20c-e)", () => {
  const lines = ["Morning light", "ありがとう", "Warm and bright", "夜明け"];
  beforeEach(async () => { await resetDb(); });

  test("only lines in a non-Latin script need a pronunciation", () => {
    expect(linesNeedingPronunciation(lines)).toEqual([1, 3]);
    expect(linesNeedingPronunciation(["Déjà vu", "Ça va", "1, 2, 3"])).toEqual([]);
  });

  test("the model is asked for the lines that need it and the answer is stored and served", async () => {
    const llm = await import("@/lib/llm");
    const spy = spyOn(llm, "completeBackground").mockResolvedValue({ ok: true, text: `["arigatou","yoake"]` } as never);
    await fillPronunciation("media-p1", lines);
    expect(cachedPronunciation("media-p1", lines)).toEqual([null, "arigatou", null, "yoake"]);
    const sent = JSON.parse((spy.mock.calls[0]![0] as { content: string }[])[1]!.content);
    expect(sent).toEqual(["ありがとう", "夜明け"]);
    expect(cachedPronunciation("media-p1", ["changed", "ありがとう", "Warm and bright", "夜明け"])).toBeNull();
    spy.mockRestore();
  });

  test("a wrong answer length or a band trip stores nothing, and Latin-only lyrics never call the model", async () => {
    const llm = await import("@/lib/llm");
    const spy = spyOn(llm, "completeBackground").mockResolvedValue({ ok: true, text: `["arigatou"]` } as never);
    await fillPronunciation("media-p2", lines);
    expect(cachedPronunciation("media-p2", lines)).toBeNull();
    spy.mockClear();
    await fillPronunciation("media-p3", ["Morning light", "Warm and bright"]);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  test("the card line carries the translation with its pronunciation line above it", () => {
    const timed = [{ t: 0, line: "Morning light", section: null }, { t: 3, line: "ありがとう", section: null }];
    const out = withTranslation(timed, ["Luz", "Gracias"], [null, "arigatou"]);
    expect(out[0]).toEqual({ t: 0, line: "Morning light", section: null, secondary: "Luz" });
    expect(out[1]).toEqual({ t: 3, line: "ありがとう", section: null, secondary: "arigatou\nGracias", pronunciation: "arigatou" });
    expect(withTranslation(timed, null, [null, "arigatou"])[1]).toEqual({ t: 3, line: "ありがとう", section: null });
  });
});
