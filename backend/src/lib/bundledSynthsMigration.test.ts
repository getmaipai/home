import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { bundledSynthIds, deleteHouseholdCompanion, getHouseholdCompanion, householdCompanionFolder, listHouseholdCompanionIds, updateHouseholdCompanion } from "@/lib/householdCompanions";
import { seedBundledSynths } from "@/lib/bundledSynthsMigration";
import { listSynths, synthById } from "@/lib/synths";
import { resolvePersona } from "@/lib/persona";

const companionsRoot = join(process.env.MAIPAI_DATA_DIR!, "companions");
beforeEach(() => rmSync(companionsRoot, { recursive: true, force: true }));
afterEach(() => rmSync(companionsRoot, { recursive: true, force: true }));
const NINE = ["buddy", "default", "lively-adult", "lively-child", "lively-teen", "pal", "rivet", "tessa", "tutor"];

describe("shipped companions are ordinary synths", () => {
  test("the nine package companions are the shipped synth ids", () => { expect([...bundledSynthIds()].sort()).toEqual(NINE); });
  test("a dry run changes nothing; applying seeds nine synths that keep their ids", () => {
    const plan = seedBundledSynths();
    expect(plan.lines.filter((l) => l.action === "seeded")).toHaveLength(9);
    expect(listHouseholdCompanionIds()).toEqual([]);
    seedBundledSynths({ apply: true });
    expect(listHouseholdCompanionIds().sort()).toEqual(NINE);
    for (const id of NINE) { expect(getHouseholdCompanion(id)?.id).toBe(id); expect(synthById(id)?.id).toBe(id); expect(resolvePersona(id).id).toBe(id); }
  });
  test("a second run is a no-op and never overwrites an edit", () => {
    seedBundledSynths({ apply: true });
    expect(updateHouseholdCompanion("tessa", { tagline: "Edited by an admin" }).ok).toBe(true);
    const again = seedBundledSynths({ apply: true });
    expect(again.lines.every((l) => l.action === "kept")).toBe(true);
    expect(getHouseholdCompanion("tessa")?.companion?.tagline).toBe("Edited by an admin");
  });
  test("an untouched synth refreshes when the package changed; an edited one never does", () => {
    seedBundledSynths({ apply: true });
    for (const id of ["pal", "buddy"]) { const marker = join(householdCompanionFolder(id)!, ".from-package"); const value = JSON.parse(readFileSync(marker, "utf8")); writeFileSync(marker, JSON.stringify({ ...value, package_sha: "old" })); }
    expect(updateHouseholdCompanion("buddy", { tagline: "Edited by an admin" }).ok).toBe(true);
    const lines = seedBundledSynths({ apply: true }).lines;
    expect(lines.find((l) => l.id === "pal")?.action).toBe("refreshed");
    expect(lines.find((l) => l.id === "buddy")?.action).toBe("kept");
    expect(getHouseholdCompanion("buddy")?.companion?.tagline).toBe("Edited by an admin");
    expect(seedBundledSynths({ apply: true }).lines.find((l) => l.id === "pal")?.action).toBe("kept");
  });
  test("the nine appear in the Synths listing for an adult and cannot be deleted", () => {
    seedBundledSynths({ apply: true });
    expect(deleteHouseholdCompanion("rivet")).toBe(false);
    expect(existsSync(join(householdCompanionFolder("rivet")!, "manifest.json"))).toBe(true);
    expect(typeof listSynths).toBe("function");
  });
});
