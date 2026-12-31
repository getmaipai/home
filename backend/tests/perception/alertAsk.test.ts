// SHB-06: an adult's own asked-for alert, from the request to the notification, on the real delivery path.
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import * as notifications from "@/lib/notifications";
import { db } from "@/db";
import { people } from "@/db/schema";
import { CameraAlertRule } from "@maipai/spec/gen/ts/camera-alert-rule.js";
import { alertLine, alertPlace, askAlert, askedAlertRule, type AskAlertDeps } from "@/lib/perception/alertAsk";
import { deleteCameraAlertRule, listCameraAlertRules, saveCameraAlertRule } from "@/lib/perception/cameraAlertStore";
import { __resetCameraAlertRepeatsForTests, deliverRecognitionToCameraAlerts } from "@/lib/perception/frigateMqtt";
import { resetDb } from "../reset-db";

const iso = new Date().toISOString();
const areas = [{ id: "driveway", name: "Driveway" }, { id: "back_yard", name: "Back Yard" }];
const frigate = ["driveway_street", "driveway_gate", "patio"];
const person = (id: string, role = "adult") => ({ id, displayName: id, nickname: null, bio: null, accent: null, birthdate: null, role, avatarSeed: "x", source: "manual", localOnly: false, createdAt: iso, updatedAt: iso, deletedAt: null, hlc: "x", enabled: true, guestExpiresAt: null, controls: null }) as any;
const deps = (over: Partial<AskAlertDeps> = {}): AskAlertDeps => ({ areas: () => areas, frigate: async () => frigate, robotsOf: () => [], rules: () => listCameraAlertRules(), save: (rule) => saveCameraAlertRule(rule), remove: (id) => { deleteCameraAlertRule(id); }, ...over });
const ask = (alert: string, place: string | undefined, over: Record<string, unknown> = {}, d = deps()) => askAlert({ ownerId: "person-sage", adult: true, onBot: false, alert, ...(place ? { place } : {}), deps: d, ...over });
let sent: ReturnType<typeof spyOn>;
beforeEach(() => { __resetCameraAlertRepeatsForTests(); db.insert(people).values(person("person-sage")).run(); db.insert(people).values(person("person-oliver", "owner")).run(); sent = spyOn(notifications, "trigger").mockResolvedValue(); });
afterEach(() => { sent.mockRestore(); resetDb(); });

describe("the rule an asked-for alert becomes", () => {
  test("is valid, belongs to its maker, and uses fixed words", () => {
    const rule = askedAlertRule({ ownerId: "person-sage", what: "car", place: alertPlace("the driveway", areas, frigate)!, speakOn: [] });
    expect(CameraAlertRule.safeParse(rule).success).toBe(true);
    expect(rule).toMatchObject({ id: "alert-rule-mine-sage-car-driveway", owner: "person-sage", recipients: ["person-sage"], channels: ["in_app"], areas: ["driveway"], trigger: "entered", wording: "car_entered" });
    expect(alertLine("car_entered", "Driveway")).toBe("A car just pulled into the driveway.");
    expect(alertLine("person_present", "Back Yard")).toBe("Someone is in the back yard.");
  });
  test("a home with no such area watches the Frigate cameras whose names say the place", () => {
    expect(alertPlace("the driveway", [], frigate)).toEqual({ name: "driveway", areas: [], cameras: ["source-frigate-driveway-street", "source-frigate-driveway-gate"] });
    expect(alertPlace("the moon", areas, frigate)).toBeNull();
  });
});

describe("asking", () => {
  test("an adult asks in chat and is told once per car across the place's cameras, in fixed words, only them", async () => {
    const out = await ask("car", "the driveway");
    expect(out).toEqual({ ok: true, text: "Okay. I will tell you once each time a car pulls into the driveway. It will not repeat while the same one is still there." });
    const car = (camera: string) => ({ source_id: `source-frigate-${camera}`, at: iso, objects: [], people: [], vehicles: [{ kind: "car" }], packages: [], carriers: [], narration: "A red sedan with a dent, driven by a tall man.", confidence: 0.9, tiers: [], withheld: [] }) as any;
    await deliverRecognitionToCameraAlerts(car("driveway-street"), "event-1", undefined, { moving: true, area: "driveway", now: Date.now() });
    await deliverRecognitionToCameraAlerts(car("driveway-gate"), "event-2", undefined, { moving: true, area: "driveway", now: Date.now() + 4_000 });
    expect(sent).toHaveBeenCalledTimes(1);
    expect(sent.mock.calls[0]?.[1]).toEqual({ text: "A car just pulled into the driveway." });
    expect(sent.mock.calls[0]?.[2]).toMatchObject({ recipientId: "person-sage", channels: ["in_app"] });
  });
  test("a Frigate-only place is one place too", async () => {
    await ask("car", "driveway", {}, deps({ areas: () => [] }));
    const car = (camera: string) => ({ source_id: `source-frigate-${camera}`, at: iso, objects: [], people: [], vehicles: [{ kind: "car" }], packages: [], carriers: [], narration: "x", confidence: 0.9, tiers: [], withheld: [] }) as any;
    await deliverRecognitionToCameraAlerts(car("driveway-street"), "event-1", undefined, { moving: true, area: null, now: Date.now() });
    await deliverRecognitionToCameraAlerts(car("driveway-gate"), "event-2", undefined, { moving: true, area: null, now: Date.now() + 4_000 });
    await deliverRecognitionToCameraAlerts(car("patio"), "event-3", undefined, { moving: true, area: null, now: Date.now() + 5_000 });
    expect(sent).toHaveBeenCalledTimes(1);
  });
  test("asking again replaces it, listing shows only mine, and off stops it", async () => {
    await ask("car", "the driveway"); await ask("car", "driveway");
    await askAlert({ ownerId: "person-oliver", adult: true, onBot: false, alert: "person", place: "back yard", deps: deps() });
    expect(listCameraAlertRules()).toHaveLength(2);
    expect((await ask("list", undefined)).text).toBe("You are told when a car pulls into the driveway.");
    expect((await ask("off", "driveway")).text).toBe("Okay. I stopped that alert.");
    expect(listCameraAlertRules().map((rule) => rule.id)).toEqual(["alert-rule-mine-oliver-person-back-yard"]);
    expect((await ask("list", undefined)).text).toBe("You have no camera alerts set up.");
  });
  test("a robot says it only when asked, and only the maker's own robots", async () => {
    const out = await ask("person", "back yard", { speak: true }, deps({ robotsOf: (id) => (id === "person-sage" ? ["device-rivet"] : ["device-other"]) }));
    expect(out.text).toContain("and your robot will say it once");
    expect(listCameraAlertRules()[0]).toMatchObject({ channels: ["in_app", "robot"], speak_on: ["device-rivet"], wording: "person_present", trigger: "present" });
  });
  test("refused on a bot, for a child or teen, with no place, and with no Frigate", async () => {
    expect((await ask("car", "driveway", { onBot: true })).text).toBe("I cannot set up an alert from here. Ask in the MaiPai app.");
    expect((await ask("car", "driveway", { adult: false })).ok).toBe(false);
    expect((await ask("car", undefined)).text).toContain("Say where to watch");
    expect((await ask("car", "driveway", {}, deps({ frigate: async () => [] }))).text).toContain("Camera alerts need Frigate");
    expect(listCameraAlertRules()).toEqual([]);
  });
  test("an alert a person made never leaves the home, whatever its channels say", async () => {
    const rule = { ...askedAlertRule({ ownerId: "person-sage", what: "car", place: alertPlace("driveway", areas, frigate)!, speakOn: [] }), channels: ["in_app", "telegram", "bark"], recipients: ["person-sage", "person-oliver"] } as any;
    saveCameraAlertRule(rule);
    await deliverRecognitionToCameraAlerts({ source_id: "source-frigate-driveway-gate", at: iso, objects: [], people: [], vehicles: [{ kind: "car" }], packages: [], carriers: [], narration: "x", confidence: 0.9, tiers: [], withheld: [] } as any, "event-9", undefined, { moving: true, area: "driveway", now: Date.now() });
    expect(sent).toHaveBeenCalledTimes(1);
    expect(sent.mock.calls[0]?.[2]).toMatchObject({ recipientId: "person-sage", channels: ["in_app"] });
  });
});
