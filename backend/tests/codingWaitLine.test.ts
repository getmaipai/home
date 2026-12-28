// P2 concurrency made visible: a queued session says why it waits, in one plain sentence with the number that holds it, and two people competing for
// the household's outside-agent slots are served oldest waiting first.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { db } from "@/db";
import { sessions } from "@/db/schema";
import { invalidateSessionCacheForPerson } from "@/middleware/auth";
import { registerQueueProvider } from "@/lib/jobs/householdQueue";
import { waitKindOf, waitLine } from "@/lib/codingWaitLine";
import { JOB_QUEUE_COPY } from "@/lib/jobQueueCopy";
import { createCodingSession } from "@/lib/codingSessions";
import { __setExternalCapForTests, __setSessionCapForTests, codingQueueProvider, submitTurn, turnFinished, turnState, turnWaitInfo } from "@/lib/codingTurns";
import { writeLayerRow } from "@/lib/settings";
import type { PersonRow } from "@/types";
import { TestClient } from "./client";
import { input, person, settled, startRig } from "./codingRig";

const NUMBERS = { householdExternalCap: 4, personExternalCap: 2 };
let rig: ReturnType<typeof startRig>;
beforeEach(() => { rig = startRig(); });
afterEach(() => { __setExternalCapForTests(null); __setSessionCapForTests(null); rig.restore(); });
const clients = new Map<string, TestClient>();
function clientFor(who: PersonRow): TestClient {
  const known = clients.get(who.id); if (known) return known;
  const client = new TestClient(); clients.set(who.id, client); const token = `token-${who.id}`;
  db.insert(sessions).values({ id: `auth-${who.id}`, personId: who.id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 60_000).toISOString(), createdAt: new Date().toISOString() }).run();
  invalidateSessionCacheForPerson(who.id); client.setCookieForTests(token);
  return client;
}
/** An outside-lane turn on a local fake agent (the lane is what the queue reads). */
const external = (p: PersonRow, n: number, text = "go") => submitTurn(p, createCodingSession(p, input({ title: `Task ${n}`, repo: { kind: "none", base_branch: "main", work_branch: `code/w${n}` } })).id, text, { runsOn: "external" });

describe("P2-Q-21A: the reason line", () => {
  test("each cap and the local tier get their own kind and a sentence with the number that holds the turn", () => {
    expect(waitKindOf("coding.max_external_sessions")).toBe("household_external_cap");
    expect(waitKindOf("coding.person.max_external_sessions")).toBe("person_external_cap");
    expect(waitKindOf("coding.max_sessions")).toBe("household_cap");
    expect(waitKindOf("coding.person.max_sessions")).toBe("person_cap");
    expect(waitKindOf("held_coding")).toBe("local_tier");
    expect(waitKindOf("queue")).toBe("queue");
    expect(waitKindOf(null)).toBe("queue");
    expect(waitLine("coding.max_external_sessions", "adult", NUMBERS).line).toMatch(/home limit.*4 sessions with outside agents work at once.*starts by itself.*Cancel/);
    expect(waitLine("coding.person.max_external_sessions", "adult", { ...NUMBERS, personExternalCap: 1 }).line).toMatch(/your own limit.*1 session with outside agents/);
    // the local lane keeps the queue's own words; the kind tells the screen which wait it is
    expect(waitLine("coding.max_sessions", "adult", NUMBERS)).toEqual({ kind: "household_cap", line: JOB_QUEUE_COPY["coding.max_sessions"].adult });
    expect(waitLine("coding.person.max_sessions", "adult", NUMBERS)).toEqual({ kind: "person_cap", line: JOB_QUEUE_COPY["coding.person.max_sessions"].adult });
    expect(waitLine("held_coding", "adult", NUMBERS).kind).toBe("local_tier");
    expect(waitLine("held_coding", "adult", NUMBERS).line).toMatch(/coding job is running/);
  });
  test("a child gets the plain copy with no number, and no line carries a dash or an exclamation mark", () => {
    for (const reason of ["coding.max_external_sessions", "coding.person.max_external_sessions", "coding.max_sessions", "coding.person.max_sessions"] as const) {
      expect(waitLine(reason, "child", NUMBERS).line).toBe("Waiting for its turn.");
      expect(waitLine(reason, "adult", NUMBERS).line).not.toMatch(/[\u2014!]/);
    }
    expect(JOB_QUEUE_COPY["coding.person.max_external_sessions"].adult).toMatch(/outside agent sessions.*Cancel/);
  });
  test("the home cap of outside agents: the waiting person is told the number, on the turn and on the session view", async () => {
    registerQueueProvider(codingQueueProvider);
    __setExternalCapForTests(2);
    const [a, b, c] = [person(), person(), person()];
    const first = external(a, 1); const second = external(b, 2); await settled();
    const cs = createCodingSession(c, input({ title: "Waits", repo: { kind: "none", base_branch: "main", work_branch: "code/c" } }));
    const waiting = submitTurn(c, cs.id, "wait", { runsOn: "external" }); await settled();
    expect(turnState(waiting.turn_id)).toBe("queued");
    const info = turnWaitInfo(c, waiting.turn_id)!;
    expect(info.kind).toBe("household_external_cap");
    expect(info.line).toMatch(/2 sessions with outside agents/);
    const view = (await (await clientFor(c).get(`/api/code/sessions/${cs.id}`)).json()) as { waiting: { turn_id: string; line: string; reason: string } | null };
    expect(view.waiting).toMatchObject({ turn_id: waiting.turn_id, reason: "household_external_cap" });
    expect(view.waiting!.line).toBe(info.line);
    // no other person's name or session shows in what c is told
    expect(JSON.stringify(view.waiting)).not.toContain(a.id); expect(JSON.stringify(view.waiting)).not.toContain(b.id);
    rig.agent.finishAll(); await turnFinished(first.turn_id); await turnFinished(second.turn_id); await settled(); rig.agent.finishAll(); await turnFinished(waiting.turn_id);
  });
  test("the person's own cap and the local cap each read their own sentence", async () => {
    registerQueueProvider(codingQueueProvider);
    const a = person(); writeLayerRow(a.id, "coding.person.max_external_sessions", "1");
    const one = external(a, 1); const two = external(a, 2); await settled();
    expect(turnWaitInfo(a, two.turn_id)).toMatchObject({ kind: "person_external_cap" });
    expect(turnWaitInfo(a, two.turn_id)!.line).toMatch(/your own limit.*1 session with outside agents/);
    __setSessionCapForTests(1);
    const b = person(); const c = person();
    const l1 = submitTurn(b, createCodingSession(b, input({ title: "L1" })).id, "l1"); await settled();
    const l2 = submitTurn(c, createCodingSession(c, input({ title: "L2" })).id, "l2"); await settled();
    expect(turnState(l1.turn_id)).toBe("running"); expect(turnState(l2.turn_id)).toBe("queued");
    expect(turnWaitInfo(c, l2.turn_id)).toMatchObject({ kind: "household_cap" });
    expect(turnWaitInfo(c, l2.turn_id)!.line).toContain("Too many code sessions");
    expect(turnWaitInfo(c, l1.turn_id)).toBeNull(); // a running turn is not waiting
    rig.agent.finishAll(); for (const t of [one, l1]) await turnFinished(t.turn_id); await settled(); rig.agent.finishAll(); for (const t of [two, l2]) await turnFinished(t.turn_id);
  });
  test("a local turn the queue holds for the computer's coding model reads as the local tier (the hold the queue saves on the turn)", async () => {
    registerQueueProvider(codingQueueProvider);
    registerQueueProvider(() => [{ job: { id: "held-max", personId: "p-max", jobClass: "other", category: "coding", tier: "max", state: "running", createdAt: Date.now(), typicalSeconds: 600 }, save: () => undefined }]);
    const a = person(); const held = submitTurn(a, createCodingSession(a, input()).id, "big"); await settled();
    expect(turnState(held.turn_id)).toBe("queued");
    const entry = codingQueueProvider().find((e) => e.job.id === held.turn_id)!;
    entry.job.riseReason = "held_coding"; entry.save(); // what the queue does when it holds a turn behind a Max window
    expect(turnWaitInfo(a, held.turn_id)!.kind).toBe("local_tier");
    expect(turnWaitInfo(a, held.turn_id)!.line).toMatch(/coding job is running/);
  });
});

describe("P2-Q-21B: two people compete for the outside-agent slots", () => {
  test("when the one slot frees, the person who waited longest starts first, whoever they are", async () => {
    registerQueueProvider(codingQueueProvider);
    __setExternalCapForTests(1);
    const holder = person(); const early = person(); const late = person();
    const h = external(holder, 1); await settled();
    const e = external(early, 2); await new Promise((r) => setTimeout(r, 3));
    const l = external(late, 3); await settled();
    expect(turnState(h.turn_id)).toBe("running"); expect([turnState(e.turn_id), turnState(l.turn_id)]).toEqual(["queued", "queued"]);
    rig.agent.finishAll(); await turnFinished(h.turn_id); await settled();
    expect([turnState(e.turn_id), turnState(l.turn_id)]).toEqual(["running", "queued"]);
    rig.agent.finishAll(); await turnFinished(e.turn_id); await settled();
    expect(turnState(l.turn_id)).toBe("running");
    rig.agent.finishAll(); await turnFinished(l.turn_id);
  });
  test("a person held by their own cap does not hold up a newer person behind them", async () => {
    registerQueueProvider(codingQueueProvider);
    __setExternalCapForTests(2);
    const a = person(); const b = person(); writeLayerRow(a.id, "coding.person.max_external_sessions", "1");
    const a1 = external(a, 1); await settled();
    const a2 = external(a, 2); await new Promise((r) => setTimeout(r, 3));
    const b1 = external(b, 3); await settled();
    expect(turnState(a1.turn_id)).toBe("running"); expect(turnState(a2.turn_id)).toBe("queued"); expect(turnState(b1.turn_id)).toBe("running");
    rig.agent.finishAll(); await turnFinished(a1.turn_id); await turnFinished(b1.turn_id); await settled();
    expect(turnState(a2.turn_id)).toBe("running");
    rig.agent.finishAll(); await turnFinished(a2.turn_id);
  });
});
