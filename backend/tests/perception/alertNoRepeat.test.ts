// SHB-05 (docs/design/smart-home-bots-and-cameras-2026-12-31.md section 4): a camera alert is told once.
// One alert per tracked object, one per area, again only after the area has been quiet, and nothing resent after a restart.
import { describe, expect, test } from "bun:test";
import { createRepeatGuard, type Sighting } from "../../src/lib/perception/alertRepeat.js";

const MIN = 60_000;
const car = (over: Partial<Sighting> = {}): Sighting => ({ ruleId: "alert-rule-driveway-car", scope: "area:driveway", objectId: "car-1", moving: true, trigger: "entered", rearmSeconds: 600, now: 0, ...over });

describe("a camera alert is told once", () => {
  test("one car past four driveway cameras is one alert", () => {
    const guard = createRepeatGuard();
    const told = ["a", "b", "c", "d"].map((id, index) => guard.shouldAlert(car({ objectId: `car-${id}`, now: index * 5_000 })));
    expect(told).toEqual([true, false, false, false]);
  });

  test("the same tracked object never alerts twice, however long it stays", () => {
    const guard = createRepeatGuard();
    expect(guard.shouldAlert(car())).toBe(true);
    for (let minute = 1; minute <= 180; minute += 7) expect(guard.shouldAlert(car({ moving: false, now: minute * MIN }))).toBe(false);
    expect(guard.shouldAlert(car({ moving: true, now: 181 * MIN }))).toBe(false);
  });

  test("a parked car does not keep the area busy: the next arrival an hour later alerts", () => {
    const guard = createRepeatGuard();
    expect(guard.shouldAlert(car())).toBe(true);
    for (let minute = 1; minute < 60; minute += 1) guard.shouldAlert(car({ moving: false, now: minute * MIN }));
    expect(guard.shouldAlert(car({ objectId: "car-2", now: 60 * MIN }))).toBe(true);
  });

  test("left and returned: quiet for the re-arm time alerts again, sooner does not", () => {
    const guard = createRepeatGuard();
    expect(guard.shouldAlert(car())).toBe(true);
    expect(guard.shouldAlert(car({ objectId: "car-2", now: 5 * MIN }))).toBe(false);
    // car-2 moving at minute 5 counts as activity, so the quiet time starts there.
    expect(guard.shouldAlert(car({ objectId: "car-3", now: 14 * MIN }))).toBe(false);
    expect(guard.shouldAlert(car({ objectId: "car-4", now: 24 * MIN }))).toBe(true);
  });

  test("an object that is not moving yet does not alert for entered, and alerts once it moves", () => {
    const guard = createRepeatGuard();
    expect(guard.shouldAlert(car({ moving: false }))).toBe(false);
    expect(guard.shouldAlert(car({ moving: true, now: 2_000 }))).toBe(true);
  });

  test("present alerts on a still object, once", () => {
    const guard = createRepeatGuard();
    const person = (over: Partial<Sighting> = {}) => car({ ruleId: "alert-rule-driveway-person", objectId: "person-1", trigger: "present", moving: false, ...over });
    expect(guard.shouldAlert(person())).toBe(true);
    expect(guard.shouldAlert(person({ now: MIN }))).toBe(false);
    expect(guard.shouldAlert(person({ objectId: "person-2", now: 2 * MIN }))).toBe(false);
    expect(guard.shouldAlert(person({ objectId: "person-3", now: 13 * MIN }))).toBe(true);
  });

  test("rules and areas do not hold each other", () => {
    const guard = createRepeatGuard();
    expect(guard.shouldAlert(car())).toBe(true);
    expect(guard.shouldAlert(car({ scope: "area:back_yard", objectId: "car-9", now: 1_000 }))).toBe(true);
    expect(guard.shouldAlert(car({ ruleId: "alert-rule-other", objectId: "car-1", now: 2_000 }))).toBe(true);
  });

  test("after a restart, what was already there is not announced", () => {
    const guard = createRepeatGuard();
    guard.seed([{ ruleId: "alert-rule-driveway-car", scope: "area:driveway", objectId: "car-1" }], 0);
    expect(guard.shouldAlert(car({ now: 1_000 }))).toBe(false);
    expect(guard.shouldAlert(car({ objectId: "car-1b", now: 2_000 }))).toBe(false);
    expect(guard.shouldAlert(car({ objectId: "car-2", now: 11 * MIN }))).toBe(true);
  });

  test("the repeat key names the rule and the object, and old objects are forgotten", () => {
    const guard = createRepeatGuard();
    expect(guard.repeatKey(car())).toBe("alert-rule-driveway-car:car-1");
    guard.shouldAlert(car());
    expect(guard.size()).toBe(1);
    guard.prune(25 * 60 * MIN);
    expect(guard.size()).toBe(0);
  });
});
