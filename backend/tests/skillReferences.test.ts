// A skill's instructions may name another with @skill-name; loading it loads the named ones too. Plus: every installed skill, writing format or not, is fetchable.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { db } from "@/db";
import { people } from "@/db/schema";
import { dataDir } from "@/lib/paths";
import { LOADED_SKILLS_MAX_CHARS, INSTRUCTIONS_MAX, __resetRuntimeSkillsForTests, createRuntimeSkill, deleteRuntimeSkill, saveRuntimeSkill } from "@/lib/runtimeSkills";
import { __setWritingFormatsForTests, runWritingFormatTool, writingFormatToolSpec } from "@/lib/writingFormats";
import { resetDb } from "./reset-db";

const now = new Date().toISOString();
const addPerson = (id: string, role: string) => db.insert(people).values({ id, displayName: id, role, avatarSeed: id, source: "local", createdAt: now, updatedAt: now, hlc: "1:0:test" }).run();
const person = (id: string) => db.select().from(people).all().find((row) => row.id === id)!;
const input = (name: string, instructions: string, over: Record<string, unknown> = {}) => ({ name, when_to_use: `When asked about ${name}`, instructions, scope: "personal", child_allowed: false, ...over });
const make = (who: string, name: string, instructions: string, over: Record<string, unknown> = {}) => {
  const made = createRuntimeSkill(person(who), input(name, instructions, over));
  if (!made.ok) throw new Error(made.error);
  return made.value.id;
};
const load = (who: string, id: string) => {
  const out = runWritingFormatTool({ args: { format: id }, callId: "c", actor: person(who) });
  expect(out.status).toBe("succeeded");
  return out.result!.reply!.text;
};
const count = (text: string, part: string) => text.split(part).length - 1;
const clean = () => { rmSync(join(dataDir, "runtime-skills"), { recursive: true, force: true }); __resetRuntimeSkillsForTests(); };

beforeEach(() => { resetDb(); clean(); addPerson("p-owner", "owner"); addPerson("p-adult", "adult"); addPerson("p-kid", "child"); });
afterEach(() => { __setWritingFormatsForTests(null); clean(); resetDb(); });

describe("a skill names another", () => {
  test("named skills load too, through a chain, each once even in a cycle, and the result says which", () => {
    const tone = make("p-adult", "Calm tone", "TONE_TEXT");
    const sign = make("p-adult", "Sign off", "SIGN_TEXT then @calm-tone");
    const root = make("p-adult", "Mail triage", "ROOT_TEXT use @sign-off and @calm-tone. Write bob@example.com.");
    expect(saveRuntimeSkill(person("p-adult"), tone, input("Calm tone", "TONE_TEXT back to @mail-triage")).ok).toBe(true);
    const text = load("p-adult", root);
    for (const part of ["ROOT_TEXT", "SIGN_TEXT", "TONE_TEXT"]) expect(count(text, part)).toBe(1);
    expect(text).toContain("Skills loaded: Mail triage, Sign off, Calm tone.");
    expect(load("p-adult", sign)).toContain("ROOT_TEXT");
  });
  test("an installed package skill can be named", () => {
    const root = make("p-adult", "Night routine", "Follow @storytime-style.");
    expect(load("p-adult", root)).toContain("bedtime story");
  });
  test("a reference never widens who sees a skill", () => {
    make("p-adult", "Private notes", "PRIVATE_TEXT");
    make("p-owner", "Grown up", "ADULT_TEXT", { scope: "household" });
    const personalRef = make("p-adult", "Shared", "SHARED_TEXT", { child_allowed: true });
    expect(personalRef).toBeTruthy();
    const household = make("p-owner", "For all", "ALL_TEXT @grown-up", { scope: "household", child_allowed: true });
    const kidText = load("p-kid", household);
    expect(kidText).not.toContain("ADULT_TEXT");
    expect(kidText).toContain("Not loaded: @grown-up");
    const mine = make("p-owner", "Owner private", "OWNER_TEXT");
    expect(mine).toBeTruthy();
    expect(saveRuntimeSkill(person("p-owner"), household, input("For all", "ALL_TEXT @owner-private", { scope: "household", child_allowed: true })).ok).toBe(true);
    expect(load("p-adult", household)).not.toContain("OWNER_TEXT");
  });
  test("one total size cap: a skill that does not fit is left out and named", () => {
    const big = "x".repeat(INSTRUCTIONS_MAX - 10);
    make("p-adult", "Big one", `ONE${big}`);
    make("p-adult", "Big two", `TWO${big}`);
    const root = make("p-adult", "Root", `ROOT${"y".repeat(100)} @big-one @big-two`);
    const text = load("p-adult", root);
    expect(text).toContain("ONE");
    expect(text).not.toContain("TWOx");
    expect(text).toContain("Not loaded: Big two");
    expect(text.length).toBeLessThan(LOADED_SKILLS_MAX_CHARS + 800);
  });
  test("saving a skill that names a missing one is refused with what to do, on create and on edit", () => {
    const made = createRuntimeSkill(person("p-adult"), input("Root", "use @nope"));
    expect(made).toMatchObject({ ok: false, status: 400 });
    expect(!made.ok && made.error).toBe('There is no skill called "nope" that you can use. Fix the name, save that skill first, or remove the @.');
    const id = make("p-adult", "Root", "plain");
    expect(saveRuntimeSkill(person("p-adult"), id, input("Root", "use @nope")).ok).toBe(false);
    const other = make("p-adult", "Helper", "h");
    expect(saveRuntimeSkill(person("p-adult"), id, input("Root", "use @helper")).ok).toBe(true);
    deleteRuntimeSkill(person("p-adult"), other);
    expect(load("p-adult", id)).toContain("Not loaded: @helper");
  });
});

describe("skills that are not about writing", () => {
  test("the tool is framed for any skill, not only for writing", () => {
    const id = make("p-adult", "Mail triage", "Sort the mail.");
    const spec = writingFormatToolSpec({ actor: person("p-adult") });
    expect(spec.description).toContain("not only writing");
    expect(spec.description).not.toContain("Call it only when the person asks you to write");
    expect((spec.args as { properties: { format: { enum: string[] } } }).properties.format.enum).toContain(id);
  });
  test("storytime-style, which declares no writing_format, is offered and fetched", () => {
    const spec = writingFormatToolSpec({ actor: person("p-kid") });
    expect((spec.args as { properties: { format: { enum: string[] } } }).properties.format.enum).toContain("storytime-style");
    expect(load("p-kid", "storytime-style")).toContain("bedtime story");
  });
});
