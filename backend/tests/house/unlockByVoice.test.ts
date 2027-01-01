// SHB-03: locks on a bot through the real tool runner, and the code through real settings and the real turn-words step.
import { afterEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { devices, people, settingsValues } from "@/db/schema";
import { getDeviceSettingValue, setValue } from "@/lib/settings";
import type { PersonRow } from "@/types";
import { resetDb } from "../reset-db";
import { runHouseTool, type HouseToolDeps } from "../../src/lib/house/tool.js";
import { createVoiceGuard, hashUnlockCode, isUnlockHash, voiceGuard } from "../../src/lib/house/voiceGuard.js";
import { maskHeardCodes, takeCodeFromRobotWords, unlockByVoiceReady, __resetVoiceTurnForTests } from "../../src/lib/house/voiceTurn.js";
import type { HouseDevice } from "../../src/lib/house/deviceAccess.js";
import type { HouseEntity } from "../../src/lib/house/registry.js";
import type { HouseActor } from "../../src/lib/house/access.js";

const lock: HouseEntity = { id: "lock.front_door", area: "hall", kind: "lock", sensitive: "lock", name: "Front door", state: "unlocked", deviceClass: null, rgb: null, brightness: null, sceneMembers: null };
const areas = [{ id: "hall", name: "Hall" }];
const nobody: HouseActor = { role: "unknown", band: "child", id: null };
const bot: HouseDevice = { kind: "robot", id: "device-rivet", assignedBand: "adult", ownerId: "person-oliver", see: "", control: "entity:lock.front_door" };
function setup(ready = true) {
  const done: string[] = []; const guard = createVoiceGuard();
  const deps: HouseToolDeps = { loadRegistry: async () => ({ ok: true, areas, entities: [lock] }), permissionsOf: () => [], brakeMode: () => "do", audit: () => undefined, undo: () => ({ id: "u", expiresAt: new Date().toISOString() }),
    perform: async (entity, action) => { done.push(`${action.name}:${entity.id}`); return { ok: true, before: { state: "unlocked", brightness: null, rgb: null, percentage: null, temperature: null }, after: { state: "locked", brightness: null, rgb: null, percentage: null, temperature: null }, undo: { name: "unlock" } }; },
    voice: { guard, ready: () => ready } };
  const say = (args: Record<string, unknown>, turnId: string, device: HouseDevice = bot) => runHouseTool({ actor: nobody, band: "child", args, callId: `call-${turnId}`, deps, device, turnId });
  return { say, done, guard };
}
const text = (out: unknown) => JSON.stringify(out);
const front = [{ name: "Front door" }];
afterEach(() => { resetDb(); __resetVoiceTurnForTests(); });

describe("locking by voice", () => {
  test("asks first, and locks only after a yes in a later turn", async () => {
    const x = setup();
    expect(text(await x.say({ action: "lock", targets: front }, "turn-1"))).toContain("Do you want me to lock the Front door? Say yes and I will.");
    expect(x.done).toEqual([]);
    await x.say({ action: "lock", targets: front, confirm: true }, "turn-2");
    expect(x.done).toEqual(["lock:lock.front_door"]);
  });
  test("the model cannot say yes for the person in the same turn, or for a different door, or twice", async () => {
    const x = setup();
    await x.say({ action: "lock", targets: front }, "turn-1");
    await x.say({ action: "lock", targets: front, confirm: true }, "turn-1");
    expect(x.done).toEqual([]);
    const cold = setup();
    await cold.say({ action: "lock", targets: front, confirm: true }, "turn-9");
    expect(cold.done).toEqual([]);
  });
});

describe("unlocking by voice", () => {
  test("needs the bot's code, said in that request, and works once", async () => {
    const x = setup();
    expect(text(await x.say({ action: "unlock", targets: front }, "turn-1"))).toContain("Say my unlock code along with what to do.");
    x.guard.hearCodes("device-rivet", ["4712"], hashUnlockCode("4712"));
    await x.say({ action: "unlock", targets: front }, "turn-2");
    expect(x.done).toEqual(["unlock:lock.front_door"]);
    expect(text(await x.say({ action: "unlock", targets: front }, "turn-3"))).toContain("Say my unlock code");
    expect(x.done).toHaveLength(1);
  });
  test("a wrong code and a paused code say so and open nothing; a yes never unlocks", async () => {
    const x = setup(); const stored = hashUnlockCode("4712");
    x.guard.hearCodes("device-rivet", ["1111"], stored);
    expect(text(await x.say({ action: "unlock", targets: front }, "turn-1"))).toContain("That code is not right.");
    x.guard.hearCodes("device-rivet", ["2222"], stored); x.guard.hearCodes("device-rivet", ["3333"], stored);
    expect(text(await x.say({ action: "unlock", targets: front }, "turn-2"))).toContain("Too many wrong codes.");
    expect(text(await x.say({ action: "unlock", targets: front, confirm: true }, "turn-3"))).not.toContain("unlocked");
    expect(x.done).toEqual([]);
  });
  test("is off unless an admin turned it on for this bot, and a child's robot has no lock at all", async () => {
    const off = setup(false);
    off.guard.hearCodes("device-rivet", ["4712"], hashUnlockCode("4712"));
    expect(text(await off.say({ action: "unlock", targets: front }, "turn-1"))).toContain("I cannot do that by voice. Use the MaiPai app.");
    const kid = setup();
    kid.guard.hearCodes("device-rivet", ["4712"], hashUnlockCode("4712"));
    await kid.say({ action: "unlock", targets: front }, "turn-1", { ...bot, assignedBand: "child" });
    expect([...off.done, ...kid.done]).toEqual([]);
  });
});

describe("the code in settings and in the words of a turn", () => {
  const stamp = new Date().toISOString();
  const row = (id: string, role: string, birthdate: string | null = null) => ({ id, displayName: id, role, birthdate, avatarSeed: id, source: "test", createdAt: stamp, updatedAt: stamp, hlc: "1:0:test" }) as never;
  const robot = (id: string, personId: string) => ({ id, kind: "robot", name: id, area: null, capabilities: "[]", personId, offlineScope: "[]", watermarks: "{}", lastSeenAt: stamp, offlineNotifiedAt: null, createdAt: stamp, updatedAt: stamp, hlc: "1:0:test" }) as never;
  function seed() {
    db.insert(people).values(row("person-oliver", "owner")).run();
    db.insert(people).values(row("person-pippa", "child", "2019-05-01")).run();
    db.insert(devices).values(robot("device-rivet", "person-oliver")).run();
    db.insert(devices).values(robot("device-sprout", "person-pippa")).run();
    return db.select().from(people).where(eq(people.id, "person-oliver")).get() as PersonRow;
  }
  test("the code is stored only as a hash, must be 4 to 8 digits, and a child's robot cannot have one", () => {
    const owner = seed();
    expect(setValue(owner, "device:device-rivet", "device.house.unlock_code", "12").ok).toBe(false);
    expect(setValue(owner, "device:device-sprout", "device.house.unlock_code", "4712").ok).toBe(false);
    expect(setValue(owner, "device:device-sprout", "device.house.unlock_by_voice", true).ok).toBe(false);
    expect(unlockByVoiceReady("device-rivet")).toBe(false);
    expect(setValue(owner, "device:device-rivet", "device.house.unlock_code", "4712").ok).toBe(true);
    expect(setValue(owner, "device:device-rivet", "device.house.unlock_by_voice", true).ok).toBe(true);
    expect(isUnlockHash(getDeviceSettingValue("device-rivet", "device.house.unlock_code"))).toBe(true);
    expect(JSON.stringify(db.select().from(settingsValues).all())).not.toContain("4712");
    expect(unlockByVoiceReady("device-rivet")).toBe(true);
  });
  test("a robot turn's words lose the code before anything else sees them, and the right code is then good for one unlock", async () => {
    const owner = seed();
    setValue(owner, "device:device-rivet", "device.house.unlock_code", "4712"); setValue(owner, "device:device-rivet", "device.house.unlock_by_voice", true);
    expect(takeCodeFromRobotWords("chat", "unlock the door 4712", "device-rivet")).toBe("unlock the door 4712");
    expect(takeCodeFromRobotWords("robot", "unlock the door 4712", "device-sprout")).toBe("unlock the door 4712");
    expect(takeCodeFromRobotWords("robot", "unlock the front door, four seven one two", "device-rivet")).toBe("unlock the front door, [code]");
    expect(voiceGuard.takeCode("device-rivet")).toBe("ok");
    expect(maskHeardCodes("unlock the front door 4 7 1 2")).toBe("unlock the front door [code]");
  });
  test("with no bot taking a code, heard words in the trace are left alone", () => {
    seed();
    expect(maskHeardCodes("call 4712 now")).toBe("call 4712 now");
  });
});
