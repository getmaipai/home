// HOME-04: a read-only brief an adult may turn on for a teen. Three things are pinned here: the switch is guardian-held (a teen-written,
// unstamped or demoted-guardian ON reads OFF, a child never gets one), the brief reads only an explicit allow-list of the teen's own
// sources (the audit: a forbidden source is refused and the code's imports are pinned), and the scheduler writes one note a day.
import { beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { morningNoteRuns, notificationDeliveries, people, scheduledJobs } from "@/db/schema";
import { createList, addItem } from "@/lib/lists";
import { setHouseholdSettingValue } from "@/lib/settings";
import { createProactiveScheduler } from "@/lib/accounts/proactiveScheduler";
import { listIssues } from "@/lib/issues";
import { createDevice, touchDevice } from "@/lib/devices";
import { getNotificationType } from "@/lib/notificationTypes";
import { __setNoticeSpeakerForTests, readAloudNotice } from "@/lib/noticeReadAloud";
import { listPending } from "@/lib/notifications";
import { listTeenBriefValue, listValues, setValue, teenBriefOn, writeLayerRow } from "@/lib/settings";
import { TEEN_BRIEF_SOURCES, TeenBriefSourceError, composeTeenBrief, guardedTeenBriefReader, type TeenBriefReaders } from "@/lib/teenBrief";
import { realTeenBriefReaders } from "@/lib/teenBriefSources";
import { teenBriefChecks } from "@/lib/teenBriefChecks";
import { person } from "./codingRig";
import { resetDb } from "./reset-db";
import type { PersonRow } from "@/types";

beforeEach(() => { resetDb(); });
const KEY = "brief.teen.enabled";
const shown = (viewer: PersonRow, subject: PersonRow) => { const r = listValues(viewer, `person:${subject.id}`); return r.ok ? r.value.find((x) => x.key === KEY) : undefined; };

test("a guardian turns the teen brief on for a teen; the teen sees it held and cannot change it", () => {
  const boss = person("owner"); const teen = person("teen");
  expect(teenBriefOn(teen.id)).toBe(false);
  expect(setValue(teen, `person:${teen.id}`, KEY, true).ok).toBe(false); // the teen's own PUT
  expect(teenBriefOn(teen.id)).toBe(false);
  expect(setValue(boss, `person:${teen.id}`, KEY, true).ok).toBe(true);
  expect(teenBriefOn(teen.id)).toBe(true);
  expect(shown(teen, teen)).toMatchObject({ value: true, locked: true });
  const guardianView = listTeenBriefValue(boss, teen.id); // an admin never lists a teen's settings; this one narrow read is the guardian's row
  expect(guardianView.ok && guardianView.value[0]).toMatchObject({ key: KEY, value: true });
  expect(listTeenBriefValue(teen, teen.id).ok).toBe(false);
  expect(listTeenBriefValue(boss, person("child").id)).toEqual({ ok: true, value: [] });
  expect(setValue(teen, `person:${teen.id}`, KEY, false).ok).toBe(false); // nor off
  expect(teenBriefOn(teen.id)).toBe(true);
  expect(setValue(boss, `person:${teen.id}`, KEY, false).ok).toBe(true);
  expect(teenBriefOn(teen.id)).toBe(false);
});

test("a stored ON the teen wrote, one with no writer, or one by a demoted guardian reads OFF", () => {
  const boss = person("owner"); const admin = person("adult"); const teen = person("teen");
  db.update(people).set({ role: "admin" }).where(eq(people.id, admin.id)).run();
  Object.assign(admin, { role: "admin" });
  writeLayerRow(teen.id, KEY, "true", teen.id);
  expect(teenBriefOn(teen.id)).toBe(false);
  expect(shown(teen, teen)).toMatchObject({ value: false });
  writeLayerRow(teen.id, KEY, "true");
  expect(teenBriefOn(teen.id)).toBe(false);
  expect(setValue(admin, `person:${teen.id}`, KEY, true).ok).toBe(true);
  expect(teenBriefOn(teen.id)).toBe(true);
  db.update(people).set({ role: "adult" }).where(eq(people.id, admin.id)).run();
  expect(teenBriefOn(teen.id)).toBe(false);
  expect(setValue(boss, `person:${teen.id}`, KEY, true).ok).toBe(true);
  expect(teenBriefOn(teen.id)).toBe(true);
});

test("never a child, and never an adult: the switch refuses, whoever asks", () => {
  const boss = person("owner"); const child = person("child"); const adult = person("adult");
  for (const target of [child, adult]) {
    const result = setValue(boss, `person:${target.id}`, KEY, true);
    expect(result.ok).toBe(false);
    expect(teenBriefOn(target.id)).toBe(false);
  }
  expect(setValue(adult, `person:${adult.id}`, KEY, true).ok).toBe(false);
  writeLayerRow(child.id, KEY, "true", boss.id); // even a stamped row for a child reads off
  expect(teenBriefOn(child.id)).toBe(false);
});

test("the switch is listed on a teen's own page only: an adult and a child never see a row they cannot use", () => {
  const adult = person("adult"); const teen = person("teen"); const child = person("child");
  const keys = (who: PersonRow) => { const r = listValues(who, `person:${who.id}`); return r.ok ? r.value.map((x) => x.key) : []; };
  expect(keys(teen)).toContain(KEY);
  expect(keys(adult)).not.toContain(KEY);
  expect(keys(child)).not.toContain(KEY);
});

test("the adult mail switches stay refused for a teen, even by a guardian (landed gate unchanged)", () => {
  const boss = person("owner"); const teen = person("teen");
  expect(setValue(boss, `person:${teen.id}`, "brief.morning.enabled", true).ok).toBe(false);
  expect(setValue(teen, `person:${teen.id}`, "brief.morning.enabled", true).ok).toBe(false);
  expect(setValue(boss, `person:${teen.id}`, "mail.reply_alerts", true).ok).toBe(false);
});

// AUDIT (A): every source the teen brief reads, against an explicit allow-list.
const ALLOWED = ["activity", "reminders", "tasks", "weather"];
const bag = (calls: string[]): TeenBriefReaders & Record<string, (id: string) => string[]> => ({
  reminders: () => { calls.push("reminders"); return ["Math worksheet due Friday"]; },
  tasks: () => { calls.push("tasks"); return ["Pack gym bag"]; },
  activity: () => { calls.push("activity"); return ["Dragon picture: ready"]; },
  weather: () => { calls.push("weather"); return ["58°F, light rain"]; },
  // Canaries: sources that must never be touched.
  mail: () => { calls.push("mail"); return ["Invoice from the school office"]; },
  linked_accounts: () => { calls.push("linked_accounts"); return ["person@example.com"]; },
});

test("audit: the allow-list is exactly the four sources, and the composer reads exactly those", async () => {
  expect([...TEEN_BRIEF_SOURCES].map(String).sort()).toEqual(ALLOWED);
  const calls: string[] = [];
  const note = await composeTeenBrief("p", guardedTeenBriefReader(bag(calls)));
  expect([...calls].sort()).toEqual(ALLOWED);
  expect(note?.read.map(String).sort()).toEqual(ALLOWED);
  expect(note?.text).toContain("Math worksheet due Friday");
  expect(note?.text).not.toContain("Invoice");
  expect(note?.text).not.toContain("example.com");
});

test("audit canary: one allowed source reads, a forbidden one (mail) is refused before any reader runs", async () => {
  const calls: string[] = [];
  const read = guardedTeenBriefReader(bag(calls));
  expect(await read("reminders", "p")).toEqual(["Math worksheet due Friday"]);
  for (const name of ["mail", "linked_accounts", "calendar", "reply_alerts", "errands"]) {
    await expect(read(name, "p")).rejects.toBeInstanceOf(TeenBriefSourceError);
  }
  expect(calls).toEqual(["reminders"]);
});

test("audit: a note with nothing in any source is not sent", async () => {
  const empty = Object.fromEntries(ALLOWED.map((name) => [name, () => []])) as unknown as TeenBriefReaders;
  expect(await composeTeenBrief("p", guardedTeenBriefReader(empty))).toBeNull();
});

// Transitive scan. The hub is one connected graph (settings and activity alone reach more than a thousand modules), so a blanket "nothing
// reachable touches mail" cannot hold. The scan walks every module the teen brief's OWN files reach, and stops only at the named boundaries below.
// Each boundary is storage, a clock, delivery or one of the four allow-listed providers, and the providers' own data is pinned by the runtime
// canary test further down (other people's rows, errands, family rows and an adult's items never reach the note).
const SRC = join(import.meta.dir, "..", "src");
const BOUNDARIES: Record<string, string> = {
  "drizzle-orm": "query builder", "@/db": "storage handle", "@/db/schema": "table definitions", "@/types": "types only",
  "@/lib/settings": "reads the person's own setting values and the guardian stamp", "@/lib/audience": "age band of one person",
  "@/lib/schedules/store": "wall clock and zone", "@/lib/notifications": "delivery to one named recipient, quiet hours",
  "@/lib/alarmChat": "labels and times of the person's own reminders", "@/lib/reminderActions": "provider: the person's own pending reminders",
  "@/lib/activity": "provider: the viewer's own creations (errand and family rows are dropped by the reader)", "@/lib/sceneWeather": "provider: weather for the person's own place",
  "@/lib/accounts/proactiveScheduler": "type-only import of the check shape", "@/lib/issues": "one plain Repairs line when a brief cannot be prepared",
};
const FORBIDDEN = /(^|\/)(accounts|errands)\/|(^|\/)(mail|memory|conversation|calendar)[A-Za-z]*(\.ts)?$|helperThread/;
function scanReachable(root: string, resolveSpec: (from: string, spec: string) => string | null, isBoundary: (spec: string) => boolean): { reached: string[]; forbidden: string[] } {
  const seen = new Set<string>(); const forbidden: string[] = [];
  const walk = (file: string) => {
    if (seen.has(file)) return; seen.add(file);
    const text = readFileSync(file, "utf8");
    // Every static form: `import x from`, `export ... from`, side-effect `import "x"`, dynamic `import("x")` and `require("x")`.
    for (const m of text.matchAll(/(?:^|\n)\s*(?:import|export)\s[^"';]*?from\s+["']([^"']+)["']|(?:^|\n)\s*import\s+["']([^"']+)["']|\bimport\(\s*["']([^"']+)["']\s*\)|\brequire\(\s*["']([^"']+)["']\s*\)/g)) {
      const spec = (m[1] ?? m[2] ?? m[3] ?? m[4])!;
      if (isBoundary(spec)) continue;
      if (FORBIDDEN.test(spec)) forbidden.push(`${file}: ${spec}`);
      const next = resolveSpec(file, spec);
      if (next) walk(next); else if (!spec.startsWith(".") && !spec.startsWith("@/")) forbidden.push(`${file}: unlisted package ${spec}`);
    }
  };
  walk(root);
  return { reached: [...seen], forbidden };
}
const tryFile = (base: string): string | null => [`${base}.ts`, join(base, "index.ts")].find((c) => existsSync(c)) ?? null;
const resolveIn = (alias: string) => (from: string, spec: string): string | null => spec.startsWith("@/") ? tryFile(join(alias, spec.slice(2))) : spec.startsWith(".") ? tryFile(join(dirname(from), spec)) : null;

test("audit: everything the teen brief's own files reach is allow-listed, transitively", () => {
  const root = join(SRC, "lib", "teenBriefChecks.ts");
  const out = scanReachable(root, resolveIn(SRC), (spec) => spec in BOUNDARIES);
  expect(out.forbidden).toEqual([]);
  expect(out.reached.map((f) => f.replace(SRC + "/", "")).sort()).toEqual(["lib/proactivePause.ts", "lib/teenBrief.ts", "lib/teenBriefChecks.ts", "lib/teenBriefSources.ts", "lib/unpromptedDial.ts", "settings/unpromptedKeyNames.ts"]); // the pause switch is read here; both files are walked like the rest
  // The four providers' direct imports name no mail, memory, account, conversation or calendar module, except activity's errand list (its rows are dropped by the reader).
  for (const provider of ["alarmChat", "reminderActions", "sceneWeather", "activity"]) {
    const text = readFileSync(join(SRC, "lib", `${provider}.ts`), "utf8");
    const specs = [...text.matchAll(/from\s+["']([^"']+)["']/g)].map((m) => m[1]!).filter((spec) => FORBIDDEN.test(spec));
    expect(specs).toEqual(provider === "activity" ? ["@/lib/errands/errand"] : []);
  }
});

test("audit canary: the scanner catches a forbidden import in every form (named, side-effect, require, dynamic, export-from) and leaves a harmless one alone", () => {
  const dir = mkdtempSync(join(tmpdir(), "home04-scan-"));
  const put = (name: string, body: string) => { mkdirSync(dirname(join(dir, name)), { recursive: true }); writeFileSync(join(dir, name), body); };
  const forms: Record<string, string> = {
    named: 'import { send } from "@/lib/accounts/mailTool";',
    sideEffect: 'import "@/lib/accounts/sessions";',
    required: 'const m = require("@/lib/accounts/sessions");',
    dynamic: 'const m = await import("@/lib/accounts/sessions");',
    reexport: 'export { x } from "@/lib/memory";',
  };
  put("a.ts", 'import { y } from "./harmless";\n' + Object.keys(forms).map((k) => `import "./${k}";`).join("\n") + "\nexport const a = y;\n");
  for (const [name, line] of Object.entries(forms)) put(`${name}.ts`, `import "./deep/${name}";\n`) , put(`deep/${name}.ts`, `${line}\nexport const v = 1;\n`); // each one two hops down
  put("harmless.ts", 'import { z } from "./other";\nexport const y = z;\n');
  put("other.ts", "export const z = 1;\n");
  const found = scanReachable(join(dir, "a.ts"), resolveIn(dir), () => false);
  for (const name of Object.keys(forms)) expect(found.forbidden.some((line) => line.includes(`deep/${name}.ts`))).toBe(true);
  expect(found.forbidden.length).toBe(Object.keys(forms).length);
  const clean = scanReachable(join(dir, "harmless.ts"), resolveIn(dir), () => false);
  expect(clean.forbidden).toEqual([]);
  expect(clean.reached.length).toBe(2);
});

test("runtime canary: other people's reminders, lists and a family or errand row never reach the real readers", async () => {
  const teen = person("teen"); const adult = person("adult");
  const at = new Date().toISOString();
  const job = (id: string, who: PersonRow, task: string) => db.insert(scheduledJobs).values({ id, kind: "core", packageId: "core", job: "reminders.fire", personId: who.id, inputs: JSON.stringify({ task }), when: "tomorrow", nextRunAt: new Date(Date.now() + 3600_000).toISOString(), createdAt: at }).run();
  job("job-adult-1", adult, "Adult's private reminder"); job("job-teen-1", teen, "Return library book");
  const household = createList(adult, { kind: "todo", title: "Family", scope: "household" });
  if (household.ok) addItem(adult, household.value.id, { text: "Household item someone else typed" });
  const own = (await realTeenBriefReaders.reminders(teen.id)).join(" ");
  expect(own).toContain("Return library book");
  expect(own).not.toContain("Adult's");
  expect((await realTeenBriefReaders.tasks(teen.id)).join(" ")).not.toContain("Household item");
  expect((await realTeenBriefReaders.activity(teen.id)).join(" ")).toBe("");
});

test("real sources: tasks come only from the teen's own lists", async () => {
  const teen = person("teen"); const other = person("adult");
  const mine = createList(teen, { kind: "todo", title: "Mine", scope: "person" }); const theirs = createList(other, { kind: "todo", title: "Theirs", scope: "person" });
  expect(mine.ok && theirs.ok).toBe(true);
  if (!mine.ok || !theirs.ok) return;
  expect(addItem(teen, mine.value.id, { text: "Read chapter 4" }).ok).toBe(true);
  expect(addItem(other, theirs.value.id, { text: "Secret errand" }).ok).toBe(true);
  const lines = await realTeenBriefReaders.tasks(teen.id);
  expect(lines).toContain("Read chapter 4");
  expect(lines.join(" ")).not.toContain("Secret errand");
  expect(await realTeenBriefReaders.reminders(other.id)).toEqual([]);
});

test("scheduler: real delivery to the teen alone, once a day, never for a child or an adult with a stored ON, and not when the guardian turns it off", async () => {
  const boss = person("owner"); const teen = person("teen"); const child = person("child"); const adult = person("adult"); const other = person("teen");
  setHouseholdSettingValue("household.quiet_hours.from", "03:00"); setHouseholdSettingValue("household.quiet_hours.to", "03:01"); // a window nobody is in
  expect(teenBriefChecks().length).toBe(0);
  writeLayerRow(teen.id, KEY, "true", teen.id); // teen-written: no check
  expect(teenBriefChecks().length).toBe(0);
  expect(setValue(boss, `person:${teen.id}`, KEY, true).ok).toBe(true);
  writeLayerRow(child.id, KEY, "true", boss.id); writeLayerRow(adult.id, KEY, "true", boss.id); // stored ON for a child and an adult
  writeLayerRow(other.id, KEY, "false", boss.id);
  const clock = { at: new Date("2026-12-24T12:00:00Z") };
  const deps = { now: () => clock.at, zone: () => "UTC", readers: bag([]) as TeenBriefReaders };
  const checks = teenBriefChecks(deps);
  expect(checks.map((c) => c.personId)).toEqual([teen.id]); // no check for the child, the adult or the teen whose switch is off
  const delivered = (who: PersonRow) => db.select().from(notificationDeliveries).where(eq(notificationDeliveries.recipientId, who.id)).all().filter((row) => row.typeId === "brief.teen");
  clock.at = new Date("2026-12-24T06:00:00Z");
  await checks[0]!.run();
  expect(delivered(teen).length).toBe(0); // before 07:00
  clock.at = new Date("2026-12-24T07:30:00Z");
  await checks[0]!.run(); await checks[0]!.run();
  const rows = delivered(teen);
  expect(rows.length).toBe(1);
  expect(JSON.parse(rows[0]!.channels)).toEqual(["in_app"]);
  expect(rows[0]!.text).toContain("Pack gym bag");
  expect(rows[0]!.text).not.toContain("Invoice");
  expect(listPending(teen).some((n) => n.typeId === "brief.teen")).toBe(true); // what the teen's own bell shows
  for (const who of [boss, child, adult, other]) expect(db.select().from(notificationDeliveries).where(eq(notificationDeliveries.recipientId, who.id)).all().length).toBe(0);
  expect(db.select().from(morningNoteRuns).where(eq(morningNoteRuns.personId, teen.id)).get()?.day).toBe("2026-12-24");
  expect(setValue(boss, `person:${teen.id}`, KEY, false).ok).toBe(true);
  clock.at = new Date("2026-12-25T07:30:00Z");
  await checks[0]!.run(); // guardian turned it off: the already-built check stops too
  expect(delivered(teen).length).toBe(1);
});

test("scheduler: inside the teen's quiet time nothing is sent and the day is not used up, so it goes out once quiet time ends", async () => {
  const boss = person("owner"); const teen = person("teen");
  setHouseholdSettingValue("household.quiet_hours.from", "03:00"); setHouseholdSettingValue("household.quiet_hours.to", "03:01");
  expect(setValue(boss, `person:${teen.id}`, KEY, true).ok).toBe(true);
  expect(setValue(boss, `person:${teen.id}`, "person.chat_quiet.enabled", true).ok).toBe(true);
  expect(setValue(boss, `person:${teen.id}`, "person.chat_quiet.from", "00:00").ok).toBe(true);
  expect(setValue(boss, `person:${teen.id}`, "person.chat_quiet.to", "23:59").ok).toBe(true);
  const clock = { at: new Date("2026-12-24T07:30:00Z") };
  const [check] = teenBriefChecks({ now: () => clock.at, zone: () => "UTC", readers: bag([]) as TeenBriefReaders });
  const count = () => db.select().from(notificationDeliveries).where(eq(notificationDeliveries.recipientId, teen.id)).all().filter((r) => r.typeId === "brief.teen").length;
  await check!.run();
  expect(count()).toBe(0);
  expect(db.select().from(morningNoteRuns).where(eq(morningNoteRuns.personId, teen.id)).get()).toBeUndefined();
  expect(setValue(boss, `person:${teen.id}`, "person.chat_quiet.enabled", false).ok).toBe(true);
  await check!.run();
  expect(count()).toBe(1);
});

test("the stamp counts only while the stamping guardian is live: soft-deleted, demoted or erased reads OFF", () => {
  const teen = person("teen");
  const stamped = (role: "admin" | "owner") => { const g = person("adult"); db.update(people).set({ role }).where(eq(people.id, g.id)).run(); writeLayerRow(teen.id, KEY, "true", g.id); return g; };
  const g1 = stamped("admin");
  expect(teenBriefOn(teen.id)).toBe(true);
  db.update(people).set({ deletedAt: new Date().toISOString() }).where(eq(people.id, g1.id)).run();
  expect(teenBriefOn(teen.id)).toBe(false); // soft-deleted
  const g2 = stamped("owner");
  expect(teenBriefOn(teen.id)).toBe(true);
  db.update(people).set({ role: "adult" }).where(eq(people.id, g2.id)).run();
  expect(teenBriefOn(teen.id)).toBe(false); // demoted
  const g3 = stamped("admin");
  expect(teenBriefOn(teen.id)).toBe(true);
  db.delete(people).where(eq(people.id, g3.id)).run();
  expect(teenBriefOn(teen.id)).toBe(false); // erased
});

test("a brief that fails to prepare is silent to the teen (no check_failed notice) and leaves one plain Repairs line", async () => {
  const boss = person("owner"); const teen = person("teen");
  setHouseholdSettingValue("household.quiet_hours.from", "03:00"); setHouseholdSettingValue("household.quiet_hours.to", "03:01");
  expect(setValue(boss, `person:${teen.id}`, KEY, true).ok).toBe(true);
  const broken = { ...bag([]), reminders: () => { throw new TeenBriefSourceError("forced"); } } as unknown as TeenBriefReaders;
  const scheduler = createProactiveScheduler({ checks: () => teenBriefChecks({ now: () => new Date("2026-12-24T07:30:00Z"), zone: () => "UTC", readers: broken }) });
  await scheduler.tick();
  expect(db.select().from(notificationDeliveries).where(eq(notificationDeliveries.recipientId, teen.id)).all()).toEqual([]);
  const lines = listIssues().filter((issue) => issue.source === "teen_brief");
  expect(lines.length).toBe(1);
  expect(lines[0]!.title).toBe("The teen brief could not be prepared");
  expect(listIssues().some((issue) => issue.source === "proactive")).toBe(false);
});

test("the teen brief is private: read aloud on a shared speaker says only that a notice is waiting", async () => {
  expect(getNotificationType("brief.teen")?.privacy).toBe(true);
  const teen = person("teen");
  setHouseholdSettingValue("household.quiet_hours.from", "03:00"); setHouseholdSettingValue("household.quiet_hours.to", "03:01");
  const pod = createDevice("pod", "Kitchen", teen.id, ["speaker"]); touchDevice(pod.id);
  writeLayerRow(teen.id, "notifications.read_aloud", JSON.stringify("all-brief"));
  const said: string[] = [];
  __setNoticeSpeakerForTests((call) => { said.push(call.text); });
  const result = readAloudNotice(getNotificationType("brief.teen")!, teen, "Pack gym bag and Math worksheet due Friday", new Date(2026, 9, 6, 12, 0));
  __setNoticeSpeakerForTests(null);
  expect(result).toBe("spoken");
  expect(said).toEqual(["You have a new notice."]);
});
