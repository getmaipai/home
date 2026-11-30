// DRAFT-FIRST-01: Generate makes the cheapest level first; "Make this one better" improves that exact take. Which way it does so is said plainly,
// the seed stays hidden and on the take, and the button states its own time from this hub's clips only (never a model name, never money).
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PACKAGES_DIR } from "@/lib/paths";
import { higherLabel, betterLabel, makeThisOneBetter, nextLevel, STACK_SAME_SEED_RERENDER, type BetterDeps } from "../src/lib/videos/draftFirst";
import { medianMinutes } from "../src/lib/videos/estimate";

const source = (tier: "standard" | "boost" | "max", seed: number | null = 424242) => ({ id: "vj-1", kind: "generate", state: "done", prompt: "p", request: { tier, seed }, files: [{ id: "f1", seed }] }) as never;
function deps(over: Partial<BetterDeps> = {}) {
  const calls: string[] = [];
  const d: BetterDeps = {
    sameSeed: false,
    rerender: async (_s, tier, seed) => { calls.push(`rerender:${tier}:${seed}`); return { ok: true, id: "new", state: "queued" }; },
    clearer: async () => { calls.push("clearer"); return { ok: true, id: "new", state: "queued" }; },
    ...over,
  };
  return { d, calls };
}

describe("Make this one better", () => {
  test("the Stack has not proven a same-seed re-render across levels, so the flag is off", () => { expect(STACK_SAME_SEED_RERENDER).toBe(false); });
  test("without a same-seed re-render it runs the clearer step on that exact file and says so", async () => {
    const { d, calls } = deps();
    const out = await makeThisOneBetter({} as never, source("standard"), d);
    expect(calls).toEqual(["clearer"]);
    expect(out).toMatchObject({ ok: true, way: "clearer" });
    expect((out as { line: string }).line).toBe("Made a clearer, sharper copy of this exact clip. It adds no new detail, and it is not a new take.");
  });
  test("with a same-seed re-render it goes to the next level with the saved seed and says so", async () => {
    const { d, calls } = deps({ sameSeed: true });
    const out = await makeThisOneBetter({} as never, source("standard"), d);
    expect(calls).toEqual(["rerender:boost:424242"]);
    expect(out).toMatchObject({ ok: true, way: "same_seed" });
    expect((out as { line: string }).line).toBe("Made it again at a higher level with the same take.");
  });
  test("at the top level, or with no saved seed, a same-seed re-render falls back to the clearer step", async () => {
    for (const s of [source("max"), source("standard", null)]) {
      const { d, calls } = deps({ sameSeed: true });
      await makeThisOneBetter({} as never, s, d);
      expect(calls).toEqual(["clearer"]);
    }
  });
  test("Make it again at a higher level is labeled a new take and has a route", () => {
    expect(higherLabel(null)).toBe("Higher level, new take, no estimate yet");
    expect(readFileSync(join(PACKAGES_DIR, "video", "pages", "create.json"), "utf8")).toContain("/actions/higher");
  });
  test("the next level", () => { expect([nextLevel("standard"), nextLevel("boost"), nextLevel("max")]).toEqual(["boost", "max", null]); });
  test("the button says its own time in plain words, from this hub only", () => {
    expect(betterLabel(null)).toBe("Make this one better, no estimate yet");
    expect(betterLabel(4)).toBe("Make this one better, about 4 min");
    expect(medianMinutes([200, 240])).toBeNull();
  });
  test("the Create page names no model and no money", () => {
    const page = readFileSync(join(PACKAGES_DIR, "video", "pages", "create.json"), "utf8");
    expect(page).toContain("/actions/better");
    expect(page).not.toMatch(/\b(ltx|wan|credits?|dollars?)\b|\$\d/i);
  });
});

describe("every entry point can ask for a draft and then make that take better", () => {
  const manifest = (name: string) => JSON.parse(readFileSync(join(PACKAGES_DIR, name, "manifest.json"), "utf8"));
  test("chat: generate_video takes an optional draft flag, edit_video takes change make_it_better", () => {
    expect(JSON.stringify(manifest("generate_video"))).toContain('"draft"');
    expect(JSON.stringify(manifest("edit_video"))).toContain('"make_it_better"');
  });
  test("film shots are left to the Film maker: no film-better action", async () => {
    const { FILM_PAGE_ACTIONS } = await import("../src/lib/films/pageFilm");
    expect(FILM_PAGE_ACTIONS).not.toContain("film-better" as never);
  });
});
});
