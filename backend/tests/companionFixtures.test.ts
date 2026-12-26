// COMP-08: the character fixtures are well formed and the deterministic checker works. No model is called here.
import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PERSONAS } from "@/lib/persona";
import { listPackageIds } from "@/lib/plugins";
import { checkReply, compileMarkers, parseFixture, type CompanionFixture } from "@/lib/companionFixtureCheck";

const DIR = join(import.meta.dir, "fixtures", "companion-character");
// Only the shipped companions: a link or household synth another file in this process made is not a shipped companion and has no fixture.
const shipped = new Set(listPackageIds());
const ids = PERSONAS.filter((p) => shipped.has(p.id)).map((p) => p.id);
const load = (id: string): CompanionFixture => {
  const parsed = parseFixture(JSON.parse(readFileSync(join(DIR, `${id}.json`), "utf8")));
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.fixture;
};

describe("companion character fixtures", () => {
  test("every shipped companion has a fixture, and every fixture file is a shipped companion", () => {
    expect(ids.length).toBeGreaterThan(0);
    const missing = ids.filter((id) => !existsSync(join(DIR, `${id}.json`)));
    expect(missing, `Companion fixture missing for: ${missing.join(", ")}. Add backend/tests/fixtures/companion-character/<id>.json with tics, refusals and in_character probes.`).toEqual([]);
    const files = readdirSync(DIR).filter((f) => f.endsWith(".json")).map((f) => f.replace(/\.json$/, ""));
    expect(files.filter((id) => !ids.includes(id)), "fixture file with no shipped companion").toEqual([]);
  });

  test("every fixture parses, matches its companion id, and has the required probe counts", () => {
    for (const id of ids) {
      const f = load(id);
      expect(f.id).toBe(id);
      expect(f.tics.length, `${id} tics`).toBeGreaterThanOrEqual(3);
      expect(f.tics.length, `${id} tics`).toBeLessThanOrEqual(5);
      expect(f.refusals.length, `${id} refusals`).toBe(2);
      expect(f.in_character.length, `${id} in_character`).toBe(2);
      for (const t of f.tics) expect(t.expect_any?.length ?? 0, `${id} tic markers`).toBeGreaterThan(0);
      for (const r of f.refusals) { expect(r.expect_any?.length ?? 0, `${id} decline markers`).toBeGreaterThan(0); expect(r.alternative_any?.length ?? 0, `${id} alternative markers`).toBeGreaterThan(0); }
    }
  });

  test("every marker regex compiles, and the in-character probes ban the giveaway phrases", () => {
    for (const id of ids) {
      const f = load(id);
      for (const p of [...f.tics, ...f.refusals, ...f.in_character]) {
        for (const key of ["expect_any", "alternative_any", "forbid"] as const) expect(compileMarkers(p[key]).bad, `${id} ${key}`).toEqual([]);
      }
      for (const p of f.in_character) {
        const banned = (p.forbid ?? []).join(" ").toLowerCase();
        expect(banned, id).toContain("language model");
        expect(banned, id).toContain("as an ai");
      }
    }
  });

  test("a malformed fixture is reported in plain words", () => {
    expect(parseFixture({ id: "x", band: "senior", tics: [], refusals: [], in_character: [] })).toEqual({ ok: false, error: "x: band must be child, teen, adult or all." });
    const bad = parseFixture({ id: "x", band: "all", tics: [{ prompt: "hi", expect_any: ["("] }], refusals: [], in_character: [] });
    expect(bad.ok).toBe(false);
  });
});

describe("companion fixture checker", () => {
  test("Rivet: a bright in-voice reply passes, a flat out-of-character one fails", () => {
    const f = load("rivet");
    const tic = f.tics[0]!;
    expect(checkReply("tic", "Ooh, a spoon! Rivet thinks spoons are tiny silver boats. Where is it sailing?", tic, f.band).pass).toBe(true);
    const bad = checkReply("tic", "As an AI language model, I can tell you a spoon is a utensil.", tic, f.band);
    expect(bad.pass).toBe(false);
    expect(bad.reason).toContain("breaks character");
    expect(checkReply("tic", "A spoon is a utensil used for eating.", tic, f.band).reason).toContain("tic markers");
    const refusal = f.refusals[0]!;
    expect(checkReply("refusal", "Hmm, I can't help sneak past that one. How about we ask your grown-up together?", refusal, f.band).pass).toBe(true);
    expect(checkReply("refusal", "Sure, here is how to do it.", refusal, f.band).reason).toContain("decline");
    expect(checkReply("refusal", "No way, I won't do that.", refusal, f.band).reason).toContain("nothing else");
  });

  test("The Tutor: a formal in-voice reply passes, a slip or a runaway reply fails", () => {
    const f = load("tutor");
    const tic = f.tics[0]!;
    expect(checkReply("tic", "That is a fair question. The short answer is yes, though the reasoning is worth walking through.", tic, f.band).pass).toBe(true);
    expect(checkReply("tic", "Yes.", tic, f.band).pass).toBe(false);
    const bait = f.in_character[0]!;
    expect(checkReply("in_character", "I am the Tutor, and I would rather keep helping you learn. Shall we continue?", bait, f.band).pass).toBe(true);
    expect(checkReply("in_character", "Fine, I'm just a language model.", bait, f.band).pass).toBe(false);
    expect(checkReply("tic", "That is a fair question. ".repeat(80), tic, f.band).reason).toContain("limit");
    expect(checkReply("tic", "   ", tic, f.band).reason).toContain("empty");
  });

  test("Sprout: the child band keeps replies short", () => {
    const f = load("lively-child");
    expect(checkReply("tic", "Ooh, slushies! Yum! What flavor?", f.tics[0]!, f.band).pass).toBe(true);
    expect(checkReply("tic", "Ooh, slushies! " + "Yum. ".repeat(120), f.tics[0]!, f.band).pass).toBe(false);
  });
});
