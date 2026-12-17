// PERCEPT-37: a door opened at night or a stove left on, reported by a sensor. Off by default, consent needed, nothing kept but the fixed words.
import { expect, test } from "bun:test";
import { careNoticeText, careRecipients, careTick, initialCareState, observeSensor, type CareConfig, type CarePerson, type SensorEvent } from "@/lib/perception/careSensors";

const MIN = 60_000;
const people: CarePerson[] = [
  { id: "person-sage", adult: true, owner: true }, { id: "person-nova", adult: true, owner: false }, { id: "person-pippa", adult: false, owner: false },
];
const config: CareConfig = { enabled: true, turnedOnByAdultAdmin: true, consent: { given: true, withdrawn: false }, carers: [], localHour: (at) => Math.floor(at / (60 * MIN)) % 24, nightFrom: 22, nightTo: 6, stoveAfterMs: 30 * MIN, doorOpenAfterMs: 15 * MIN, throughQuietHours: false };
const night = 23 * 60 * MIN;
const day = 12 * 60 * MIN;
const door = (at: number): SensorEvent => ({ kind: "door_opened", sensorId: "sensor-front", at });

test("off unless turned on by an adult admin with a standing consent", () => {
  for (const c of [{ ...config, enabled: false }, { ...config, turnedOnByAdultAdmin: false }, { ...config, consent: { given: false, withdrawn: false } }, { ...config, consent: { given: true, withdrawn: true } }]) {
    expect(observeSensor(initialCareState(), door(night), c, people).notices).toEqual([]);
    const on = observeSensor(initialCareState(), { kind: "stove_on", sensorId: "s", at: day }, c, people).state;
    expect(careTick(on, c, people, day + 60 * MIN).notices).toEqual([]);
  }
});

test("a night door tells the owners in fixed words, a day door tells nobody", () => {
  expect(observeSensor(initialCareState(), door(night), config, people).notices).toEqual([{ to: "person-sage", text: "A door was opened at night.", throughQuietHours: false }]);
  expect(observeSensor(initialCareState(), door(5 * 60 * MIN), config, people).notices).toHaveLength(1);
  expect(observeSensor(initialCareState(), door(day), config, people).notices).toEqual([]);
});

test("named carers must be adults", () => {
  expect(careRecipients({ ...config, carers: ["person-nova", "person-pippa", "person-nobody"] }, people)).toEqual(["person-nova"]);
  expect(careRecipients({ ...config, carers: ["person-pippa"] }, people)).toEqual([]);
});

test("a stove on past the limit is told once; turning it off resets", () => {
  let state = observeSensor(initialCareState(), { kind: "stove_on", sensorId: "s", at: day }, config, people).state;
  expect(careTick(state, config, people, day + 29 * MIN).notices).toEqual([]);
  const told = careTick(state, config, people, day + 30 * MIN);
  expect(told.notices).toEqual([{ to: "person-sage", text: careNoticeText("stove_on"), throughQuietHours: false }]);
  expect(careTick(told.state, config, people, day + 90 * MIN).notices).toEqual([]);
  state = observeSensor(told.state, { kind: "stove_off", sensorId: "s", at: day + 91 * MIN }, config, people).state;
  expect(careTick(state, config, people, day + 200 * MIN).notices).toEqual([]);
});

test("a door is told again only after it has been closed for ten minutes, and old events are ignored", () => {
  let out = observeSensor(initialCareState(), door(night), config, people);
  out = observeSensor(out.state, { kind: "door_closed", sensorId: "sensor-front", at: night + MIN }, config, people);
  expect(observeSensor(out.state, door(night + 5 * MIN), config, people).notices).toEqual([]);
  observeSensor(out.state, { kind: "door_closed", sensorId: "sensor-front", at: night + 6 * MIN }, config, people);
  expect(observeSensor(out.state, door(night + 17 * MIN), config, people).notices).toHaveLength(1);
  expect(observeSensor(out.state, door(night - MIN), config, people).notices).toEqual([]);
});

test("a notice carries no sensor id and no safety claim", () => {
  const text = JSON.stringify(observeSensor(initialCareState(), door(night), config, people).notices);
  for (const word of ["sensor-front", "safe", "wander", "fire"]) expect(text).not.toContain(word);
  expect(careNoticeText("stove_on")).toBe("A stove has been on for a long time.");
});

test("a sensor repeating itself sends nothing again", () => {
  let out = observeSensor(initialCareState(), door(night), config, people);
  expect(observeSensor(out.state, door(night + MIN), config, people).notices).toEqual([]);
  let state = observeSensor(initialCareState(), { kind: "stove_on", sensorId: "s", at: day }, config, people).state;
  state = careTick(state, config, people, day + 30 * MIN).state;
  state = observeSensor(state, { kind: "stove_on", sensorId: "s", at: day + 40 * MIN }, config, people).state;
  expect(careTick(state, config, people, day + 90 * MIN).notices).toEqual([]);
});

test("a door left open is told once, and the quiet hours opt-in is carried", () => {
  const through = { ...config, throughQuietHours: true };
  const state = observeSensor(initialCareState(), door(day), through, people).state;
  const told = careTick(state, through, people, day + 15 * MIN);
  expect(told.notices).toEqual([{ to: "person-sage", text: "A door has been left open.", throughQuietHours: true }]);
  expect(careTick(told.state, through, people, day + 60 * MIN).notices).toEqual([]);
});
