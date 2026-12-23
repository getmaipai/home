// PROACT-02/03: the proactive governor's eval table (rows from the 2026-12-23 design). Each row is a pure decision.
import { describe, expect, test } from "bun:test";
import { decide, type Item, type SceneInput, type SettingsInput } from "@/lib/proactive/governor";
import type { LedgerEntry } from "@/lib/proactive/followups";

const NOW = Date.parse("2026-12-23T15:00:00Z");
const scene = (over: Partial<SceneInput> = {}): SceneInput => ({
  now: NOW, present: true, bandInView: "adult", adultInView: true, childInView: false, activity: "idle", asleep: false, lastTurnAt: null,
  onCall: false, mediaPlaying: false, quietHours: false, nearest: true, connected: true, lastLowTierAt: null, hourlyCount: 0, ...over,
});
const settings = (over: Partial<SettingsInput> = {}): SettingsInput => ({ enabled: true, dial: "normal", mayAddress: true, speak: "safety_and_timely", wake: "safety_and_timely", hourlyLimit: 3, ...over });
const flood = (over: Partial<Item> = {}): Item => ({ source: "weather.severe", fingerprint: "vtec:KXXX.FF.W.0012.2026", stateKey: "severe|19", expiresAt: NOW + 4 * 3600_000, ...over });
const told = (over: Partial<LedgerEntry> = {}): LedgerEntry => ({ fingerprint: "vtec:KXXX.FF.W.0012.2026", stateKey: "severe|19", saidCount: 1, saidToday: 1, heard: true, acknowledged: false, dismissed: false, followUps: 0, lastSaidAt: NOW - 3600_000, endedSaid: false, ...over });

describe("governor eval table", () => {
  test("1 flood warning, adult there, awake, daytime: said once", () => {
    const d = decide(flood(), scene(), null, settings());
    expect(d.action).toBe("say"); expect(d.telling).toBe("first"); expect(d.wake).toBe("none");
  });
  test("3 same event, new message id, same state: nothing said", () => {
    expect(decide(flood(), scene(), told({ heard: true }), settings())).toMatchObject({ action: "drop", reason: "already_told" });
  });
  test("4 end time moves 3 hours later: one short update", () => {
    expect(decide(flood({ stateKey: "severe|22" }), scene(), told(), settings())).toMatchObject({ action: "say", telling: "update" });
  });
  test("5 upgraded to an extreme emergency: tier 1, wakes, rings through quiet hours", () => {
    const d = decide({ ...flood(), source: "weather.extreme", fingerprint: "vtec:KXXX.FF.E.0012.2026", stateKey: "extreme|19" }, scene({ asleep: true, quietHours: true, present: false }), null, settings());
    expect(d).toMatchObject({ action: "say", tier: 1, wake: "now", everyRobot: true });
  });
  test("6 canceled early, first telling heard: one short ended line", () => {
    expect(decide(flood({ canceled: true }), scene(), told({ heard: true }), settings())).toMatchObject({ action: "say", telling: "ended" });
  });
  test("6b the ended line is said once", () => {
    expect(decide(flood({ canceled: true }), scene(), told({ heard: true, endedSaid: true }), settings()).action).toBe("drop");
  });
  test("7 canceled, nobody ever heard it: nothing said", () => {
    expect(decide(flood({ canceled: true }), scene(), told({ heard: false }), settings())).toMatchObject({ action: "drop", reason: "canceled_unheard" });
  });
  test("8 nobody in the room: not said, waits for someone", () => {
    expect(decide(flood(), scene({ present: false }), null, settings())).toMatchObject({ action: "wait", reason: "nobody_there" });
  });
  test("8b someone arrives while active: said once", () => {
    expect(decide(flood(), scene({ present: true }), null, settings()).action).toBe("say");
  });
  test("9 robot asleep, adult walks in: wakes gently, then speaks", () => {
    expect(decide(flood(), scene({ asleep: true }), null, settings())).toMatchObject({ action: "say", wake: "gentle" });
  });
  test("10 robot asleep, room empty: stays asleep, waits", () => {
    const d = decide(flood(), scene({ asleep: true, present: false }), null, settings());
    expect(d).toMatchObject({ action: "wait", wake: "none" });
  });
  test("10b wake dial never: asleep waits even with a person there", () => {
    expect(decide(flood(), scene({ asleep: true }), null, settings({ wake: "never" }))).toMatchObject({ action: "wait", reason: "asleep_no_wake" });
  });
  test("11 quiet hours: held", () => {
    expect(decide(flood(), scene({ quietHours: true }), null, settings())).toMatchObject({ action: "wait", reason: "quiet_hours" });
  });
  test("12 tornado at 3 am, robot asleep, nobody seen: wakes now, every robot", () => {
    expect(decide({ source: "weather.extreme", fingerprint: "t", stateKey: "extreme|4", expiresAt: NOW + 3600_000 }, scene({ asleep: true, quietHours: true, present: false, onCall: true }), null, settings({ enabled: false, dial: "off", speak: "off" })))
      .toMatchObject({ action: "say", wake: "now", everyRobot: true });
  });
  test("13 unacknowledged tornado, person appears 15 minutes later: said again, at most twice", () => {
    const item = { source: "weather.extreme", fingerprint: "t", stateKey: "extreme|4", expiresAt: NOW + 3600_000 };
    const entry = told({ fingerprint: "t", stateKey: "extreme|4", heard: false, lastSaidAt: NOW - 15 * 60_000 });
    expect(decide(item, scene(), entry, settings())).toMatchObject({ action: "say", telling: "follow_up" });
    expect(decide(item, scene(), { ...entry, followUps: 2 }, settings())).toMatchObject({ action: "drop", reason: "follow_up_cap" });
    expect(decide(item, scene(), { ...entry, lastSaidAt: NOW - 5 * 60_000 }, settings())).toMatchObject({ action: "drop", reason: "follow_up_gap" });
  });
  test("14 'ok, got it': never said again unless it worsens", () => {
    expect(decide(flood(), scene(), told({ acknowledged: true }), settings()).action).toBe("drop");
    expect(decide(flood({ stateKey: "extreme|19" }), scene(), told({ acknowledged: true }), settings()).telling).toBe("update");
  });
  test("15 already read on a phone: tier 2 not spoken, tier 1 still spoken", () => {
    expect(decide(flood({ seenOnScreen: true }), scene(), null, settings())).toMatchObject({ action: "drop", reason: "seen_on_screen" });
    expect(decide({ source: "weather.extreme", fingerprint: "t", stateKey: "x", expiresAt: NOW + 1000, seenOnScreen: true }, scene(), null, settings()).action).toBe("say");
  });
  test("16 on a call: tier 2 held, tier 1 spoken", () => {
    expect(decide(flood(), scene({ onCall: true }), null, settings())).toMatchObject({ action: "wait", reason: "call" });
    expect(decide({ source: "safety.alarm", fingerprint: "s", stateKey: "x", expiresAt: NOW + 1000 }, scene({ onCall: true }), null, settings()).action).toBe("say");
  });
  test("17 media playing: tier 3 waits, tier 2 lowers the sound and speaks", () => {
    expect(decide({ source: "robot.battery", fingerprint: "b", stateKey: "low", expiresAt: NOW + 1000 }, scene({ mediaPlaying: true }), null, settings())).toMatchObject({ action: "wait", reason: "media" });
    expect(decide(flood(), scene({ mediaPlaying: true }), null, settings())).toMatchObject({ action: "say", duck: true });
  });
  test("18 person mid-sentence: waits for a 20 second gap", () => {
    expect(decide(flood(), scene({ lastTurnAt: NOW - 5000 }), null, settings())).toMatchObject({ action: "wait", reason: "talking" });
    expect(decide(flood(), scene({ activity: "listening" }), null, settings()).action).toBe("wait");
    expect(decide(flood(), scene({ lastTurnAt: NOW - 25_000 }), null, settings()).action).toBe("say");
  });
  test("19 only a child in the room, severe alert: not said to the child", () => {
    expect(decide(flood(), scene({ bandInView: "child", adultInView: false, childInView: true }), null, settings())).toMatchObject({ action: "screen", reason: "child_only" });
  });
  test("20 adult and child together: said once, at the child band", () => {
    expect(decide(flood(), scene({ bandInView: "child", adultInView: true, childInView: true }), null, settings())).toMatchObject({ action: "say", band: "child" });
  });
  test("21 two robots, adult in one room: only the nearest speaks", () => {
    expect(decide(flood(), scene({ nearest: false }), null, settings())).toMatchObject({ action: "wait", reason: "other_robot" });
  });
  test("22 robot offline, reconnects later: nothing stale", () => {
    expect(decide(flood(), scene({ connected: false }), null, settings()).action).toBe("wait");
    expect(decide(flood({ expiresAt: NOW - 1 }), scene(), null, settings())).toMatchObject({ action: "drop", reason: "expired" });
  });
  test("23 battery low then very low: two tellings, then silence", () => {
    const low = { source: "robot.battery", fingerprint: "b", stateKey: "low", expiresAt: NOW + 3600_000 };
    expect(decide(low, scene(), null, settings()).action).toBe("say");
    const entry = told({ fingerprint: "b", stateKey: "low" });
    expect(decide({ ...low, stateKey: "very_low" }, scene(), entry, settings())).toMatchObject({ action: "say", telling: "update" });
    expect(decide({ ...low, stateKey: "very_low" }, scene(), told({ fingerprint: "b", stateKey: "very_low" }), settings()).action).toBe("drop");
  });
  test("24 three tier 3 items in ten minutes: first said, others wait or go to the bell", () => {
    const item = (n: number) => ({ source: "reply.arrived", fingerprint: `r${n}`, stateKey: "x", expiresAt: NOW + 3600_000 });
    expect(decide(item(1), scene(), null, settings()).action).toBe("say");
    expect(decide(item(2), scene({ lastLowTierAt: NOW - 60_000, hourlyCount: 1 }), null, settings())).toMatchObject({ action: "wait", reason: "spacing" });
    expect(decide(item(3), scene({ hourlyCount: 3 }), null, settings())).toMatchObject({ action: "screen", reason: "hourly_cap" });
  });
  test("25 dial off: only safety and things the person asked for", () => {
    const off = settings({ dial: "off" });
    expect(decide(flood(), scene(), null, off)).toMatchObject({ action: "screen", reason: "dial" });
    expect(decide({ source: "timer.set", fingerprint: "tm", stateKey: "x", expiresAt: NOW + 1000 }, scene(), null, off).action).toBe("say");
    expect(decide({ source: "weather.extreme", fingerprint: "e", stateKey: "x", expiresAt: NOW + 1000 }, scene(), null, off).action).toBe("say");
  });
  test("26 'stop telling me about the flood': ended until it worsens", () => {
    expect(decide(flood(), scene(), told({ dismissed: true }), settings())).toMatchObject({ action: "drop", reason: "dismissed" });
    expect(decide(flood({ stateKey: "extreme|19" }), scene(), told({ dismissed: true }), settings()).telling).toBe("update");
  });
  test("28 a refused announce leaves the item waiting (see followups.test.ts)", () => {
    expect(decide(flood(), scene(), null, settings()).action).toBe("say");
  });
  test("29 greeting when the robot just spoke to the person: waits (talking)", () => {
    const d = decide({ source: "greeting.arrival", fingerprint: "g", stateKey: "x", expiresAt: NOW + 60_000 }, scene({ lastTurnAt: NOW - 5000 }), null, settings({ dial: "chatty", speak: "everything" }));
    expect(d.action).toBe("wait");
  });
  test("30 morning note, adult present, calm: an offer, content only after a yes", () => {
    expect(decide({ source: "morning.note", fingerprint: "m", stateKey: "x", expiresAt: NOW + 3600_000 }, scene(), null, settings({ speak: "everything" }))).toMatchObject({ action: "offer" });
  });
  test("robot dial: safety_only keeps tier 2 on screens; everything allows tier 3", () => {
    expect(decide(flood(), scene(), null, settings({ speak: "safety_only" }))).toMatchObject({ action: "screen", reason: "robot_dial" });
    expect(decide({ source: "robot.battery", fingerprint: "b", stateKey: "x", expiresAt: NOW + 1000 }, scene(), null, settings({ speak: "everything" })).action).toBe("say");
  });
  test("a child's robot can still carry tier 1 on safety_only", () => {
    expect(decide({ source: "weather.extreme", fingerprint: "e", stateKey: "x", expiresAt: NOW + 1000 }, scene({ bandInView: "child", childInView: true, adultInView: false }), null, settings({ speak: "safety_only" }))).toMatchObject({ action: "say", band: "child" });
  });
});
