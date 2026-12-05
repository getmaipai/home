import { describe, expect, test } from "bun:test";
import { buildReferenceProfile, genreKeyFor, ReferenceStore, type ReferenceDeps } from "@/lib/music/lyricReferences";

const titles = ["Copper Window", "Paper Harbor", "Winter Bicycle", "Quiet Lantern"];
const lyrics = [
  "A copper bell rings by the harbor\nThe paper boat drifts under stars",
  "A winter bicycle leans by the gate\nThe small red wagon rolls away",
  "The quiet lantern rests on the table\nA river carries leaves through town",
  "A silver spoon waits beside the window\nThe old train crosses fields at dawn",
];

function depsWith(refuseAt = -1) {
  let searches = 0; let lookups = 0; let sleeps = 0;
  const deps: ReferenceDeps = {
    fetchJson: async () => { searches++; return { recordings: titles.map((title, i) => ({ title: `${title} ${searches}`, length: 180000 + i })) }; },
    lookup: async () => { lookups++; return lookups === refuseAt ? { outcome: "refused" } : { outcome: "hit", text: lyrics[(lookups - 1) % lyrics.length]! }; },
    sleep: async (ms) => { expect(ms).toBeGreaterThanOrEqual(0); sleeps++; }, now: () => 0,
  };
  return { deps, counts: () => ({ searches, lookups, sleeps }) };
}

describe("lyric references", () => {
  test("maps only supported genre words", () => {
    expect(genreKeyFor("a heavy metal song about a storm")).toBe("metal");
    expect(genreKeyFor("make it hip hop")).toBe("hip hop");
    expect(genreKeyFor("lofi beats")).toBeNull();
  });
  test("waits a second before each MusicBrainz search after the first (the real network answers 503 to a faster caller)", async () => {
    const order: string[] = [];
    const f = depsWith(); const base = f.deps;
    const deps: ReferenceDeps = { ...base, fetchJson: async (u) => { order.push("fetch"); return base.fetchJson(u); }, sleep: async (ms) => { order.push(`sleep${ms}`); } };
    await buildReferenceProfile("metal", deps);
    const firstThree = order.slice(0, 1 + 1 + 1);
    expect(firstThree[0]).toBe("fetch");
    const fetchIndexes = order.map((x, i) => x === "fetch" ? i : -1).filter((i) => i >= 0);
    expect(fetchIndexes.length).toBeGreaterThanOrEqual(2);
    for (const i of fetchIndexes.slice(1)) expect(order[i - 1]).toBe("sleep1000");
  });
  test("searches three artists and measures at most four hits each", async () => {
    const f = depsWith(); const result = await buildReferenceProfile("metal", f.deps);
    expect(result?.songs).toBe(12);
    expect(Object.values(result!.profile.sections).flatMap(Object.values).filter((v) => typeof v === "number").every(Number.isFinite)).toBe(true);
    expect(f.counts()).toEqual({ searches: 3, lookups: 12, sleeps: 13 });
  });
  test("stops after refusals", async () => {
    const later = depsWith(5); expect((await buildReferenceProfile("metal", later.deps))?.songs).toBe(4); expect(later.counts().lookups).toBe(5);
    const early = depsWith(2); expect(await buildReferenceProfile("metal", early.deps)).toBeNull(); expect(early.counts().lookups).toBe(2);
  });
  test("returns numeric profile data only", async () => {
    const f = depsWith(); const result = await buildReferenceProfile("metal", f.deps);
    const serialized = JSON.stringify(result);
    for (const text of [...lyrics, ...titles, "Metallica", "Megadeth", "Slayer"]) expect(serialized).not.toContain(text);
  });
  test("expires cached profiles after thirty days", async () => {
    const f = depsWith(); const ref = await buildReferenceProfile("metal", f.deps); let value: string | null = null;
    const store = new ReferenceStore({ read: () => value, write: (text) => { value = text; } });
    store.put("metal", ref!, 1000);
    expect(store.get("metal", 1000 + 30 * 24 * 60 * 60 * 1000)?.songs).toBe(12);
    expect(store.get("metal", 1000 + 31 * 24 * 60 * 60 * 1000)).toBeNull();
  });
});
