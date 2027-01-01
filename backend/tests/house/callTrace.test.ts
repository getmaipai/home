// SHB-20: the readable record of what a house tool call did holds fixed codes and counts only.
import { describe, expect, test } from "bun:test";
import { __resetHouseCallsForTests, houseCallLine, newHouseCallTrace, noteHouseCall, step } from "../../src/lib/house/callTrace.js";

describe("SHB-20: the house call trace", () => {
  test("a line says the surface, the action and each step, and nothing else", () => {
    const trace = newHouseCallTrace("person", "turn_off");
    step(trace, "registry_ok_devices=212"); step(trace, "match_failed_socket_error"); step(trace, "plan_refuse_missing"); step(trace, "result_failed");
    expect(houseCallLine(trace, new Date("2027-01-01T00:00:00Z"))).toBe("2027-01-01T00:00:00.000Z person turn_off registry_ok_devices=212 match_failed_socket_error plan_refuse_missing result_failed");
  });
  test("a device name, a sentence or an address can never be written", () => {
    const trace = newHouseCallTrace("bot", "Turn off the Upstairs Hallway light");
    step(trace, "Upstairs Hallway"); step(trace, "turn off the light in the office"); step(trace, "http://192.0.2.10:8123"); step(trace, "plan_run");
    expect(houseCallLine(trace, new Date("2027-01-01T00:00:00Z"))).toBe("2027-01-01T00:00:00.000Z bot other plan_run");
  });
  test("SHB-29: the longer detail codes are kept, and still no spaces, capitals or addresses", () => {
    const trace = newHouseCallTrace("bot", "turn_on");
    step(trace, "ha_match=no_targets=0_slots=area+name_unmatched=name"); step(trace, "bot_outside_content=yes_points_back=no_targets=1"); step(trace, "Hallway light"); step(trace, "http://192.0.2.10");
    expect(houseCallLine(trace, new Date("2027-01-01T00:00:00Z"))).toBe("2027-01-01T00:00:00.000Z bot turn_on ha_match=no_targets=0_slots=area+name_unmatched=name bot_outside_content=yes_points_back=no_targets=1");
  });
  test("it is written only while the turn trace setting is on, and keeps the newest 200 lines", () => {
    __resetHouseCallsForTests();
    const written: string[] = [];
    noteHouseCall(newHouseCallTrace("person", "find"), new Date(), () => false, (_name, text) => written.push(text));
    expect(written).toEqual([]);
    for (let i = 0; i < 205; i++) noteHouseCall(newHouseCallTrace("person", "find"), new Date(), () => true, (name, text) => { expect(name).toBe("house-calls.txt"); written.push(text); });
    expect(written.at(-1)!.trim().split("\n").length).toBe(200);
    __resetHouseCallsForTests();
  });
});
