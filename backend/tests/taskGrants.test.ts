// TASK-05: grants given to a scheduled task at hand-off. The store, the refusals, and the policy node's use of a live grant.
import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { taskGrants, taskGrantUses } from "@/db/schema";
import { resetDb } from "./reset-db";
import { createBenchPeople } from "../scripts/bench/conversationRunner";
import { createTurnSchedule, cancelTurnSchedule } from "@/lib/schedules/turnSchedules";
import { GRANT_KINDS, NEVER_GRANTABLE, claimGrant, createGrant, grantKindFor, listGrantUses, listGrants, revokeGrant } from "@/lib/taskGrants";
import { policyNode } from "@/lib/turnMachine/nodes/policy";
import type { TurnState } from "@/lib/turnMachine/contract";
import { neverAlone } from "@/lib/neverAlone";

let ownerId = "";
let childId = "";
let taskId = "";
const owner = () => ({ id: ownerId, role: "owner" });

beforeEach(() => {
  resetDb();
  const people = createBenchPeople();
  ownerId = people.owner.id;
  childId = people.child.id;
  const made = createTurnSchedule({ person: owner(), text: "Check my week and add what is missing", time: "07:00", days: [1, 2, 3, 4, 5] });
  if (!made.ok) throw new Error(made.text);
  taskId = made.task.id;
});

const claim = (tool: string, args: Record<string, unknown>, extra: Partial<Parameters<typeof claimGrant>[0]> = {}) =>
  claimGrant({ personId: ownerId, taskId, tool, args, band: "adult", tainted: false, ...extra });

describe("what can be granted", () => {
  test("every kind on the never-alone list is refused, whatever the wording", () => {
    for (const kind of [...NEVER_GRANTABLE, "delete_list", "delete_event"]) {
      const result = createGrant({ person: owner(), taskId, grant: { kind } });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toBe("never_alone");
    }
    expect(listGrants(ownerId, taskId)).toHaveLength(0);
  });
  test("no kind on the closed list is itself a never-alone action", () => {
    for (const info of GRANT_KINDS) expect(neverAlone({ action: info.kind })).toBe(false);
    expect(GRANT_KINDS.map((info) => info.kind).sort()).toEqual(["add_calendar_event", "house_scene", "send_reply_to_known_contact", "set_reminder"]);
  });
  test("a kind outside the list is refused", () => {
    expect(createGrant({ person: owner(), taskId, grant: { kind: "post_to_social" } })).toMatchObject({ ok: false, reason: "unknown_kind" });
  });
  test("a child or teen cannot grant, and nobody grants on another person's task", () => {
    expect(createGrant({ person: { id: ownerId, role: "child" }, taskId, grant: { kind: "set_reminder" } })).toMatchObject({ ok: false, reason: "not_allowed" });
    expect(createGrant({ person: { id: ownerId, role: "teen" }, taskId, grant: { kind: "set_reminder" } })).toMatchObject({ ok: false, reason: "not_allowed" });
    expect(createGrant({ person: { id: childId, role: "owner" }, taskId, grant: { kind: "set_reminder" } })).toMatchObject({ ok: false, reason: "no_task" });
  });
  test("defaults are 5 uses and 7 days; limits are bounded", () => {
    const now = new Date("2026-12-23T12:00:00Z");
    const made = createGrant({ person: owner(), taskId, grant: { kind: "set_reminder" }, now });
    expect(made.ok && made.grant.uses_max).toBe(5);
    expect(made.ok && made.grant.expires_at).toBe("2026-12-30T12:00:00.000Z");
    expect(createGrant({ person: owner(), taskId, grant: { kind: "set_reminder", uses: 0 } })).toMatchObject({ ok: false, reason: "invalid" });
    expect(createGrant({ person: owner(), taskId, grant: { kind: "set_reminder", expires_days: 400 } })).toMatchObject({ ok: false, reason: "invalid" });
  });
});

describe("using a grant", () => {
  test("a use counts down, is written to the history, and the last use closes the grant", async () => {
    createGrant({ person: owner(), taskId, grant: { kind: "add_calendar_event", uses: 2 } });
    expect((await claim("calendar", { action: "add", title: "Dentist" })).ok).toBe(true);
    expect(listGrants(ownerId, taskId)[0]).toMatchObject({ uses_left: 1, state: "live" });
    expect((await claim("calendar", { action: "add", title: "Gym" })).ok).toBe(true);
    expect(listGrants(ownerId, taskId)[0]).toMatchObject({ uses_left: 0, state: "used_up" });
    expect((await claim("calendar", { action: "add", title: "Third" })).ok).toBe(false);
    expect(listGrantUses(ownerId, taskId).map((row) => row.summary).sort()).toEqual(['Added "Dentist" to the calendar.', 'Added "Gym" to the calendar.']);
  });
  test("an expired grant falls back to the normal path", async () => {
    createGrant({ person: owner(), taskId, grant: { kind: "set_reminder", expires_days: 1 }, now: new Date("2026-12-01T00:00:00Z") });
    expect((await claim("remind", {}, { now: new Date("2026-12-03T00:00:00Z") })).ok).toBe(false);
    expect(listGrants(ownerId, taskId, new Date("2026-12-03T00:00:00Z"))[0]!.state).toBe("expired");
    expect(db.select().from(taskGrantUses).all()).toHaveLength(0);
  });
  test("a revoked grant stops at once; someone else cannot revoke it", async () => {
    const made = createGrant({ person: owner(), taskId, grant: { kind: "set_reminder" } });
    if (!made.ok) throw new Error("no grant");
    expect(revokeGrant(childId, made.grant.id)).toBe(false);
    expect((await claim("remind", {})).ok).toBe(true);
    expect(revokeGrant(ownerId, made.grant.id)).toBe(true);
    expect((await claim("remind", {})).ok).toBe(false);
    expect(listGrants(ownerId, taskId)[0]!.state).toBe("revoked");
  });
  test("cancelling the task revokes its grants", async () => {
    createGrant({ person: owner(), taskId, grant: { kind: "set_reminder" } });
    expect(cancelTurnSchedule(ownerId, taskId)).toBe("stopped");
    expect((await claim("remind", {})).ok).toBe(false);
    expect(db.select().from(taskGrants).where(eq(taskGrants.taskId, taskId)).all()[0]!.revokedAt).not.toBeNull();
  });
  test("a kind not granted, a child band, outside content and another task are all refused", async () => {
    createGrant({ person: owner(), taskId, grant: { kind: "set_reminder" } });
    expect((await claim("calendar", { action: "add", title: "x" })).ok).toBe(false);
    expect((await claim("remind", {}, { band: "child" })).ok).toBe(false);
    expect((await claim("remind", {}, { tainted: true })).ok).toBe(false);
    expect((await claim("remind", {}, { taskId: "sched-other" })).ok).toBe(false);
    expect(listGrants(ownerId, taskId)[0]!.uses_left).toBe(5);
  });
  test("an action for another person, or a delete, is never cleared even with a live grant", async () => {
    createGrant({ person: owner(), taskId, grant: { kind: "add_calendar_event" } });
    expect((await claim("calendar", { action: "add", title: "x", forAnotherPerson: true })).ok).toBe(false);
    expect((await claim("calendar", { action: "remove" })).ok).toBe(false);
    expect(grantKindFor("calendar", { action: "remove" })).toBeNull();
    expect(grantKindFor("lists", { action: "delete_list" })).toBeNull();
  });
  test("a mail send is cleared only for a reply to people the address book holds", async () => {
    createGrant({ person: owner(), taskId, grant: { kind: "send_reply_to_known_contact" } });
    const args = { action: "send", to: ["mia@example.com"], reply_to: "m1", body: "ok" };
    expect((await claim("mail", args)).ok).toBe(false);
    expect((await claim("mail", args, { knownRecipients: async () => false })).ok).toBe(false);
    expect((await claim("mail", { ...args, reply_to: undefined }, { knownRecipients: async () => true })).ok).toBe(false);
    expect((await claim("mail", args, { knownRecipients: async () => true })).ok).toBe(true);
    expect(listGrants(ownerId, taskId)[0]!.uses_left).toBe(4);
  });
});

describe("policyNode on an unattended run", () => {
  function state(extra: Record<string, unknown> = {}): TurnState {
    return { actor: { id: ownerId, role: "owner" }, surface: "chat", speakerEvidence: { kind: "person" }, context: [], crisis: false, temporary: false, utterance: "run my morning check", calendarAllowed: true, mailAllowed: true, background: { grants: () => [], taskId }, ...extra } as unknown as TurnState;
  }
  const decide = async (s: TurnState, tool: string, args: Record<string, unknown>) => (await policyNode(s, { calls: [{ id: "c1", tool, args }] }, new AbortController().signal)).output.entries[0]!.decision;

  test("without a grant the unattended path is unchanged: the step is refused", async () => {
    expect(await decide(state(), "calendar", { action: "add", title: "Dentist" })).toMatchObject({ allow: false, reason: "background_not_allowed" });
    expect(await decide(state(), "remind", { text: "call Mia" })).toMatchObject({ allow: false, reason: "background_not_allowed" });
  });
  test("with a live grant the step proceeds without a card and the use is recorded", async () => {
    createGrant({ person: owner(), taskId, grant: { kind: "add_calendar_event", uses: 3 } });
    expect(await decide(state(), "calendar", { action: "add", title: "Dentist" })).toEqual({ allow: true });
    expect(listGrants(ownerId, taskId)[0]!.uses_left).toBe(2);
    expect(listGrantUses(ownerId, taskId)[0]!.summary).toBe('Added "Dentist" to the calendar.');
  });
  test("an exhausted grant falls back to the refusal", async () => {
    createGrant({ person: owner(), taskId, grant: { kind: "add_calendar_event", uses: 1 } });
    expect(await decide(state(), "calendar", { action: "add", title: "A" })).toEqual({ allow: true });
    expect(await decide(state(), "calendar", { action: "add", title: "B" })).toMatchObject({ allow: false, reason: "background_not_allowed" });
  });
  test("a mail send to a new recipient stays refused under a live grant, and no use is spent", async () => {
    createGrant({ person: owner(), taskId, grant: { kind: "send_reply_to_known_contact" } });
    expect(await decide(state(), "mail", { action: "send", to: ["new@example.test"], reply_to: "m1", body: "hi" })).toMatchObject({ allow: false, reason: "background_not_allowed" });
    expect(listGrants(ownerId, taskId)[0]!.uses_left).toBe(5);
  });
  test("a run that names no task, or another task, gets no grant", async () => {
    createGrant({ person: owner(), taskId, grant: { kind: "add_calendar_event" } });
    expect(await decide(state({ background: { grants: () => [] } }), "calendar", { action: "add", title: "x" })).toMatchObject({ allow: false, reason: "background_not_allowed" });
    expect(await decide(state({ background: { grants: () => [], taskId: "sched-other" } }), "calendar", { action: "add", title: "x" })).toMatchObject({ allow: false, reason: "background_not_allowed" });
  });
});
