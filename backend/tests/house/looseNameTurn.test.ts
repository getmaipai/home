// SHB-08 part 2: loose names on a bot, through the real tool runner. "Turn off the ceiling light": when Home cannot place the
// name itself, Home Assistant's match-only call names the device, the bot's room breaks a tie, and one question is asked otherwise.
import { describe, expect, test } from "bun:test";
import { houseToolSpec, runHouseTool, type HouseToolDeps } from "../../src/lib/house/tool.js";
import type { HouseDevice } from "../../src/lib/house/deviceAccess.js";
import type { HouseEntity } from "../../src/lib/house/registry.js";
import type { HouseActor } from "../../src/lib/house/access.js";

const light = (id: string, area: string, name: string): HouseEntity => ({ id, area, kind: "light", sensitive: null, name, state: "on", deviceClass: null, rgb: null, brightness: null, sceneMembers: null });
const officeMain = light("light.office_main", "office", "Main");
const kitchenMain = light("light.kitchen_main", "kitchen", "Main");
const officeDesk = light("light.office_desk", "office", "Desk");
const areas = [{ id: "office", name: "Office" }, { id: "kitchen", name: "Kitchen" }];
const nobody: HouseActor = { role: "unknown", band: "child", id: null };
const bot: HouseDevice = { kind: "robot", assignedBand: "adult", ownerId: "person-oliver", see: "", control: "area:office,area:kitchen" };

function setup(matched: string[] | null, room: string | null = null, entities: HouseEntity[] = [officeMain, kitchenMain, officeDesk]) {
  const performed: string[] = []; const sentences: string[] = []; const rooms: string[] = [];
  let current = room;
  const deps: HouseToolDeps = {
    loadRegistry: async () => ({ ok: true, areas, entities }), permissionsOf: () => [], brakeMode: () => "do",
    perform: async (entity) => { performed.push(entity.id); return { ok: true, before: { state: "on", brightness: null, rgb: null, percentage: null, temperature: null }, after: { state: "off", brightness: null, rgb: null, percentage: null, temperature: null }, undo: { name: "turn_on" } }; },
    audit: () => undefined, undo: () => ({ id: "undo-1", expiresAt: new Date().toISOString() }),
    parseSentence: async (sentence) => { sentences.push(sentence); return matched === null ? { ok: false } : { ok: true, intent: "HassTurnOff", matched }; },
    botRoom: { get: () => current, set: (name) => { current = name; rooms.push(name); } },
  };
  const say = (args: Record<string, unknown>) => runHouseTool({ actor: nobody, band: "child", args, callId: "call-loose", deps, device: bot });
  return { say, performed, sentences, rooms };
}
const text = (out: unknown): string => JSON.stringify(out);

describe("a loose name on a bot", () => {
  test("a name Home places itself never asks Home Assistant", async () => {
    const x = setup([]);
    await x.say({ action: "turn_off", targets: [{ name: "Desk" }] });
    expect(x.performed).toEqual([officeDesk.id]);
    expect(x.sentences).toEqual([]);
  });
  test("a name Home cannot place is matched by Home Assistant, and the device is switched", async () => {
    const x = setup([officeDesk.id], "Office");
    await x.say({ action: "turn_off", targets: [{ name: "reading lamp thing" }] });
    expect(x.sentences).toEqual(["turn off the reading lamp thing in the Office"]);
    expect(x.performed).toEqual([officeDesk.id]);
  });
  test("the same name in two rooms goes to the bot's own room", async () => {
    const x = setup([officeMain.id, kitchenMain.id], "Office");
    await x.say({ action: "turn_off", targets: [{ name: "Main" }] });
    expect(x.performed).toEqual([officeMain.id]);
  });
  test("the same name in two rooms with no known room asks which room, and acts on nothing", async () => {
    const x = setup([officeMain.id, kitchenMain.id]);
    const out = await x.say({ action: "turn_off", targets: [{ name: "Main" }] });
    expect(text(out)).toContain("Which room am I in?");
    expect(x.performed).toEqual([]);
    expect(x.sentences).toEqual(["turn off the Main"]);
  });
  test("the answer to that question is stored once, by the room's own name", async () => {
    const x = setup([officeMain.id, kitchenMain.id]);
    const out = await x.say({ action: "set_room", targets: [{ area: "the office" }] });
    expect(x.rooms).toEqual(["Office"]);
    expect(text(out)).toContain("Office");
    await x.say({ action: "turn_off", targets: [{ name: "Main" }] });
    expect(x.performed).toEqual([officeMain.id]);
  });
  test("a room nobody has is not stored", async () => {
    const x = setup([]);
    const out = await x.say({ action: "set_room", targets: [{ area: "the moon" }] });
    expect(x.rooms).toEqual([]);
    expect(text(out)).toContain("I do not know a room by that name");
  });
  test("no match asks one clarifying question; a match the bot was not given counts as no match", async () => {
    const none = setup([], "Office");
    expect(text(await none.say({ action: "turn_off", targets: [{ name: "disco ball" }] }))).toContain("I did not find a disco ball in the Office. Which ball do you mean?");
    const outside = setup(["light.garage_main"], "Office");
    expect(text(await outside.say({ action: "turn_off", targets: [{ name: "disco ball" }] }))).toContain("I did not find a disco ball in the Office.");
    expect([...none.performed, ...outside.performed]).toEqual([]);
  });
  test("Home Assistant not answering leaves the plain not-found answer", async () => {
    const x = setup(null, "Office");
    const out = await x.say({ action: "turn_off", targets: [{ name: "disco ball" }] });
    expect(text(out)).toContain("could not find");
    expect(x.performed).toEqual([]);
  });
  test("off a bot nothing changes: no match call and no room action", async () => {
    const x = setup([officeDesk.id]);
    const deps = { loadRegistry: async () => ({ ok: true as const, areas, entities: [officeDesk] }), permissionsOf: () => [], brakeMode: () => "do" as const, parseSentence: async (s: string) => { x.sentences.push(s); return { ok: false as const }; } } as HouseToolDeps;
    const owner = { id: "person-oliver", role: "owner", band: "adult" } as HouseActor;
    await runHouseTool({ actor: owner, band: "adult", args: { action: "turn_off", targets: [{ name: "disco ball" }] }, callId: "c1", deps });
    const out = await runHouseTool({ actor: owner, band: "adult", args: { action: "set_room", targets: [{ area: "office" }] }, callId: "c2", deps });
    expect(x.sentences).toEqual([]);
    expect(out.status).not.toBe("succeeded");
  });
});

describe("what the model is told on a bot", () => {
  test("a bot gets the room action and no schedules or server actions; a person does not get the room action", () => {
    const onBot = houseToolSpec({ visible: [officeDesk], areas, actor: { id: "person-oliver", role: "owner", band: "adult" }, bot: true });
    const actions = (onBot.args as { properties: { action: { enum: string[] } } }).properties.action.enum;
    expect(actions).toContain("set_room");
    expect(actions.some((action) => action.startsWith("restart_") || action === "reboot_host" || action === "schedule")).toBe(false);
    expect(onBot.description).toContain("set_room");
    const person = houseToolSpec({ visible: [officeDesk], areas, actor: { id: "person-oliver", role: "owner", band: "adult" } });
    expect((person.args as { properties: { action: { enum: string[] } } }).properties.action.enum).not.toContain("set_room");
  });
});

describe("the bot's room is kept on its own device row", () => {
  test("stored once and read back", async () => {
    const { db } = await import("@/db");
    const { devices, people } = await import("@/db/schema");
    const { botRoomFor } = await import("../../src/lib/house/deviceTurn.js");
    const { resetDb } = await import("../reset-db");
    const stamp = new Date().toISOString();
    db.insert(people).values({ id: "person-oliver", displayName: "Oliver", role: "owner", avatarSeed: "x", source: "test", createdAt: stamp, updatedAt: stamp, hlc: "1:0:test" } as never).onConflictDoNothing().run();
    db.insert(devices).values({ id: "device-rivet", kind: "robot", name: "Rivet", area: null, capabilities: "[]", personId: "person-oliver", offlineScope: "[]", watermarks: "{}", lastSeenAt: stamp, offlineNotifiedAt: null, createdAt: stamp, updatedAt: stamp, hlc: "1:0:test" } as never).onConflictDoNothing().run();
    const room = botRoomFor("device-rivet");
    expect(room.get()).toBeNull();
    room.set("Office");
    expect(botRoomFor("device-rivet").get()).toBe("Office");
    expect(botRoomFor(undefined).get()).toBeNull();
    resetDb();
  });
});

// SHB-12: found on the live hub. The robot said it turned a light off and the person could not tell which one.
describe("SHB-12: a bot says which device it changed", () => {
  test("one device is named with its room; several keep the count", async () => {
    const x = setup([]);
    expect(text(await x.say({ action: "turn_off", targets: [{ name: "Desk" }] }))).toContain("Turned off the Desk in Office.");
    expect(text(await x.say({ action: "turn_off", targets: [{ area: "Office" }] }))).toContain("Turned off 2 lights in Office.");
  });
});

// SHB-13: found on the live hub. "Ceiling light" is in many rooms; the robot changed one in a room nobody named.
describe("SHB-13: a bot changes things only in the room that was said, or its own room", () => {
  const officeCeiling = light("light.office_ceiling", "office", "Ceiling Light");
  const kitchenCeiling = light("light.kitchen_ceiling", "kitchen", "Ceiling Light");
  const kitchenPantry = light("light.kitchen_pantry", "kitchen", "Pantry");
  const all = [officeCeiling, kitchenCeiling, kitchenPantry];
  function heardSetup(room: string | null) {
    const performed: string[] = []; let current = room;
    const deps: HouseToolDeps = {
      loadRegistry: async () => ({ ok: true, areas, entities: all }), permissionsOf: () => [], brakeMode: () => "do",
      perform: async (entity) => { performed.push(entity.id); return { ok: true, before: { state: "on", brightness: null, rgb: null, percentage: null, temperature: null }, after: { state: "off", brightness: null, rgb: null, percentage: null, temperature: null }, undo: { name: "turn_on" } }; },
      audit: () => undefined, undo: () => ({ id: "undo-1", expiresAt: new Date().toISOString() }),
      parseSentence: async () => ({ ok: false }), botRoom: { get: () => current, set: (name) => { current = name; } },
    };
    const say = (heard: string, args: Record<string, unknown>) => runHouseTool({ actor: nobody, band: "child", args, callId: "call-room", deps, device: bot, heard });
    return { say, performed };
  }
  test("a room the model made up is dropped: the light in the robot's own room changes, and only that one", async () => {
    const x = heardSetup("Office");
    const out = await x.say("turn off the ceiling light", { action: "turn_off", targets: [{ name: "Ceiling Light", area: "Kitchen" }] });
    expect(x.performed).toEqual(["light.office_ceiling"]);
    expect(text(out)).toContain("Turned off the Ceiling Light in Office.");
  });
  test("no room in the call and the name in two rooms: the robot's own room, never both", async () => {
    const x = heardSetup("Office");
    await x.say("turn off the ceiling light", { action: "turn_off", targets: [{ name: "Ceiling Light" }] });
    expect(x.performed).toEqual(["light.office_ceiling"]);
  });
  test("a room the person said is honored from anywhere", async () => {
    const x = heardSetup("Office");
    await x.say("Turn off the kitchen ceiling light, please.", { action: "turn_off", targets: [{ name: "Ceiling Light", area: "Kitchen" }] });
    expect(x.performed).toEqual(["light.kitchen_ceiling"]);
  });
  test("\"the lights\" with a made-up room means the robot's own room, not a whole other room", async () => {
    const x = heardSetup("Office");
    await x.say("turn off the lights", { action: "turn_off", targets: [{ kind: "light", area: "Kitchen" }] });
    expect(x.performed).toEqual(["light.office_ceiling"]);
  });
  test("a name that is the only one in the house needs no room", async () => {
    const x = heardSetup("Office");
    await x.say("turn off the pantry", { action: "turn_off", targets: [{ name: "Pantry", area: "Office" }] });
    expect(x.performed).toEqual(["light.kitchen_pantry"]);
  });
  test("with no room known the robot asks which room it is in and changes nothing", async () => {
    const x = heardSetup(null);
    const out = await x.say("turn off the ceiling light", { action: "turn_off", targets: [{ name: "Ceiling Light", area: "Kitchen" }] });
    expect(text(out)).toContain("Which room am I in?");
    expect(x.performed).toEqual([]);
  });
});

// SHB-14: found on the live hub. "Turn on the dining room lights" did nothing: the room arrived inside the name, with no area.
describe("SHB-14: a room said inside the name counts, and the robot knows its room", () => {
  const diningA = light("light.dining_a", "dining", "Chandelier");
  const diningB = light("light.dining_b", "dining", "Buffet Lamp");
  const officeC = light("light.office_ceiling", "office", "Ceiling Light");
  const rooms = [{ id: "office", name: "Office" }, { id: "dining", name: "Dining Room" }];
  const wide: HouseDevice = { kind: "robot", assignedBand: "adult", ownerId: "person-oliver", see: "", control: "area:office,area:dining" };
  function roomSetup(room: string | null) {
    const performed: string[] = []; let current = room;
    const deps: HouseToolDeps = {
      loadRegistry: async () => ({ ok: true, areas: rooms, entities: [diningA, diningB, officeC] }), permissionsOf: () => [], brakeMode: () => "do",
      perform: async (entity) => { performed.push(entity.id); return { ok: true, before: { state: "off", brightness: null, rgb: null, percentage: null, temperature: null }, after: { state: "on", brightness: null, rgb: null, percentage: null, temperature: null }, undo: { name: "turn_off" } }; },
      audit: () => undefined, undo: () => ({ id: "undo-1", expiresAt: new Date().toISOString() }),
      parseSentence: async () => ({ ok: false }), botRoom: { get: () => current, set: (name) => { current = name; } },
    };
    const say = (heard: string, args: Record<string, unknown>) => runHouseTool({ actor: nobody, band: "child", args, callId: "call-said", deps, device: wide, heard });
    return { say, performed };
  }
  test("the room in the name is used, with no room known for the robot, and every light there changes", async () => {
    const x = roomSetup(null);
    const out = await x.say("Turn on the dining room lights.", { action: "turn_on", targets: [{ name: "dining room lights" }] });
    expect(x.performed.sort()).toEqual(["light.dining_a", "light.dining_b"]);
    expect(text(out)).toContain("Turned on 2 lights in Dining Room.");
  });
  test("the same with the robot in another room: the said room wins over its own", async () => {
    const x = roomSetup("Office");
    await x.say("turn on the dining room lights", { action: "turn_on", targets: [{ kind: "light" }] });
    expect(x.performed.sort()).toEqual(["light.dining_a", "light.dining_b"]);
  });
  test("the tool description tells the robot its room, or that it has none yet", () => {
    const base = { visible: [officeC], areas: rooms, bot: true };
    expect(houseToolSpec({ ...base, room: "Office" }).description).toContain("This robot is in the Office");
    expect(houseToolSpec({ ...base, room: null }).description).toContain("has not been told which room it is in");
  });
});

// SHB-15: the words heard go to Home Assistant's matcher first; Home keeps only what the bot may control.
describe("SHB-15: Home Assistant decides what the sentence means", () => {
  const officeC = light("light.office_ceiling", "office", "Ceiling Light");
  const kitchenC = light("light.kitchen_ceiling", "kitchen", "Ceiling Light");
  const garageC = light("light.garage_ceiling", "garage", "Ceiling Light");
  const rooms = [...areas, { id: "garage", name: "Garage" }];
  function haSetup(room: string | null, answer: (sentence: string) => string[]) {
    const performed: string[] = []; const sentences: string[] = []; let current = room;
    const deps: HouseToolDeps = {
      loadRegistry: async () => ({ ok: true, areas: rooms, entities: [officeC, kitchenC, garageC] }), permissionsOf: () => [], brakeMode: () => "do",
      perform: async (entity) => { performed.push(entity.id); return { ok: true, before: { state: "on", brightness: null, rgb: null, percentage: null, temperature: null }, after: { state: "off", brightness: null, rgb: null, percentage: null, temperature: null }, undo: { name: "turn_on" } }; },
      audit: () => undefined, undo: () => ({ id: "undo-1", expiresAt: new Date().toISOString() }),
      parseSentence: async (sentence) => { sentences.push(sentence); return { ok: true, intent: "HassTurnOff", matched: answer(sentence) }; },
      botRoom: { get: () => current, set: (name) => { current = name; } },
    };
    const say = (heard: string, args: Record<string, unknown>) => runHouseTool({ actor: nobody, band: "child", args, callId: "call-ha", deps, device: bot, heard });
    return { say, performed, sentences };
  }
  test("the heard words are sent with the robot's room added, and the model's own guess is ignored", async () => {
    const x = haSetup("Office", (sentence) => (sentence.endsWith("in the Office") ? ["light.office_ceiling"] : ["light.office_ceiling", "light.kitchen_ceiling"]));
    const out = await x.say("Turn off the ceiling light.", { action: "turn_off", targets: [{ name: "Ceiling Light", area: "Kitchen" }] });
    expect(x.sentences).toEqual(["Turn off the ceiling light in the Office"]);
    expect(x.performed).toEqual(["light.office_ceiling"]);
    expect(text(out)).toContain("Turned off the Ceiling Light in Office.");
  });
  test("a said room goes through untouched", async () => {
    const x = haSetup("Office", () => ["light.kitchen_ceiling"]);
    await x.say("turn off the kitchen ceiling light", { action: "turn_off", targets: [{ name: "Ceiling Light" }] });
    expect(x.sentences).toEqual(["turn off the kitchen ceiling light"]);
    expect(x.performed).toEqual(["light.kitchen_ceiling"]);
  });
  test("a device the bot was not given is never changed, whatever Home Assistant matched", async () => {
    const x = haSetup("Office", () => ["light.garage_ceiling", "light.office_ceiling"]);
    await x.say("turn off the ceiling light", { action: "turn_off", targets: [{ name: "Ceiling Light" }] });
    expect(x.performed).toEqual(["light.office_ceiling"]);
  });
  test("several rooms matched and no room known: the robot asks its room and changes nothing", async () => {
    const x = haSetup(null, () => ["light.office_ceiling", "light.kitchen_ceiling"]);
    expect(text(await x.say("turn off the ceiling light", { action: "turn_off", targets: [{ name: "Ceiling Light" }] }))).toContain("Which room am I in?");
    expect(x.performed).toEqual([]);
  });
});

// SHB-18: found on the live hub. In written chat "turn off the upstairs hallway light" found nothing, while Home Assistant knew it.
describe("SHB-18: Home Assistant's matcher also serves a person in chat", () => {
  const hall = { ...light("switch.upstairs_hall", "upstairs", "Hall Sconces"), kind: "switch" } as HouseEntity;
  const den = light("light.den", "den", "Den Lamp");
  const rooms = [{ id: "upstairs", name: "Upstairs" }, { id: "den", name: "Den" }];
  const owner = { id: "person-oliver", role: "owner" } as never;
  function chatSetup(matched: string[]) {
    const performed: string[] = []; const sentences: string[] = [];
    const deps: HouseToolDeps = {
      loadRegistry: async () => ({ ok: true, areas: rooms, entities: [hall, den] }), permissionsOf: () => [], brakeMode: () => "do",
      perform: async (entity) => { performed.push(entity.id); return { ok: true, before: { state: "on", brightness: null, rgb: null, percentage: null, temperature: null }, after: { state: "off", brightness: null, rgb: null, percentage: null, temperature: null }, undo: { name: "turn_on" } }; },
      audit: () => undefined, undo: () => ({ id: "undo-1", expiresAt: new Date().toISOString() }),
      parseSentence: async (sentence) => { sentences.push(sentence); return { ok: true, intent: "HassTurnOff", matched }; },
    };
    const say = (heard: string, args: Record<string, unknown>) => runHouseTool({ actor: owner, band: "adult", args, callId: "call-chat", deps, heard });
    return { say, performed, sentences };
  }
  test("a name Home cannot place is switched when Home Assistant matches it; the words go through untouched", async () => {
    const x = chatSetup(["switch.upstairs_hall"]);
    await x.say("turn off the upstairs hallway light", { action: "turn_off", targets: [{ name: "upstairs hallway light" }] });
    expect(x.sentences).toEqual(["turn off the upstairs hallway light"]);
    expect(x.performed).toEqual(["switch.upstairs_hall"]);
  });
  test("a find the model makes first comes back with the matched device", async () => {
    const x = chatSetup(["switch.upstairs_hall"]);
    const out = await x.say("turn off the upstairs hallway light", { action: "find", targets: [{ name: "upstairs hallway" }] });
    expect(text(out)).toContain("Hall Sconces");
    expect(x.performed).toEqual([]);
  });
  test("the tool description tells the model to act directly", () => {
    expect(houseToolSpec({ visible: [hall], areas: rooms }).description).toContain("do not call find first");
  });
});
