// Every saved skill the person may use stays reachable by name, however many there are: the tool description shortens, it never drops one.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { db } from "@/db";
import { people } from "@/db/schema";
import { dataDir } from "@/lib/paths";
import { NAME_MAX, WHEN_MAX, RUNTIME_SKILLS_MAX, __resetRuntimeSkillsForTests, createRuntimeSkill } from "@/lib/runtimeSkills";
import { installedWritingFormats, writingFormatToolSpec } from "@/lib/writingFormats";
import { resetDb } from "./reset-db";

const now = new Date().toISOString();
const person = () => db.select().from(people).all().find((row) => row.id === "p-adult")!;
const clean = () => { rmSync(join(dataDir, "runtime-skills"), { recursive: true, force: true }); __resetRuntimeSkillsForTests(); };
const make = (count: number) => Array.from({ length: count }, (_, i) => {
  const name = `Skill ${String(i).padStart(2, "0")} `.padEnd(NAME_MAX, "n");
  const made = createRuntimeSkill(person(), { name, when_to_use: "w".repeat(WHEN_MAX), instructions: "x", scope: "personal", child_allowed: false });
  if (!made.ok) throw new Error(made.error);
  return { id: made.value.id, name };
});
const listing = () => {
  const spec = writingFormatToolSpec({ actor: person() });
  return { description: spec.description, ids: (spec.args as { properties: { format: { enum: string[] } } }).properties.format.enum };
};

beforeEach(() => { resetDb(); clean(); db.insert(people).values({ id: "p-adult", displayName: "Nova", role: "adult", avatarSeed: "a", source: "local", createdAt: now, updatedAt: now, hlc: "1:0:test" }).run(); });
afterEach(() => { clean(); resetDb(); });

describe("the skill list in the writing_format description", () => {
  test("a few skills keep their 'Use when' lines", () => {
    const made = make(2);
    const { description, ids } = listing();
    for (const skill of made) {
      expect(ids).toContain(skill.id);
      expect(description).toContain(`"${skill.id}": ${skill.name}. Use when: `);
    }
  });
  test("the most skills a home can hold, at the longest names, are all named and callable within a bounded size", () => {
    const made = make(RUNTIME_SKILLS_MAX);
    const { description, ids } = listing();
    for (const skill of made) {
      expect(ids).toContain(skill.id);
      expect(description).toContain(`"${skill.id}": ${skill.name}`);
    }
    for (const format of installedWritingFormats()) {
      expect(ids).toContain(format.manifest.id);
      expect(description).toContain(`"${format.manifest.id}"`);
    }
    // 50 entries of at most 60 name characters, plus the fixed text and the package lines.
    expect(description.length).toBeLessThanOrEqual(6000);
  });
  test("full lines use the room there is, and the names that follow are counted first", () => {
    // Ten skills with long 'Use when' lines overflow; names alone fit easily.
    const made = make(10);
    const { description } = listing();
    for (const skill of made) expect(description).toContain(`"${skill.id}": ${skill.name}`);
    // 1800 for the list plus the closing sentence; a full line is about 300 characters, so no more than that is left unused.
    expect(description.length).toBeLessThanOrEqual(2000);
    expect(description.length).toBeGreaterThan(1600);
  });
  test("a list that fits keeps every full line", () => {
    // Three of the longest entries still fit under 1800 with the fixed text and package lines.
    const made = make(3);
    const { description } = listing();
    for (const skill of made) expect(description).toContain(`"${skill.id}": ${skill.name}. Use when: `);
  });
});
