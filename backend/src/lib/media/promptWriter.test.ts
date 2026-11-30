import { describe, expect, test } from "bun:test";
import { buildWriterMessages, cleanWritten, writePrompt, WRITER_NOT_READY_LINE, type WriterInput } from "@/lib/media/promptWriter";

const base: WriterInput = {
  surface: "video", words: "a dog runs", cast: [{ name: "Bruno", description: "a small brown terrier with a white chest" }],
  place: "a beach at dawn", look: "Film grain", chips: ["Low angle", "Golden hour"], seconds: 8, previous: "", audio: true,
};

describe("buildWriterMessages", () => {
  test("carries every input and names the paragraph order, with audio last only when the engine reports audio", () => {
    const text = buildWriterMessages(base).map((m) => m.content).join("\n");
    for (const part of ["a dog runs", "Bruno", "small brown terrier", "a beach at dawn", "Film grain", "Low angle", "8 seconds"]) expect(text).toContain(part);
    expect(text.toLowerCase()).toContain("subject, action, setting, camera, light, style");
    expect(text.toLowerCase()).toContain("sound");
    const silent = buildWriterMessages({ ...base, audio: false }).map((m) => m.content).join("\n");
    expect(silent.toLowerCase()).toContain("no sound");
  });
  test("an empty prompt still builds, and a film shot carries the previous shot", () => {
    const text = buildWriterMessages({ ...base, surface: "film", words: "", previous: "Bruno digs in the sand." }).map((m) => m.content).join("\n");
    expect(text).toContain("Bruno digs in the sand.");
    expect(text.toLowerCase()).toContain("nothing typed");
  });
  test("never names a model", () => {
    expect(buildWriterMessages(base).map((m) => m.content).join(" ")).not.toMatch(/ltx|wan|qwen|flux|gpt/i);
  });
});

describe("cleanWritten", () => {
  test("one paragraph, no label, no quotes", () => {
    expect(cleanWritten('Prompt: "A dog runs.\n\nIt jumps."')).toBe("A dog runs. It jumps.");
  });
  test("empty stays empty", () => { expect(cleanWritten("  \n ")).toBe(""); });
});

describe("writePrompt", () => {
  const ok = async () => ({ ok: true as const, text: "A small terrier runs along a beach at dawn." });
  test("returns the written text", async () => {
    const r = await writePrompt(base, { run: ok, check: () => null });
    expect(r).toEqual({ ok: true, text: "A small terrier runs along a beach at dawn." });
  });
  test("the written text goes through the same check as typed text", async () => {
    const seen: string[] = [];
    const r = await writePrompt(base, { run: ok, check: (t) => { seen.push(t); return "child_content"; } });
    expect(seen[0]).toContain("terrier");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("child_content");
  });
  test("engine not ready gives one plain line", async () => {
    const r = await writePrompt(base, { run: async () => ({ ok: false as const, unavailable: true as const }), check: () => null });
    expect(r).toEqual({ ok: false, status: 503, code: "not_ready", line: WRITER_NOT_READY_LINE });
  });
  test("empty model answer is not ready, not an empty prompt", async () => {
    const r = await writePrompt(base, { run: async () => ({ ok: true as const, text: "  " }), check: () => null });
    expect(r.ok).toBe(false);
  });
});
