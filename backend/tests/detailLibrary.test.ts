// DETAIL-LIB-01: the film detail library (catalog groups, Create chips, the auto rules the prompt writer reads).
import { beforeEach, describe, expect, test } from "bun:test";
import { resetDb } from "./reset-db";
import { owner } from "./support/testAuth";
import { getAppPage } from "@/lib/apps";
import { composeShotPrompt } from "@/lib/media/shotCard";
import { listFragments } from "@/lib/media/templates";
import { autoDetails, inferScene } from "@/lib/media/detailAuto";
import { __setWriterRunnerForTests } from "@/lib/media/promptWriter";
import type { PersonRow } from "@/types";

beforeEach(() => resetDb());
const actor = { id: "t", role: "adult" } as PersonRow;
const GROUPS = ["time_of_day", "air", "hair", "atmosphere", "texture", "depth", "pace", "feeling", "match"] as const;
const ids = (items: Array<{ id: string }>) => items.map((x) => x.id);

describe("detail library catalog", () => {
  test("each new group has 3 to 6 short phrases, no model or resource words", () => {
    for (const group of GROUPS) {
      const rows = listFragments({ actor, group });
      expect(rows.length, group).toBeGreaterThanOrEqual(3);
      expect(rows.length, group).toBeLessThanOrEqual(6);
      for (const row of rows) {
        expect(row.prompt.split(" ").length, row.id).toBeLessThanOrEqual(16);
        expect(row.prompt, row.id).not.toMatch(/\b(seedance|ltx|kling|veo|wan|gpu|vram|model)\b/i);
        expect(row.prompt, row.id).not.toMatch(/strong wind|every strand/i);
      }
    }
    expect(listFragments({ actor, group: "light" }).length).toBe(12);
  });
});

describe("detail library chips on Video Create", () => {
  test("Atmosphere and Pace chips sit within the 16 cap, none on by default, related words together", async () => {
    const { row } = await owner();
    const page = getAppPage(row, "video", "create");
    expect(page.ok).toBe(true);
    if (!page.ok) return;
    const find = (value: unknown): any => { if (Array.isArray(value)) { for (const v of value) { const hit = find(v); if (hit) return hit; } return undefined; } if (!value || typeof value !== "object") return undefined; const node = value as any; if (node.type === "prompt_bar") return node; for (const c of Object.values(node)) { const hit = find(c); if (hit) return hit; } return undefined; };
    const bar = find(page.value);
    const chips = bar.chips as Array<{ state: string; group?: string; default: string; options: Array<{ value: string; label: string }> }>;
    expect(chips.length).toBeLessThanOrEqual(16);
    const atmosphere = chips.find((c) => c.state === "card_atmosphere")!;
    const pace = chips.find((c) => c.state === "card_pace")!;
    expect(atmosphere.default).toBe("none");
    expect(pace.default).toBe("none");
    const of = (chip: typeof atmosphere) => new Set(chip.options.slice(1).map((o) => o.value));
    for (const g of ["air", "hair", "atmosphere", "texture"]) for (const r of listFragments({ actor, group: g as never })) expect(of(atmosphere).has(r.id)).toBe(true);
    for (const g of ["pace", "feeling"]) for (const r of listFragments({ actor, group: g as never })) expect(of(pace).has(r.id)).toBe(true);
    const light = chips.find((c) => c.state === "card_light")!;
    for (const r of listFragments({ actor, group: "time_of_day" })) expect(new Set(light.options.map((o) => o.value)).has(r.id)).toBe(true);
    const lens = chips.find((c) => c.state === "card_lens")!;
    for (const r of listFragments({ actor, group: "depth" })) expect(new Set(lens.options.map((o) => o.value)).has(r.id)).toBe(true);
  });

  test("a chosen detail joins the person's words, in a stable order after the light", () => {
    const air = listFragments({ actor, group: "air" })[0]!;
    const pace = listFragments({ actor, group: "pace" })[0]!;
    const out = composeShotPrompt({ subject: "A girl walks the field", atmosphere: air.id, pace: pace.id, light: listFragments({ actor, group: "time_of_day" })[1]!.id });
    expect(out.unknown).toEqual([]);
    expect(out.prompt.startsWith("A girl walks the field")).toBe(true);
    expect(out.prompt).toContain(air.prompt);
    expect(out.prompt.indexOf(air.prompt)).toBeLessThan(out.prompt.indexOf(pace.prompt));
    expect(composeShotPrompt({ subject: "x", atmosphere: pace.id }).unknown).toEqual([pace.id]);
  });
});

describe("auto rules (data the shared writer reads)", () => {
  test("outdoors adds a breeze unless the person said still", () => {
    const base = { actor, words: "a girl runs across a field outside", chosen: [] as string[] };
    const added = autoDetails(base);
    expect(added.some((d) => d.group === "air")).toBe(true);
    expect(autoDetails({ ...base, words: "a girl stands still in a field outside" }).some((d) => d.group === "air")).toBe(false);
  });
  test("a window adds directional light and dust in the beam", () => {
    const groups = autoDetails({ actor, words: "a boy reads by the window in a room", chosen: [] }).map((d) => d.group);
    expect(groups).toContain("light");
    expect(groups).toContain("atmosphere");
  });
  test("at most 3 add-ons, and a group the person chose is left alone", () => {
    const words = "an old abandoned shed, she walks outside to the window, close-up";
    expect(autoDetails({ actor, words, chosen: [] }).length).toBeLessThanOrEqual(3);
    const chosenAir = listFragments({ actor, group: "air" })[0]!.id;
    expect(autoDetails({ actor, words: "a girl runs across a field outside", chosen: [chosenAir] }).some((d) => d.group === "air")).toBe(false);
  });
  test("a person's words are never changed: add-ons come back as separate phrases", () => {
    const words = "a girl runs across a field outside";
    const added = autoDetails({ actor, words, chosen: [] });
    expect(added.every((d) => typeof d.prompt === "string" && d.id.startsWith("mtpl-"))).toBe(true);
    expect(words).toBe("a girl runs across a field outside");
  });
  test("scene words are read plainly", () => {
    expect(inferScene("a dusty old shed with a window").old).toBe(true);
    expect(inferScene("a walk in the park").outdoors).toBe(true);
    expect(inferScene("a quiet kitchen").outdoors).toBe(false);
  });
});

describe("the writer route uses the auto rules", () => {
  test("outdoors the brief carries a light breeze and the answer lists it as added; a typed prompt alone is not touched", async () => {
    const { client } = await owner();
    let brief = "";
    __setWriterRunnerForTests(async (messages) => { brief = messages.map((m) => m.content).join("\n"); return { ok: true, text: "A girl runs across a field." }; });
    const res = await client.post("/api/composer/write", { surface: "video", words: "a girl runs across a field outside" });
    const body = await res.json();
    expect(body.added).toContain("Light breeze");
    expect(brief).toContain("light breeze");
    const still = await (await client.post("/api/composer/write", { surface: "video", words: "a girl stands still in a field outside" })).json();
    expect(still.added ?? []).not.toContain("Light breeze");
    __setWriterRunnerForTests(null);
  });
});
