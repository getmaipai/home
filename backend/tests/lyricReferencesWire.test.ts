import { afterEach, beforeEach, describe, expect, test, spyOn } from "bun:test";
import * as llm from "@/lib/llm";
import { writeSong } from "@/lib/music/lyricsWriter";
import { __resetSettingsCacheForTests, setHouseholdSettingValue } from "@/lib/settings";
import { settingsValues } from "@/db/schema";
import { eq, and } from "drizzle-orm";
import { db } from "@/db";
import { resetDb } from "./reset-db";

const lyrics = "[Verse]\nRain taps softly on the pane\nWe make a boat and name the rain\n[Chorus]\nSail, little paper boat, sail\nFollow the silver stream and sail\nFloat away with me";
const draft = JSON.stringify({ title: "Iron Road", caption: "English, metal, low voice, guitars, strong, 90 BPM", lyrics, instrumental: false, language: "en", bpm: 90, key: "E minor" });
let completeSpy: ReturnType<typeof spyOn>;
const setEnabled = (enabled: boolean) => { const result = setHouseholdSettingValue("music.lyric_references_online", enabled); if (!result.ok) throw new Error(result.error); __resetSettingsCacheForTests(); };
beforeEach(() => { resetDb(); __resetSettingsCacheForTests(); setEnabled(false); });
afterEach(() => { completeSpy?.mockRestore(); db.delete(settingsValues).where(and(eq(settingsValues.scope, "household"), eq(settingsValues.key, "music.lyric_references_online"))).run(); __resetSettingsCacheForTests(); });
function model() {
  const prompts: Array<Array<{ role: string; content: string }>> = [];
  completeSpy = spyOn(llm, "complete").mockImplementation(async (_kind, messages) => { prompts.push(messages as never); return { ok: true, value: { text: draft, model: "test" } } as never; });
  return prompts;
}
const deps = (override: Record<string, unknown> = {}) => ({
  fetchJson: async () => ({ recordings: [] }), lookup: async () => ({ outcome: "miss" as const }), sleep: async () => {}, now: () => 1_800_000_000_000,
  ...override,
});

describe("lyric reference writer wire", () => {
  test("switch off has no reference calls or guidance", async () => {
    const prompts = model(); let calls = 0;
    await writeSong({ idea: "metal song", seconds: 45, allowReferences: true, referenceDeps: deps({ fetchJson: async () => { calls++; return {}; }, lookup: async () => { calls++; return { outcome: "miss" }; } }) as never });
    expect(calls).toBe(0); expect(prompts[0]![0]!.content).not.toContain("syllables per line");
  });
  test("switch on supplies numeric guidance without artist names or reference lyrics", async () => {
    const prompts = model(); setEnabled(true);
    const records = (url: string) => ({ recordings: Array.from({ length: 5 }, (_, i) => ({ title: `Ref Song ${i} ${url.slice(-4)}`, length: 180000 })) });
    const outcome = { outcome: "hit" as const, text: "[Verse]\nStone walls hold through the rain\nSteel doors ring again\n[Chorus]\nWe watch the northern gate\nWe keep the iron straight" };
    const result = await writeSong({ idea: "metal song", seconds: 45, allowReferences: true, referenceDeps: deps({ fetchJson: records, lookup: async () => outcome, sleep: async () => {} }) as never });
    expect(result.ok).toBe(true);
    const system = prompts[0]![0]!.content;
    expect(system).toContain("syllables per line"); expect(system).toMatch(/rhyme/);
    expect(system).not.toContain("Metallica"); expect(system).not.toContain("Iron Maiden"); expect(system).not.toContain("Black Sabbath"); expect(system).not.toContain("Stone walls hold through the rain");
  });
  test("disallowed caller never looks up references even when the switch is on", async () => {
    const prompts = model(); setEnabled(true); let calls = 0;
    await writeSong({ idea: "metal song", seconds: 45, allowReferences: false, referenceDeps: deps({ fetchJson: async () => { calls++; return {}; }, lookup: async () => { calls++; return { outcome: "miss" }; } }) as never });
    expect(calls).toBe(0); expect(prompts[0]![0]!.content).not.toContain("syllables per line");
  });
  test("reference fetch failure still attempts the normal writer prompt", async () => {
    const prompts = model(); setEnabled(true);
    const result = await writeSong({ idea: "metal song", seconds: 45, allowReferences: true, referenceDeps: deps({ fetchJson: async () => { throw new Error("offline"); } }) as never });
    expect(prompts.length).toBeGreaterThan(0);
  });
  test("second same-genre write within thirty days reuses stored profile", async () => {
    const prompts = model(); setEnabled(true); let fetches = 0;
    const current = Date.now();
    const recordings = async () => { fetches++; return { recordings: [0, 1, 2, 3].map((i) => ({ title: `Song ${i}`, length: 180000 })) }; };
    const shared = deps({ fetchJson: recordings, lookup: async () => ({ outcome: "hit" as const, text: "[Verse]\nStone walls hold through the rain\nSteel doors ring again\n[Chorus]\nWe watch the northern gate\nWe keep the iron straight" }), sleep: async () => {}, now: () => current });
    await writeSong({ idea: "metal song", seconds: 45, allowReferences: true, referenceDeps: shared as never });
    await writeSong({ idea: "thrash metal song", seconds: 45, allowReferences: true, referenceDeps: shared as never });
    expect(fetches).toBe(3); expect(prompts[1]![0]!.content).toContain("syllables per line");
  });
});
