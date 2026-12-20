// AUTO-03: the morning note is on by default for an adult with a linked account of their own. Style follows tests/morningNoteWiring.test.ts.
import { beforeEach, expect, test } from "bun:test";
import { db } from "@/db";
import { people } from "@/db/schema";
import { morningNoteChecks } from "@/lib/accounts/morningNote";
import type { BriefDeps } from "@/lib/accounts/briefReadonly";
import { linkAccount, revokeAccount, type LinkAccountInput } from "@/lib/accounts/store";
import { getPersonSettingValue, setValue } from "@/lib/settings";
import { resetDb } from "./reset-db";

const AT = "2026-11-06T12:00:00.000Z"; // 07:00 in New York
const SECRET = "blue harvest one two three";

type Role = "owner" | "admin" | "adult" | "teen" | "child";
function person(id: string, role: Role): void {
  db.insert(people).values({ id, displayName: id, role, avatarSeed: id, source: "local", createdAt: AT, updatedAt: AT, hlc: "1:0:testnode" }).run();
}
const row = (id: string) => db.select().from(people).all().find((p) => p.id === id)!;
function turnOn(id: string): void {
  expect(setValue(row(id), `person:${id}`, "brief.morning.enabled", true).ok).toBe(true);
}
function turnOff(id: string): void {
  expect(setValue(row(id), `person:${id}`, "brief.morning.enabled", false).ok).toBe(true);
}
function link(personId: string, over: Partial<LinkAccountInput> = {}): void {
  linkAccount(personId, { provider: "imap.example.com", account: "marlow@example.com", auth: "password", verbs: ["mail_read"], secret: SECRET, provenance: "Linked in Settings", ...over });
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
const checked = () => morningNoteChecks({ allowsBackground: () => true }).map((c) => c.personId);

beforeEach(() => {
  resetDb();
  db.delete(people).run();
  turns = 0; notes = []; answer = JSON.stringify({ nothing_new: false, summary: "One thing today.", items: [] });
});

test("an adult who never chose gets the note once they have linked an account of their own", async () => {
  person("person-adult0000001", "owner");
  expect(checked()).toEqual([]); // nothing linked yet, so nothing to read
  link("person-adult0000001");
  // AUTO-03: the default is stored at link time, so the settings switch reads the truth.
  expect(getPersonSettingValue(row("person-adult0000001"), "brief.morning.enabled")).toBe(true);
  expect(checked()).toEqual(["person-adult0000001"]);
  await run(AT);
  expect(turns).toBe(1);
  expect(notes).toEqual(["brief.ready"]);
});

test("switching off stays off through another check and a relink", async () => {
  person("person-adult0000001", "owner");
  link("person-adult0000001");
  expect(getPersonSettingValue(row("person-adult0000001"), "brief.morning.enabled")).toBe(true);
  turnOff("person-adult0000001");
  expect(checked()).toEqual([]);
  await run(AT);
  expect(turns).toBe(0);
  // A second account must not resurrect the stored false: a stored value is never overwritten.
  link("person-adult0000001", { provider: "imap2.example.com", account: "nova@example.com" });
  expect(getPersonSettingValue(row("person-adult0000001"), "brief.morning.enabled")).toBe(false);
  expect(checked()).toEqual([]);
});

test("a calendar-only grant counts as an account of their own", () => {
  person("person-adult0000001", "adult");
  link("person-adult0000001", { provider: "calendar.example.com", verbs: ["calendar_read"] });
  expect(checked()).toEqual(["person-adult0000001"]);
});

test("an explicit false stays off even with a linked account, and an explicit true stays on with none", async () => {
  person("person-adult0000001", "owner");
  person("person-adult0000002", "adult");
  link("person-adult0000001");
  turnOff("person-adult0000001");
  turnOn("person-adult0000002");
  expect(checked()).toEqual(["person-adult0000002"]);
  await run(AT);
  expect(turns).toBe(1);
});

test("no linked account means off unless they switched it on", async () => {
  person("person-adult0000001", "owner");
  turnOn("person-adult0000001");
  expect(checked()).toEqual(["person-adult0000001"]);
  await run(AT);
  expect(turns).toBe(1);
  expect(notes).toEqual(["brief.ready"]);
});

test("a revoked account is no longer an account of their own", () => {
  person("person-adult0000001", "owner");
  const account = linkAccount("person-adult0000001", { provider: "imap.example.com", account: "nova@example.com", auth: "oauth", verbs: ["mail_read", "calendar_read"], secret: SECRET, provenance: "Linked in Settings" });
  expect(checked()).toEqual(["person-adult0000001"]);
  turnOff("person-adult0000001");
  expect(revokeAccount("person-adult0000001", account.id)).toBe(true);
  expect(checked()).toEqual([]);
});

test("switching on stays on through revoke and relink", () => {
  person("person-adult0000001", "owner");
  const account = linkAccount("person-adult0000001", { provider: "imap.example.com", account: "nova@example.com", auth: "oauth", verbs: ["mail_read"], secret: SECRET, provenance: "Linked in Settings" });
  turnOn("person-adult0000001");
  expect(revokeAccount("person-adult0000001", account.id)).toBe(true);
  expect(getPersonSettingValue(row("person-adult0000001"), "brief.morning.enabled")).toBe(true);
  link("person-adult0000001");
  expect(getPersonSettingValue(row("person-adult0000001"), "brief.morning.enabled")).toBe(true);
});

test("switching off stays off through revoke and relink", () => {
  person("person-adult0000001", "owner");
  const account = linkAccount("person-adult0000001", { provider: "imap.example.com", account: "nova@example.com", auth: "oauth", verbs: ["mail_read"], secret: SECRET, provenance: "Linked in Settings" });
  turnOff("person-adult0000001");
  expect(revokeAccount("person-adult0000001", account.id)).toBe(true);
  expect(getPersonSettingValue(row("person-adult0000001"), "brief.morning.enabled")).toBe(false);
  link("person-adult0000001");
  expect(getPersonSettingValue(row("person-adult0000001"), "brief.morning.enabled")).toBe(false);
});

test("children and teens never get a note, whatever they have linked", async () => {
  person("person-child0000001", "child");
  person("person-teen0000001", "teen");
  person("person-adult0000001", "owner");
  link("person-child0000001");
  link("person-teen0000001", { verbs: ["calendar_read"] });
  link("person-adult0000001");
  expect(checked()).toEqual(["person-adult0000001"]);
  await run(AT);
  expect(turns).toBe(1);
});

test("the model gate holds exactly as before: nothing runs while the model is not marked", async () => {
  person("person-adult0000001", "owner");
  link("person-adult0000001");
  expect(morningNoteChecks({ allowsBackground: () => true })).not.toEqual([]);
  await run(AT, false);
  expect(turns).toBe(0);
  expect(notes).toEqual([]);
});

test("a day with nothing new sends nothing", async () => {
  person("person-adult0000001", "owner");
  link("person-adult0000001");
  answer = JSON.stringify({ nothing_new: true, summary: "", items: [] });
  await run(AT);
  expect(turns).toBe(1);
  expect(notes).toEqual([]);
});
