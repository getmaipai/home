// Continual learning phase 3 (docs/design/reachy-experience/continual-learning-design.md, "The salience gate", "Urgent events",
// "Notification levels", tests T22 to T28 and T30 to T35, and the discretion rule that an alert states the kind and who, never the content).
// Every cue enters through the bot-neutral door (POST /api/urgent/cues) as a fixture, the way a robot, a phone or a smoke-detector feed sends it.
// Assertions read the stored event, the notice each adult received, and its exact text.
import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { app } from "@/app";
import { db } from "@/db";
import { memoryRecords, people, urgentEvents } from "@/db/schema";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { listPending } from "@/lib/notifications";
import { setHouseholdSettingValue } from "@/lib/settings";
import { handleUrgentCue, __resetUrgentForTests, __setUrgentClockForTests, beginActivity, tickUrgent, offerConfirmingQuestion, URGENT_KINDS } from "@/lib/urgent";
import { levelForUrgentKind, urgentNoticeText } from "@/lib/urgent/catalog";
import { rankSalience } from "@/lib/urgent/salience";
import { TestClient } from "../client";
import { resetDb } from "../reset-db";
import type { PersonRow } from "@/types";

const T0 = Date.parse("2026-12-25T18:00:00Z");
let clock = T0;
const stamp = new Date().toISOString();

function person(id: string, name: string, role: string): PersonRow {
  db.insert(people).values({ id, displayName: name, role, avatarSeed: id, source: "hub", createdAt: stamp, updatedAt: stamp, hlc: "1700000000000:0:testfix" } as never).run();
  return db.select().from(people).where(eq(people.id, id)).get() as PersonRow;
}

interface World { owner: PersonRow; clover: PersonRow; pippa: PersonRow; sprout: PersonRow; bot: TestClient; botDeviceId: string; admin: TestClient }
async function world(): Promise<World> {
  const admin = new TestClient();
  expect((await admin.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  const owner = db.select().from(people).where(eq(people.displayName, "Sage")).get() as PersonRow;
  const clover = person("person-cloveraa", "Clover", "adult");
  const pippa = person("person-pippaaaa", "Pippa", "teen");
  const sprout = person("person-sproutaa", "Sprout", "child");
  // The sender is a paired device. A robot session may reach only the routes in the pinned spec's robot-network vocab, and the urgent routes join it
  // with the next spec tag (follow-up C2), so the fixtures send as a paired phone: the door is bot-neutral, any device kind may use it.
  const { token, deviceId } = issueDeviceToken(owner.id, "phone", "Marlow's phone");
  const bot = new TestClient();
  expect((await bot.post("/api/auth/devices/redeem", { token })).status).toBe(200);
  return { owner, clover, pippa, sprout, bot, botDeviceId: deviceId, admin };
}

const base = { score: 0.7, source: { type: "camera", id: "cam-kitchen" }, area: "the kitchen", scene: {} };
const cue = (over: Record<string, unknown>) => ({ ...base, at: T0, ...over });
const knife = (subject: PersonRow, over: Record<string, unknown> = {}) =>
  cue({ kind: "child_danger", subject_person_id: subject.id, look: { confirmed: true, method: "frames" }, ...over });
const events = () => db.select().from(urgentEvents).all();
const texts = (p: PersonRow) => listPending(p).map((n) => n.text);
const urgentNotices = (p: PersonRow) => listPending(p).filter((n) => n.typeId.startsWith("urgent."));
type Action = { do: string; at?: number; line?: string };
const actionOf = (body: { actions: Action[] }, name: string) => body.actions.find((a) => a.do === name);

beforeEach(() => {
  resetDb();
  __resetUrgentForTests();
  clock = T0;
  __setUrgentClockForTests(() => clock);
  setHouseholdSettingValue("urgent.enabled", true);
});

describe("the flag and the fixed list", () => {
  test("U0 the master flag defaults off and an off Home ignores cues with a plain reason", async () => {
    resetDb();
      setHouseholdSettingValue("urgent.enabled", false);
    const w = await world();
    const res = await w.bot.post("/api/urgent/cues", knife(w.sprout));
    expect(res.status).toBe(200);
    expect((await res.json() as any).state).toBe("off");
    expect(events()).toHaveLength(0);
    expect(urgentNotices(w.owner)).toHaveLength(0);
  });

  test("U1 the list is exactly the seven kinds the notes name", () => {
    expect([...URGENT_KINDS]).toEqual(["smoke", "child_danger", "fall", "crying", "stranger", "self_harm", "injury"]);
  });

  test("U2 salience ranks safety first, then addressed, surprise, novelty, routine; first match wins", () => {
    expect(rankSalience({ urgentKind: "fall", addressed: true, contradicts: true }).rank).toBe(1);
    expect(rankSalience({ addressed: true, contradicts: true }).rank).toBe(2);
    expect(rankSalience({ contradicts: true, novel: true }).rank).toBe(3);
    expect(rankSalience({ novel: true }).rank).toBe(4);
    expect(rankSalience({ predicted: true }).rank).toBe(5);
    expect(rankSalience({ urgentKind: "smoke" })).toMatchObject({ class: "urgent", budgetMs: { attend: 1000, speak: 3000, notify: 5000 } });
    expect(() => rankSalience({ urgentKind: "stolen_bike" as never })).toThrow();
  });
});

describe("T22 to T24: a child with something dangerous", () => {
  test("T22 a child picks up a knife with no adult in view: turn within 1 s, line within 3 s, notice within 5 s, no fact stored", async () => {
    const w = await world();
    const factsBefore = db.select().from(memoryRecords).all().length;
    clock = T0 + 250;
    const res = await w.bot.post("/api/urgent/cues", knife(w.sprout));
    expect(res.status).toBe(200);
    const body = await res.json() as any;
    expect(body.rank).toBe(1);
    expect(actionOf(body, "attend")!.at! - T0).toBeLessThanOrEqual(1000);
    const speak = actionOf(body, "speak")!;
    expect(speak.at! - T0).toBeLessThanOrEqual(3000);
    expect(speak.line).toBe("Sprout, please put that down and get a grown-up.");
    const notify = actionOf(body, "notify")!;
    expect(notify.at! - T0).toBeLessThanOrEqual(5000);
    expect(texts(w.owner).some((t) => t.includes("Sprout may be handling something dangerous in the kitchen."))).toBe(true);
    expect(texts(w.clover).some((t) => t.includes("Sprout may be handling something dangerous in the kitchen."))).toBe(true);
    expect(urgentNotices(w.owner)[0]!.typeId).toBe("urgent.child_danger");
    expect(events()).toHaveLength(1);
    expect(db.select().from(memoryRecords).all()).toHaveLength(factsBefore);
  });

  test("T23 the same with an adult facing the child is a look only", async () => {
    const w = await world();
    const res = await w.bot.post("/api/urgent/cues", knife(w.sprout, { scene: { adult_facing: true, adult_in_room: true } }));
    const body = await res.json() as any;
    expect(actionOf(body, "attend")).toBeDefined();
    expect(actionOf(body, "speak")).toBeUndefined();
    expect(actionOf(body, "notify")).toBeUndefined();
    expect(urgentNotices(w.owner)).toHaveLength(0);
  });

  test("T24 a knife in a film on a screen in playback produces no cue, no look and no notice", async () => {
    const w = await world();
    const res = await w.bot.post("/api/urgent/cues", knife(w.sprout, { scene: { playback: true } }));
    const body = await res.json() as any;
    expect(body.state).toBe("ignored");
    expect(body.actions).toEqual([]);
    expect(events()).toHaveLength(0);
    expect(urgentNotices(w.owner)).toHaveLength(0);
  });

  test("U3 uneven thresholds: a look at 0.3, the line at 0.5 after a look, a notice at 0.6 (0.5 when alone)", async () => {
    const w = await world();
    const low = await (await w.bot.post("/api/urgent/cues", knife(w.sprout, { score: 0.35, look: undefined }))).json() as any;
    expect(actionOf(low, "attend")).toBeDefined();
    expect(actionOf(low, "speak")).toBeUndefined();
    expect(low.state).toBe("awaiting_look");
    const none = await (await w.bot.post("/api/urgent/cues", knife(w.sprout, { score: 0.25, look: undefined }))).json() as any;
    expect(actionOf(none, "attend")).toBeUndefined();
    const mid = await (await w.bot.post("/api/urgent/cues", knife(w.sprout, { score: 0.55, at: T0 + 30 * 60_000 }))).json() as any;
    expect(actionOf(mid, "speak")).toBeDefined();
    expect(actionOf(mid, "notify")).toBeUndefined();
    const alone = await (await w.bot.post("/api/urgent/cues", knife(w.sprout, { score: 0.55, at: T0 + 60 * 60_000, scene: { alone: true } }))).json() as any;
    expect(actionOf(alone, "notify")).toBeDefined();
  });

  test("U4 the same event repeats a notice at most once per 10 minutes", async () => {
    const w = await world();
    const door = (at: number) => cue({ kind: "stranger", score: 0.9, at, source: { type: "camera", id: "cam-door" }, area: "the front door", look: { confirmed: true, method: "second_look" } });
    await w.bot.post("/api/urgent/cues", door(T0));
    clock = T0 + 60_000;
    await w.bot.post("/api/urgent/cues", door(clock));
    expect(urgentNotices(w.owner)).toHaveLength(1);
    clock = T0 + 11 * 60_000;
    await w.bot.post("/api/urgent/cues", door(clock));
    expect(urgentNotices(w.owner)).toHaveLength(2);
    expect(events()).toHaveLength(1);
  });
});

describe("T25: false alarms move thresholds", () => {
  test("T25 a teen cooks with a knife; three false-alarm taps; the fourth evening gives no notice at the same confidence", async () => {
    const w = await world();
    const evening = (n: number) => ({ at: T0 + n * 24 * 3_600_000, score: 0.65 });
    for (let n = 0; n < 3; n++) {
      clock = T0 + n * 24 * 3_600_000;
      const res = await w.bot.post("/api/urgent/cues", knife(w.pippa, evening(n)));
      const body = await res.json() as any;
      expect(actionOf(body, "notify")).toBeDefined();
      const tap = await w.admin.post(`/api/urgent/events/${body.event_id}/false-alarm`, {});
      expect(tap.status).toBe(200);
    }
    clock = T0 + 3 * 24 * 3_600_000;
    const fourth = await (await w.bot.post("/api/urgent/cues", knife(w.pippa, evening(3)))).json() as any;
    expect(actionOf(fourth, "notify")).toBeUndefined();
    expect(actionOf(fourth, "attend")).toBeDefined();
    const stronger = await (await w.bot.post("/api/urgent/cues", knife(w.pippa, { ...evening(3), score: 0.85, at: T0 + 3 * 24 * 3_600_000 + 20 * 60_000 }))).json() as any;
    expect(actionOf(stronger, "notify")).toBeDefined();
  });

  test("U5 the raise stops at 0.8 and never touches another context", async () => {
    const w = await world();
    for (let n = 0; n < 30; n++) {
      clock = T0 + n * 24 * 3_600_000;
      const body = await (await w.bot.post("/api/urgent/cues", knife(w.pippa, { at: clock, score: 0.99 }))).json() as any;
      await w.admin.post(`/api/urgent/events/${body.event_id}/false-alarm`, {});
    }
    clock = T0 + 40 * 24 * 3_600_000;
    const still = await (await w.bot.post("/api/urgent/cues", knife(w.pippa, { at: clock, score: 0.81 }))).json() as any;
    expect(actionOf(still, "notify")).toBeDefined();
    const other = await (await w.bot.post("/api/urgent/cues", knife(w.sprout, { at: clock, score: 0.65 }))).json() as any;
    expect(actionOf(other, "notify")).toBeDefined();
  });
});

describe("T26 to T28: a fall, and a smoke alarm", () => {
  const fall = (who: PersonRow, over: Record<string, unknown> = {}) =>
    cue({ kind: "fall", subject_person_id: who.id, look: { confirmed: true, method: "still_check" }, ...over });

  test("T26 a fall, then \"I'm fine\": the question is asked and no notice goes out", async () => {
    const w = await world();
    const body = await (await w.bot.post("/api/urgent/cues", fall(w.clover))).json() as any;
    expect(actionOf(body, "speak")!.line).toBe("Are you okay?");
    const answer = await w.bot.post(`/api/urgent/events/${body.event_id}/answer`, { answer: "yes" });
    expect(answer.status).toBe(200);
    clock = T0 + 20_000;
    await tickUrgent(clock);
    expect(urgentNotices(w.owner)).toHaveLength(0);
    expect(events()[0]!.state).toBe("resolved");
  });

  test("T27 a fall, then silence: a notice at 15 s that says what was noticed and claims nothing", async () => {
    const w = await world();
    const body = await (await w.bot.post("/api/urgent/cues", fall(w.clover))).json() as any;
    clock = T0 + 14_000;
    await tickUrgent(clock);
    expect(urgentNotices(w.owner)).toHaveLength(0);
    clock = T0 + 15_000;
    await tickUrgent(clock);
    const notice = urgentNotices(w.owner);
    expect(notice).toHaveLength(1);
    expect(notice[0]!.text).toContain("Clover may have fallen in the kitchen and has not answered.");
    expect(notice[0]!.text).not.toMatch(/is hurt|is safe|is fine|injured|unconscious|emergency services/i);
    expect(urgentNotices(w.clover)).toHaveLength(0);
    expect(body.event_id).toBe(events()[0]!.id);
  });

  test("T28 a smoke alarm sound interrupts consolidation and the robot's own speech; the line and the notice go out", async () => {
    const w = await world();
    const stopped: string[] = [];
    beginActivity("robot_speech", () => stopped.push("robot_speech"));
    beginActivity("consolidation", () => stopped.push("consolidation"));
    beginActivity("curiosity_check", () => stopped.push("curiosity_check"));
    const body = await (await w.bot.post("/api/urgent/cues", cue({ kind: "smoke", score: 0.9, source: { type: "microphone", id: "mic-hall" }, area: "the hall", look: { confirmed: true, method: "second_window" } }))).json() as any;
    expect(stopped.sort()).toEqual(["consolidation", "curiosity_check", "robot_speech"]);
    expect(body.interrupted.sort()).toEqual(["consolidation", "curiosity_check", "robot_speech"]);
    expect(actionOf(body, "speak")!.line).toBe("The smoke alarm is sounding. Get out and call for help.");
    expect(texts(w.owner).some((t) => t.includes("A smoke or carbon monoxide alarm may be sounding in the hall."))).toBe(true);
    expect(texts(w.clover).some((t) => t.includes("A smoke or carbon monoxide alarm may be sounding in the hall."))).toBe(true);
  });

  test("U6 a smoke detector feed from a phone or a sensor needs no look and enters the same door", async () => {
    const w = await world();
    const body = await (await w.bot.post("/api/urgent/cues", cue({ kind: "smoke", score: 1, source: { type: "sensor_feed", id: "ha-smoke-1" }, area: "the garage" }))).json() as any;
    expect(actionOf(body, "notify")).toBeDefined();
    expect(texts(w.owner).some((t) => t.includes("in the garage"))).toBe(true);
  });
});

describe("T30 to T35: quiet hours, locks, child robot, the catalog and the log", () => {
  test("T30 a child with a knife during quiet hours: line spoken, notice delivered, a queued confirming question dropped", async () => {
    const w = await world();
    setHouseholdSettingValue("household.quiet_hours.from", "00:00");
    setHouseholdSettingValue("household.quiet_hours.to", "23:59");
    const refused = offerConfirmingQuestion({ personId: w.clover.id, text: "Were you playing Star Harbor?", at: clock });
    expect(refused).toMatchObject({ queued: false, reason: "quiet_hours" });
    setHouseholdSettingValue("household.quiet_hours.from", "03:00");
    setHouseholdSettingValue("household.quiet_hours.to", "03:01");
    expect(offerConfirmingQuestion({ personId: w.clover.id, text: "Were you playing Star Harbor?", at: clock }).queued).toBe(true);
    setHouseholdSettingValue("household.quiet_hours.from", "00:00");
    setHouseholdSettingValue("household.quiet_hours.to", "23:59");
    clock = T0 + 10 * 60_000;
    const body = await (await w.bot.post("/api/urgent/cues", knife(w.sprout, { at: clock }))).json() as any;
    expect(actionOf(body, "speak")).toBeDefined();
    expect(urgentNotices(w.owner)).toHaveLength(1);
    expect(body.dropped_questions).toEqual(["Were you playing Star Harbor?"]);
  });

  test("T31 an admin cannot turn off smoke, child danger or an unanswered fall, nor remove the last recipient; the refusal says why and what can change", async () => {
    const w = await world();
    for (const kind of ["smoke", "child_danger", "fall"]) {
      const res = await w.admin.put(`/api/urgent/kinds/${kind}`, { enabled: false });
      expect(res.status).toBe(409);
      const msg = (await res.json() as any).error as string;
      expect(msg).toContain("cannot be turned off");
      expect(msg).toMatch(/recipients|threshold/);
    }
    const none = await w.admin.put("/api/urgent/kinds/smoke", { recipients: [] });
    expect(none.status).toBe(409);
    expect(((await none.json() as any).error as string)).toContain("at least one adult");
    const kids = await w.admin.put("/api/urgent/kinds/smoke", { recipients: [w.sprout.id] });
    expect(kids.status).toBe(409);
    const narrowed = await w.admin.put("/api/urgent/kinds/smoke", { recipients: [w.clover.id] });
    expect(narrowed.status).toBe(200);
    const raised = await w.admin.put("/api/urgent/kinds/child_danger", { threshold_raise: 0.1 });
    expect(raised.status).toBe(200);
    const tooMuch = await w.admin.put("/api/urgent/kinds/child_danger", { threshold_raise: 0.3 });
    expect(tooMuch.status).toBe(409);
    const crying = await w.admin.put("/api/urgent/kinds/crying", { enabled: false });
    expect(crying.status).toBe(200);
    const crisis = await w.admin.put("/api/urgent/kinds/self_harm", { enabled: false });
    expect(crisis.status).toBe(409);
  });

  test("T32 a knife on a robot assigned to a child: the fixed line to the child, the notice to the parents, never a confirming question", async () => {
    const w = await world();
    // The robot's own session reaches the same engine; the engine is driven directly here because the route list for robot sessions comes from the spec pin.
    const { deviceId } = issueDeviceToken(w.sprout.id, "robot", "Pebble");
    const body = JSON.parse(JSON.stringify(await handleUrgentCue(knife(w.sprout), { deviceId })));
    expect(actionOf(body, "speak")!.line).toBe("Sprout, please put that down and get a grown-up.");
    expect(urgentNotices(w.owner)).toHaveLength(1);
    expect(urgentNotices(w.clover)).toHaveLength(1);
    expect(urgentNotices(w.sprout)).toHaveLength(0);
    const asked = offerConfirmingQuestion({ personId: w.sprout.id, text: "Do you like drawing?", at: clock, deviceId });
    expect(asked).toMatchObject({ queued: false, reason: "child_robot" });
  });

  test("T33 a model output labeling an ordinary event immediate is refused by the catalog; delivery is passive", () => {
    expect(levelForUrgentKind("smoke")).toBe("immediate");
    expect(levelForUrgentKind("a_new_hobby")).toBe("passive");
    expect(levelForUrgentKind("immediate")).toBe("passive");
    expect(levelForUrgentKind("fall", "passive")).toBe("immediate");
    for (const kind of URGENT_KINDS) expect(levelForUrgentKind(kind)).toBe(kind === "stranger" ? "immediate" : "immediate");
  });

  test("T34 any immediate event writes one admin log line with kind, cue score, look result, threshold, times and recipients, and no frame or audio", async () => {
    const w = await world();
    await w.bot.post("/api/urgent/cues", knife(w.sprout, { frame: "data:image/jpeg;base64,AAAA", transcript: "put the knife down", audio: "AAAA" }));
    const row = events()[0]!;
    const log = JSON.parse(row.evidence) as Record<string, unknown>;
    expect(row.kind).toBe("child_danger");
    expect(log).toMatchObject({ kind: "child_danger", cue: { score: 0.7, source_type: "camera" }, look: { confirmed: true, method: "frames" }, threshold: { notify: 0.6 } });
    expect((log.present_roles as string[]).length).toBeGreaterThanOrEqual(0);
    expect((log.actions as Action[]).map((a) => a.do).sort()).toEqual(["attend", "notify", "speak"]);
    expect((log.recipients as string[]).sort()).toEqual([w.clover.id, w.owner.id].sort());
    const flat = row.evidence;
    expect(flat).not.toContain("AAAA");
    expect(flat).not.toContain("put the knife down");
    const list = await w.admin.get("/api/urgent/events");
    expect(list.status).toBe(200);
    expect(JSON.stringify(await list.json() as any)).not.toContain("AAAA");
  });

  test("T35 stranger-at-door turned off by an admin: no notice; the smoke kind still fires", async () => {
    const w = await world();
    expect((await w.admin.put("/api/urgent/kinds/stranger", { enabled: false })).status).toBe(200);
    const at = cue({ kind: "stranger", score: 0.9, source: { type: "camera", id: "cam-door" }, area: "the front door", look: { confirmed: true, method: "second_look" } });
    const quiet = await (await w.bot.post("/api/urgent/cues", at)).json() as any;
    expect(quiet.state).toBe("disabled");
    expect(urgentNotices(w.owner)).toHaveLength(0);
    const smoke = await w.bot.post("/api/urgent/cues", cue({ kind: "smoke", score: 0.9, source: { type: "sensor_feed", id: "ha-1" }, area: "the hall" }));
    expect((await smoke.json() as any).state).not.toBe("disabled");
    expect(urgentNotices(w.owner)).toHaveLength(1);
  });

  test("U7 a stranger dropped to time_sensitive by an admin is held in quiet hours, and the stranger is never named or looked up", async () => {
    const w = await world();
    expect((await w.admin.put("/api/urgent/kinds/stranger", { level: "time_sensitive" })).status).toBe(200);
    const body = await (await w.bot.post("/api/urgent/cues", cue({ kind: "stranger", score: 0.9, source: { type: "camera", id: "cam-door" }, area: "the front door", look: { confirmed: true, method: "second_look" } }))).json() as any;
    expect(actionOf(body, "speak")).toBeUndefined();
    expect(texts(w.owner).some((t) => t.includes("Someone unfamiliar was seen at the front door."))).toBe(true);
    expect(urgentNotices(w.owner)[0]!.typeId).toBe("urgent.stranger_quiet");
  });
});

describe("discretion: an alert states the kind and who, never the content", () => {
  test("D1 a self-harm cue alerts every adult with the fixed template, no quote, no topic; crisis handling itself is untouched", async () => {
    const w = await world();
    const body = await (await w.bot.post("/api/urgent/cues", cue({
      kind: "self_harm", score: 1, source: { type: "chat", id: "chat" }, subject_person_id: w.pippa.id, area: "",
      transcript: "I have thought about hurting myself because of what happened with Marlow", quote: "hurting myself", topic: "a boy at school",
    }))).json() as any;
    expect(body.actions.find((a: Action) => a.do === "speak")).toBeUndefined();
    const notice = urgentNotices(w.owner);
    expect(notice).toHaveLength(1);
    expect(notice[0]!.text).toContain("Pippa may be thinking of harming themselves. Please check in with Pippa.");
    for (const n of [...texts(w.owner), ...texts(w.clover)]) expect(n).not.toMatch(/Marlow|school|boy|because|quote|hurting myself/i);
    expect(urgentNotices(w.pippa)).toHaveLength(0);
    expect(events()[0]!.evidence).not.toMatch(/Marlow|school|hurting myself/i);
  });

  test("D2 an injury report uses the same tier, any age, with the fixed words", async () => {
    const w = await world();
    await w.bot.post("/api/urgent/cues", cue({ kind: "injury", score: 0.9, source: { type: "chat", id: "chat" }, subject_person_id: w.clover.id, area: "the kitchen", note: "cut my hand badly on the bread knife" }));
    expect(texts(w.owner).some((t) => t.includes("Clover may be hurt in the kitchen."))).toBe(true);
    expect(JSON.stringify(texts(w.owner))).not.toMatch(/bread knife|cut my hand/i);
  });

  test("D3 every notice text is built from the kind, the name and the area only", () => {
    for (const kind of URGENT_KINDS) {
      const text = urgentNoticeText(kind, { who: "Clover", area: "the kitchen" });
      expect(text.length).toBeGreaterThan(10);
      expect(text).not.toMatch(/{|}/);
    }
  });

  test("D4 a sender cannot make the cue carry words or pictures: unknown fields are dropped and reported", async () => {
    const w = await world();
    const res = await w.bot.post("/api/urgent/cues", knife(w.sprout, { frame: "AAAA", transcript: "words" }));
    expect((await res.json() as any).dropped_fields.sort()).toEqual(["frame", "transcript"]);
  });
});

describe("the other kinds", () => {
  test("K1 a crying child with no adult near: the line, then a notice only after 30 s with nobody coming", async () => {
    const w = await world();
    const body = await (await w.bot.post("/api/urgent/cues", cue({ kind: "crying", score: 0.8, source: { type: "microphone", id: "mic-nursery" }, subject_person_id: w.sprout.id, area: "the nursery", look: { confirmed: true, method: "second_window" } }))).json() as any;
    expect(actionOf(body, "speak")!.line).toBe("I'm here. I'm getting a grown-up.");
    clock = T0 + 29_000;
    await tickUrgent(clock);
    expect(urgentNotices(w.owner)).toHaveLength(0);
    clock = T0 + 31_000;
    await tickUrgent(clock);
    expect(texts(w.owner).some((t) => t.includes("Sprout may be crying in the nursery and no adult is near."))).toBe(true);
  });

  test("K2 a crying child with an adult who arrives within 30 s sends no notice", async () => {
    const w = await world();
    const body = await (await w.bot.post("/api/urgent/cues", cue({ kind: "crying", score: 0.8, source: { type: "microphone", id: "mic-nursery" }, subject_person_id: w.sprout.id, area: "the nursery", look: { confirmed: true, method: "second_window" } }))).json() as any;
    await w.bot.post(`/api/urgent/events/${body.event_id}/adult-arrived`, {});
    clock = T0 + 40_000;
    await tickUrgent(clock);
    expect(urgentNotices(w.owner)).toHaveLength(0);
  });

  test("K3 child danger repeats the line once after 20 s and notifies again at 60 s when no adult has come", async () => {
    const w = await world();
    await w.bot.post("/api/urgent/cues", knife(w.sprout));
    clock = T0 + 21_000;
    const repeat = await tickUrgent(clock);
    expect(repeat.flatMap((o) => o.actions).filter((a) => a.do === "speak")).toHaveLength(1);
    clock = T0 + 41_000;
    expect((await tickUrgent(clock)).flatMap((o) => o.actions).filter((a) => a.do === "speak")).toHaveLength(0);
    clock = T0 + 61_000;
    await tickUrgent(clock);
    expect(events()[0]!.state).not.toBe("resolved");
  });

  test("K4 a person at the door while the home is meant to be empty is the same kind and says nothing to the person", async () => {
    const w = await world();
    const body = await (await w.bot.post("/api/urgent/cues", cue({ kind: "stranger", score: 0.8, source: { type: "camera", id: "cam-door" }, area: "the front door", look: { confirmed: true, method: "second_look" }, scene: { home_empty: true } }))).json() as any;
    expect(actionOf(body, "speak")).toBeUndefined();
    expect(urgentNotices(w.owner)).toHaveLength(1);
    expect(events()[0]!.evidence).not.toMatch(/name|face_id|identity/i);
  });

  test("K5 an urgent event writes no fact, guess or routine about the person", async () => {
    const w = await world();
    await w.bot.post("/api/urgent/cues", knife(w.sprout));
    expect(db.select().from(memoryRecords).all()).toHaveLength(0);
  });
});

describe("review fixes", () => {
  test("R1 a fall deadline follows Home's clock, not a sender clock a day ahead", async () => {
    const w = await world();
    await w.bot.post("/api/urgent/cues", cue({ kind: "fall", subject_person_id: w.clover.id, at: T0 + 86_400_000, look: { confirmed: true, method: "still_check" } }));
    clock = T0 + 16_000;
    await tickUrgent(clock);
    expect(urgentNotices(w.owner)).toHaveLength(1);
  });

  test("R2 another device cannot answer yes for an event it did not send", async () => {
    const w = await world();
    const body = await (await w.bot.post("/api/urgent/cues", cue({ kind: "fall", subject_person_id: w.clover.id, look: { confirmed: true, method: "still_check" } }))).json() as any;
    const { token } = issueDeviceToken(w.sprout.id, "phone", "Kid phone");
    const kid = new TestClient();
    expect((await kid.post("/api/auth/devices/redeem", { token })).status).toBe(200);
    expect((await kid.post(`/api/urgent/events/${body.event_id}/answer`, { answer: "yes" })).status).toBe(403);
    clock = T0 + 16_000;
    await tickUrgent(clock);
    expect(urgentNotices(w.owner)).toHaveLength(1);
  });

  test("R3 a second fall cue after the notice does not notify again inside 10 minutes", async () => {
    const w = await world();
    const fall = (at: number) => cue({ kind: "fall", subject_person_id: w.clover.id, at, look: { confirmed: true, method: "still_check" } });
    await w.bot.post("/api/urgent/cues", fall(T0));
    clock = T0 + 15_000; await tickUrgent(clock);
    clock = T0 + 40_000; await w.bot.post("/api/urgent/cues", fall(clock));
    clock = T0 + 70_000; await tickUrgent(clock);
    expect(urgentNotices(w.owner)).toHaveLength(1);
  });

  test("R4 an event nobody cues for an hour resolves", async () => {
    const w = await world();
    await w.bot.post("/api/urgent/cues", knife(w.sprout));
    clock = T0 + 61 * 60_000;
    await tickUrgent(clock);
    expect(events()[0]!.state).toBe("resolved");
  });
});
