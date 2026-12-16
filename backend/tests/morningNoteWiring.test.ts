import { beforeEach, expect, test } from "bun:test";
import { db } from "@/db";
import { people } from "@/db/schema";
import { morningNoteChecks } from "@/lib/accounts/morningNote";
import type { BriefDeps } from "@/lib/accounts/briefReadonly";
import { setValue } from "@/lib/settings";
import { resetDb } from "./reset-db";

const AT = "2026-11-06T12:00:00.000Z"; // 07:00 in New York
function person(id: string, role: "owner" | "child"): void {
  db.insert(people).values({ id, displayName: id, role, avatarSeed: id, source: "local", createdAt: AT, updatedAt: AT, hlc: "1:0:testnode" }).run();
}
const row = (id: string) => db.select().from(people).all().find((p) => p.id === id)!;
function turnOn(id: string): void {
  const me = row(id);
  expect(setValue(me, `person:${id}`, "brief.morning.enabled", true).ok).toBe(true);
}

let turns = 0, notes: string[] = [], answer = "";
const brief: BriefDeps = {
  engineIsStack: () => true,
  createConversation: async () => "conv-1",
  markTaint: () => undefined,
  runTurn: async () => { turns += 1; return { text: answer }; },
  notify: async (typeId) => { notes.push(typeId); },
};
const run = async (when: string, allows = true) => { for (const check of morningNoteChecks({ now: () => new Date(when), allowsBackground: () => allows, brief, zone: () => "America/New_York" })) await check.run(); };

beforeEach(() => {
  resetDb();
  db.delete(people).run();
  person("person-adult0000001", "owner");
  person("person-child0000001", "child");
  turns = 0; notes = []; answer = JSON.stringify({ nothing_new: false, summary: "One thing today.", items: [] });
});

test("nothing runs while the model is not marked for unattended turns, or while the switch is off", async () => {
  expect(morningNoteChecks({ allowsBackground: () => true })).toEqual([]);
  turnOn("person-adult0000001");
  expect(morningNoteChecks()).toEqual([]);
  await run(AT, false);
  expect(turns).toBe(0);
});

test("one note a day at the chosen time, never before it, and never twice after a restart", async () => {
  turnOn("person-adult0000001");
  await run("2026-11-06T11:59:00.000Z");
  expect(turns).toBe(0);
  await run(AT);
  await run("2026-11-06T12:01:00.000Z"); // fresh checks, as after a restart
  expect(turns).toBe(1);
  expect(notes).toEqual(["brief.ready"]);
  await run("2026-11-07T12:00:00.000Z");
  expect(turns).toBe(2);
});

test("a day with nothing new sends nothing, and a child never gets a note", async () => {
  turnOn("person-adult0000001");
  setValue(row("person-adult0000001"), "person:person-child0000001", "brief.morning.enabled", true);
  answer = JSON.stringify({ nothing_new: true, summary: "", items: [] });
  expect(morningNoteChecks({ allowsBackground: () => true }).map((c) => c.personId)).toEqual(["person-adult0000001"]);
  await run(AT);
  expect(notes).toEqual([]);
});
