// SHB-08 (docs/design/smart-home-bots-and-cameras-2026-12-31.md section 2, "Loose names"): "turn off the ceiling light" on a bot.
// Home Assistant's own matcher names the device without acting; Home keeps only what the bot may use, prefers the bot's room,
// and asks one clarifying question when nothing or too much matches.
import { describe, expect, test } from "bun:test";
import { pickLooseTargets, roomQuestion, matchRoom } from "../../src/lib/house/looseName.js";
import { parseSentenceWithHomeAssistant, type ParseSocket } from "../../src/lib/house/haParse.js";
import type { HouseEntity } from "../../src/lib/house/registry.js";

const light = (id: string, area: string, name: string): HouseEntity => ({ id, area, kind: "light", sensitive: null, name, state: "on", deviceClass: null, rgb: null, brightness: null, sceneMembers: null });
const officeCeiling = light("light.office_ceiling", "office", "Ceiling light");
const kitchenCeiling = light("light.kitchen_ceiling", "kitchen", "Ceiling light");
const officeLamp = light("light.office_lamp", "office", "Desk lamp");
const officeStrip = light("light.office_strip", "office", "Light strip");
const officeSpot = light("light.office_spot", "office", "Spot light");
const areas = [{ id: "office", name: "Office" }, { id: "kitchen", name: "Kitchen" }, { id: "living_room", name: "Living Room", aliases: ["den", "front room"] }];

describe("picking the device a loose name means", () => {
  test("one match the bot may use is the answer", () => {
    expect(pickLooseTargets({ matched: [officeCeiling.id], usable: [officeCeiling, officeLamp], botArea: "office", lookedFor: "ceiling light", areas })).toEqual({ kind: "match", entities: [officeCeiling] });
  });
  test("the bot's own room wins when the name matches in several rooms", () => {
    expect(pickLooseTargets({ matched: [kitchenCeiling.id, officeCeiling.id], usable: [officeCeiling, kitchenCeiling], botArea: "office", lookedFor: "ceiling light", areas })).toEqual({ kind: "match", entities: [officeCeiling] });
  });
  test("a match the bot was not given does not count", () => {
    expect(pickLooseTargets({ matched: [kitchenCeiling.id], usable: [officeLamp], botArea: "office", lookedFor: "ceiling light", areas })).toEqual({ kind: "none", say: "I did not find a ceiling light in the Office. Which light do you mean?" });
  });
  test("no match says what was looked for, with the room when it is known", () => {
    expect(pickLooseTargets({ matched: [], usable: [officeLamp], botArea: "office", lookedFor: "ceiling light", areas })).toEqual({ kind: "none", say: "I did not find a ceiling light in the Office. Which light do you mean?" });
    expect(pickLooseTargets({ matched: null, usable: [officeLamp], botArea: null, lookedFor: "ceiling light", areas })).toEqual({ kind: "none", say: "I did not find a ceiling light. Which light do you mean?" });
  });
  test("several in the same room offers at most three by name", () => {
    const pick = pickLooseTargets({ matched: [officeCeiling.id, officeLamp.id, officeStrip.id, officeSpot.id], usable: [officeCeiling, officeLamp, officeStrip, officeSpot], botArea: "office", lookedFor: "light", areas });
    expect(pick).toEqual({ kind: "choose", say: "Which one: Ceiling light, Desk lamp or Light strip?", options: [officeCeiling, officeLamp, officeStrip] });
  });
  test("two rooms and no known room asks which room", () => {
    expect(pickLooseTargets({ matched: [officeCeiling.id, kitchenCeiling.id], usable: [officeCeiling, kitchenCeiling], botArea: null, lookedFor: "ceiling light", areas })).toEqual({ kind: "ask_room", say: roomQuestion() });
    expect(roomQuestion()).toBe("Which room am I in?");
  });
});

describe("the room a person names", () => {
  test("matches a room by name or alias, ignoring case and small words", () => {
    expect(matchRoom("the office", areas)).toEqual({ id: "office", name: "Office" });
    expect(matchRoom("You are in the Living Room", areas)?.id).toBe("living_room");
    expect(matchRoom("in the den", areas)?.id).toBe("living_room");
    expect(matchRoom("the garage", areas)).toBeNull();
  });
});

describe("asking Home Assistant to match a sentence without acting", () => {
  function fakeSocket(reply: (frame: Record<string, unknown>) => unknown): { socket: ParseSocket; sent: Array<Record<string, unknown>>; closed: () => boolean } {
    const listeners: Record<string, Array<(event: { data?: unknown }) => void>> = {};
    const sent: Array<Record<string, unknown>> = [];
    let closed = false;
    const emit = (frame: unknown) => queueMicrotask(() => listeners.message?.forEach((listener) => listener({ data: JSON.stringify(frame) })));
    const socket: ParseSocket = {
      addEventListener: (type: string, listener: (event: { data?: unknown }) => void) => { (listeners[type] ??= []).push(listener); if (type === "message" && listeners.message!.length === 1) emit({ type: "auth_required" }); },
      send: (data: string) => { const frame = JSON.parse(data) as Record<string, unknown>; sent.push(frame); const answer = reply(frame); if (answer !== undefined) emit(answer); },
      close: () => { closed = true; },
    };
    return { socket, sent, closed: () => closed };
  }
  const config = { baseUrl: "http://192.0.2.10:8123", accessToken: "test-token" };

  test("SHB-29: the trace detail says why nothing matched, as slot keys and counts, never a name", async () => {
    const fake = fakeSocket((frame) => frame.type === "auth" ? { type: "auth_ok" } : { id: frame.id, type: "result", success: true, result: { results: [{ intent: { name: "HassTurnOn" }, match: false, slots: { name: "Hallway Secret", area: "Upstairs" }, unmatched_slots: { name: "Hallway Secret" }, targets: {} }] } });
    const result = await parseSentenceWithHomeAssistant("turn on the hallway secret", { config, socket: () => fake.socket, timeoutMs: 500 });
    expect(result).toEqual({ ok: true, intent: "HassTurnOn", matched: [], detail: "ha_match=no_targets=0_slots=area+name_unmatched=name_exposed=unknown" });
    expect(JSON.stringify(result)).not.toContain("Secret");
  });
  test("SHB-31: when nothing matched, the detail counts the devices exposed to Home Assistant's voice assistant", async () => {
    const fake = fakeSocket((frame) => frame.type === "auth" ? { type: "auth_ok" }
      : frame.id === 1 ? { id: 1, type: "result", success: true, result: { results: [{ intent: { name: "HassTurnOn" }, match: true, slots: { name: "Hallway Secret" }, targets: {}, unmatched_slots: {} }] } }
      : { id: 2, type: "result", success: true, result: { exposed_entities: { "light.office_ceiling": { conversation: true }, "light.hallway_secret": { conversation: false }, "switch.fan": { "cloud.alexa": true } } } });
    const result = await parseSentenceWithHomeAssistant("turn on the hallway secret", { config, socket: () => fake.socket, timeoutMs: 500 });
    expect(result).toEqual({ ok: true, intent: "HassTurnOn", matched: [], detail: "ha_match=yes_targets=0_slots=name_unmatched=none_exposed=1" });
    expect(fake.sent[2]).toEqual({ id: 2, type: "homeassistant/expose_entity/list" });
    expect(JSON.stringify(result)).not.toContain("secret");
  });
  test("returns the matched entity ids and closes the socket", async () => {
    const fake = fakeSocket((frame) => frame.type === "auth" ? { type: "auth_ok" } : { id: frame.id, type: "result", success: true, result: { results: [{ intent: { name: "HassTurnOff" }, match: true, targets: { "light.office_ceiling": { matched: true }, "light.kitchen_ceiling": { matched: false } } }] } });
    const result = await parseSentenceWithHomeAssistant("turn off the ceiling light", { config, socket: () => fake.socket, timeoutMs: 500 });
    expect(result).toMatchObject({ ok: true, intent: "HassTurnOff", matched: ["light.office_ceiling"] });
    expect(fake.sent[0]).toEqual({ type: "auth", access_token: "test-token" });
    expect(fake.sent[1]).toMatchObject({ type: "conversation/agent/homeassistant/debug", sentences: ["turn off the ceiling light"] });
    expect(fake.closed()).toBe(true);
  });
  test("no match is an empty list, not an error", async () => {
    const fake = fakeSocket((frame) => frame.type === "auth" ? { type: "auth_ok" } : { id: frame.id, type: "result", success: true, result: { results: [null] } });
    expect(await parseSentenceWithHomeAssistant("blorp the fnord", { config, socket: () => fake.socket, timeoutMs: 500 })).toMatchObject({ ok: true, intent: null, matched: [] });
  });
  test("a refused token, an unknown command or silence is unavailable", async () => {
    const refused = fakeSocket((frame) => frame.type === "auth" ? { type: "auth_invalid" } : undefined);
    expect(await parseSentenceWithHomeAssistant("x", { config, socket: () => refused.socket, timeoutMs: 500 })).toEqual({ ok: false, why: "auth_invalid" });
    const unknown = fakeSocket((frame) => frame.type === "auth" ? { type: "auth_ok" } : { id: frame.id, type: "result", success: false, error: { code: "unknown_command" } });
    expect(await parseSentenceWithHomeAssistant("x", { config, socket: () => unknown.socket, timeoutMs: 500 })).toEqual({ ok: false, why: "command_refused" });
    const silent = fakeSocket((frame) => frame.type === "auth" ? { type: "auth_ok" } : undefined);
    expect(await parseSentenceWithHomeAssistant("x", { config, socket: () => silent.socket, timeoutMs: 50 })).toEqual({ ok: false, why: "timeout" });
    expect(silent.closed()).toBe(true);
  });
  test("with no Home Assistant set up it is unavailable and opens nothing", async () => {
    let opened = 0;
    expect(await parseSentenceWithHomeAssistant("x", { config: null, socket: () => { opened += 1; throw new Error("no"); }, timeoutMs: 50 })).toEqual({ ok: false, why: "no_connection" });
    expect(opened).toBe(0);
  });
});
