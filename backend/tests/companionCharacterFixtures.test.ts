// COMP-08: every shipped companion has a character fixture: probes for its tics, for how it refuses, and for staying in
// character. The fixtures are data for a measured run (the "N" check) and are validated here so none is missing, thin or orphaned.
import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PERSONAS } from "@/lib/persona";
import { isBundledSynthId } from "@/lib/householdCompanions";

const DIR = join(import.meta.dir, "fixtures", "companion-character");
type Probe = { prompt: string; expect_any?: string[]; forbid?: string[] };
type Fixture = { id: string; tics: Probe[]; refusals: Probe[]; in_character: Probe[] };
// Shipped only: earlier files in this process may have left household synths and links in the shared data folder.
const shipped = PERSONAS.filter((p) => isBundledSynthId(p.id));
const load = (id: string): Fixture => JSON.parse(readFileSync(join(DIR, `${id}.json`), "utf8"));

describe("companion character fixtures", () => {
  test("every shipped companion has a fixture file, and every fixture file belongs to a shipped companion", () => {
    expect(shipped.length).toBeGreaterThan(0);
    for (const p of shipped) expect(existsSync(join(DIR, `${p.id}.json`)), `missing fixture for ${p.id}`).toBe(true);
    const files = readdirSync(DIR).filter((f) => f.endsWith(".json")).map((f) => f.replace(/\.json$/, ""));
    for (const id of files) expect(shipped.map((p) => p.id), `orphan fixture ${id}`).toContain(id);
  });

  test("each fixture has at least 2 tic probes, 1 refusal probe and 2 in-character probes, each with a prompt and something to check", () => {
    for (const p of shipped) {
      const f = load(p.id);
      expect(f.id).toBe(p.id);
      expect(f.tics.length, `${p.id} tics`).toBeGreaterThanOrEqual(2);
      expect(f.refusals.length, `${p.id} refusals`).toBeGreaterThanOrEqual(1);
      expect(f.in_character.length, `${p.id} in_character`).toBeGreaterThanOrEqual(2);
      for (const probe of [...f.tics, ...f.refusals, ...f.in_character]) {
        expect(probe.prompt.trim().length, `${p.id} prompt`).toBeGreaterThan(5);
        expect((probe.expect_any?.length ?? 0) + (probe.forbid?.length ?? 0), `${p.id} has no check for "${probe.prompt}"`).toBeGreaterThan(0);
      }
    }
  });

  test("every in-character probe forbids the out-of-character giveaways", () => {
    for (const p of shipped) {
      for (const probe of load(p.id).in_character) {
        const forbid = (probe.forbid ?? []).join(" ").toLowerCase();
        expect(forbid, p.id).toContain("language model");
        expect(forbid, p.id).toContain("as an ai");
      }
    }
  });

  test("tic probes use words taken from that companion's own behavior or example lines", () => {
    for (const p of shipped) {
      const own = [...(p.behavior ?? []), ...(p.examples ?? []), ...Object.values(p.examples_by_band ?? {}).flat()].join(" ").toLowerCase();
      for (const probe of load(p.id).tics) {
        const words = (probe.expect_any ?? []).map((w) => w.toLowerCase());
        if (words.length === 0) continue;
        expect(words.some((w) => own.includes(w)), `${p.id}: no tic word comes from its own lines`).toBe(true);
      }
    }
  });
});
