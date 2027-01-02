// SHB-02 part 2 (rule 0 "A bot holds its own smart home permissions"): on a robot turn the house tool follows the bot's own lists,
// whoever speaks. A person's grants and the unknown-speaker refusal apply only when there is no bot.
import { describe, expect, test } from "bun:test";
import { houseAccess, type HouseActor } from "../../src/lib/house/access.js";
import { planHouseCall, spokenRequestNames, runHouseTool, visibleHouseEntities, type HouseToolDeps } from "../../src/lib/house/tool.js";
import { houseBotForTurn, houseDeviceForTurn, houseOfferFor, houseRunReadOutside } from "../../src/lib/house/deviceTurn.js";
import type { HouseDevice } from "../../src/lib/house/deviceAccess.js";
import type { HouseEntity } from "../../src/lib/house/registry.js";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { devices, people } from "@/db/schema";
import { setValue } from "@/lib/settings";
import type { PersonRow } from "@/types";
import { resetDb } from "../reset-db";

const light: HouseEntity = { id: "light.kitchen_ceiling", area: "kitchen", kind: "light", sensitive: null, name: "Ceiling", state: "off", deviceClass: null, rgb: null, brightness: null, sceneMembers: null };
const lamp: HouseEntity = { ...light, id: "light.office_lamp", area: "office", name: "Desk" };
const lock: HouseEntity = { ...light, id: "lock.front_door", kind: "lock", sensitive: "lock", name: "Front door", area: "hall" };
const registry = { ok: true as const, areas: [{ id: "kitchen", name: "Kitchen" }, { id: "office", name: "Office" }, { id: "hall", name: "Hall" }], entities: [light, lamp, lock] };
const nobody: HouseActor = { role: "unknown", band: "child", id: null };
const bot = (over: Partial<HouseDevice> = {}): HouseDevice => ({ kind: "robot", assignedBand: null, see: "", control: "area:kitchen", ...over });
const plan = (args: Record<string, unknown>, device?: HouseDevice) => planHouseCall({ actor: nobody, band: "child", args, registry, permissions: [], mode: "do", ...(device ? { device } : {}) });

describe("the house tool on a bot turn", () => {
  test("without a bot an unknown speaker is still refused", () => {
    expect(houseAccess({ actor: nobody, permissions: [], entity: light, level: "control" }).reason).toBe("unknown_speaker");
    expect(plan({ action: "turn_on", targets: [{ name: "Ceiling" }] })).toMatchObject({ kind: "refuse", reason: "unknown_speaker" });
  });

  test("with a bot the bot's own lists decide, whoever speaks", () => {
    expect(houseAccess({ actor: nobody, permissions: [], entity: light, level: "control", device: bot() })).toMatchObject({ allowed: true, confirm: false });
    expect(houseAccess({ actor: nobody, permissions: [], entity: lamp, level: "see", device: bot() }).allowed).toBe(false);
    expect(visibleHouseEntities({ actor: nobody, permissions: [], entities: registry.entities, device: bot() }).map((entity) => entity.id)).toEqual([light.id]);
    const run = plan({ action: "turn_on", targets: [{ name: "Ceiling" }] }, bot());
    expect(run.kind).toBe("run");
    if (run.kind === "run") expect(run.matches.map((entity) => entity.id)).toEqual([light.id]);
  });

  test("a person's own grants add nothing on a bot", () => {
    const owner: HouseActor = { role: "owner", band: "adult", id: "person-oliver" };
    expect(houseAccess({ actor: owner, permissions: [], entity: lamp, level: "control", device: bot() }).allowed).toBe(false);
  });

  test("what the bot was not given reads as not found", () => {
    expect(plan({ action: "turn_on", targets: [{ name: "Desk" }] }, bot())).toMatchObject({ kind: "refuse", reason: "missing" });
  });

  test("a bot makes no schedule and never restarts the server", () => {
    expect(plan({ action: "schedule", targets: [{ name: "Ceiling" }], do: "turn_on", when: { time: "16:00" } }, bot())).toMatchObject({ kind: "refuse", reason: "device_not_allowed" });
    expect(plan({ action: "restart_core" }, bot())).toMatchObject({ kind: "refuse", reason: "device_not_allowed" });
  });

  test("a lock on the bot's list waits for the spoken-yes and code slice", () => {
    expect(plan({ action: "lock", targets: [{ name: "Front door" }] }, bot({ control: "entity:lock.front_door" }))).toMatchObject({ kind: "refuse", reason: "device_sensitive" });
  });
});

describe("the tool runner on a bot turn", () => {
  const setup = () => {
    const performed: string[] = []; const audits: Array<{ personId: string; action: string; decision: string }> = [];
    const deps: HouseToolDeps = {
      loadRegistry: async () => registry, permissionsOf: () => [], brakeMode: () => "do",
      perform: async (entity) => { performed.push(entity.id); return { ok: true, before: { state: "off", brightness: null, rgb: null, percentage: null, temperature: null }, after: { state: "on", brightness: 100, rgb: null, percentage: null, temperature: null }, undo: { name: "turn_off" } }; },
      audit: (row) => { audits.push({ personId: row.personId, action: row.action, decision: row.decision }); },
      undo: () => ({ id: "undo-1", expiresAt: new Date().toISOString() }),
    };
    return { deps, performed, audits };
  };
  const speak = (args: Record<string, unknown>, deps: HouseToolDeps, device: HouseDevice | null) => runHouseTool({ actor: nobody, band: "child", args, callId: "call-bot", deps, device });

  test("an unrecognized speaker turns on what the bot was given, and the audit row goes to the bot's person", async () => {
    const { deps, performed, audits } = setup();
    const out = await speak({ action: "turn_on", targets: [{ name: "Ceiling" }] }, deps, bot({ ownerId: "person-oliver" }));
    expect(out.status).not.toBe("rejected");
    expect(performed).toEqual([light.id]);
    expect(audits).toEqual([{ personId: "person-oliver", action: "turn_on", decision: "do" }]);
  });
  test("find lists only what the bot was given", async () => {
    const { deps } = setup();
    const out = await speak({ action: "find" }, deps, bot());
    const text = JSON.stringify(out);
    expect(text).toContain("Ceiling");
    expect(text).not.toContain("Desk");
    expect(text).not.toContain("Front door");
  });
  test("the same speaker with no bot gets nothing", async () => {
    const { deps, performed } = setup();
    const out = await speak({ action: "turn_on", targets: [{ name: "Ceiling" }] }, deps, null);
    expect(out.status).toBe("rejected");
    expect(performed).toEqual([]);
  });
  // SHB-26: seen on the live hub (trace: bot turn_on ... plan_refuse_device_not_allowed). The robot's conversation had read outside
  // content, so every light request was refused from then on.
  test("SHB-26: a run that read outside content still acts on a bot when the spoken words name the action and the device", () => {
    const tainted = (heard: string | undefined, args: Record<string, unknown>, device = bot()) => planHouseCall({ actor: nobody, band: "child", args, tainted: true, registry, permissions: [], mode: "do", device, ...(heard ? { heard } : {}) });
    const on = { action: "turn_on", targets: [{ name: "Ceiling" }] };
    expect(tainted("turn on the ceiling light", on)).toMatchObject({ kind: "run" });
    expect(tainted("Turn on the kitchen lights.", { action: "turn_on", targets: [{ area: "Kitchen" }] })).toMatchObject({ kind: "run" });
    // The words do not name the device, or name a different action: the model chose, so nothing runs.
    expect(tainted("what is the weather", on)).toMatchObject({ kind: "refuse", reason: "device_not_allowed" });
    expect(tainted("turn off the ceiling light", on)).toMatchObject({ kind: "refuse", reason: "device_not_allowed" });
    expect(tainted("turn on the light", on)).toMatchObject({ kind: "refuse", reason: "device_not_allowed" });
    expect(tainted(undefined, on)).toMatchObject({ kind: "refuse", reason: "device_not_allowed" });
  });
  test("SHB-26: the spoken words never lift the gate for a lock", () => {
    expect(spokenRequestNames("turn on the front door", "turn_on", [lock], registry.areas)).toBe(false);
    expect(spokenRequestNames("lock the front door", "lock", [lock], registry.areas)).toBe(false);
    expect(spokenRequestNames("turn on the ceiling light", "turn_on", [light], registry.areas)).toBe(true);
    expect(spokenRequestNames("turn on the ceiling light", "turn_on", [light, lock], registry.areas)).toBe(false);
    expect(spokenRequestNames("turn on the ceiling light", "turn_on", [], registry.areas)).toBe(false);
  });
  test("SHB-27: on a bot, \"it\" for the device just changed passes the outside content gate, and never for a lock", () => {
    const again = (args: Record<string, unknown>, device: HouseDevice) => planHouseCall({ actor: nobody, band: "child", args, tainted: true, registry, permissions: [], mode: "do", device, heard: "turn it off", sameAsLast: true });
    expect(again({ action: "turn_off", targets: [{ name: "Ceiling" }] }, bot())).toMatchObject({ kind: "run" });
    expect(again({ action: "lock", targets: [{ name: "Front door" }] }, bot({ control: "entity:lock.front_door" })).kind).not.toBe("run");
  });
  test("a run that read outside content does not act on a bot", () => {
    expect(planHouseCall({ actor: nobody, band: "child", args: { action: "turn_on", targets: [{ name: "Ceiling" }] }, tainted: true, registry, permissions: [], mode: "do", device: bot() })).toMatchObject({ kind: "refuse", reason: "device_not_allowed" });
  });
});

describe("a scene on a bot", () => {
  const leave: HouseEntity = { ...light, id: "scene.leave", kind: "scene", name: "Leave", area: "hall", sceneMembers: [light.id, lock.id] };
  const cozy: HouseEntity = { ...light, id: "scene.cozy", kind: "scene", name: "Cozy", area: "kitchen", sceneMembers: [light.id] };
  const everything = bot({ control: "entity:scene.leave,entity:scene.cozy,entity:light.kitchen_ceiling,entity:lock.front_door" });
  test("a scene that touches a lock is never offered, even with the lock on the list", () => {
    expect(visibleHouseEntities({ actor: nobody, permissions: [], entities: [light, lock, leave, cozy], device: everything }).map((entity) => entity.id)).toEqual([light.id, lock.id, cozy.id]);
    const withScenes = { ...registry, entities: [light, lock, leave, cozy] };
    expect(planHouseCall({ actor: nobody, band: "child", args: { action: "activate", targets: [{ name: "Leave" }] }, registry: withScenes, permissions: [], mode: "do", device: everything }).kind).toBe("refuse");
  });
});

describe("the lists as stored settings", () => {
  const stamp = new Date().toISOString();
  const row = (id: string, role: string) => ({ id, displayName: id, role, avatarSeed: id, source: "test", createdAt: stamp, updatedAt: stamp, hlc: "1:0:test" }) as never;
  test("an admin's saved list is what a robot turn reads; another adult cannot save one", () => {
    db.insert(people).values(row("person-oliver", "owner")).onConflictDoNothing().run();
    db.insert(people).values(row("person-sage", "adult")).onConflictDoNothing().run();
    db.insert(devices).values({ id: "device-rivet", kind: "robot", name: "Rivet", area: null, capabilities: "[]", personId: "person-sage", offlineScope: "[]", watermarks: "{}", lastSeenAt: stamp, offlineNotifiedAt: null, createdAt: stamp, updatedAt: stamp, hlc: "1:0:test" } as never).onConflictDoNothing().run();
    const owner = db.select().from(people).where(eq(people.id, "person-oliver")).get() as PersonRow;
    const sage = db.select().from(people).where(eq(people.id, "person-sage")).get() as PersonRow;
    expect(houseDeviceForTurn({ surface: "robot", deviceId: "device-rivet" })).toMatchObject({ kind: "robot", ownerId: "person-sage", see: "", control: "" });
    expect(setValue(sage, "device:device-rivet", "device.house.control", "area:kitchen").ok).toBe(false);
    expect(setValue(owner, "device:device-rivet", "device.house.control", "area:kitchen").ok).toBe(true);
    expect(houseDeviceForTurn({ surface: "robot", deviceId: "device-rivet" })).toMatchObject({ assignedBand: "adult", control: "area:kitchen" });
    resetDb();
  });
});

describe("which bot a turn belongs to", () => {
  const deps = (over: Partial<Parameters<typeof houseDeviceForTurn>[1]> = {}) => ({
    deviceRow: (id: string) => (id === "device-reachy" ? { kind: "robot", personId: "person-oliver" } : id === "device-tv" ? { kind: "tv", personId: "person-oliver" } : null),
    setting: (_id: string, key: string) => (key === "device.house.see" ? "entity:camera.driveway" : key === "device.house.control" ? "area:kitchen" : undefined),
    ownerBand: () => "adult" as const,
    ...over,
  });
  test("a robot turn gets that robot's lists", () => {
    expect(houseDeviceForTurn({ surface: "robot", deviceId: "device-reachy" }, deps())).toEqual({ kind: "robot", id: "device-reachy", ownerId: "person-oliver", assignedBand: "adult", see: "entity:camera.driveway", control: "area:kitchen" });
  });
  test("no robot, no lists", () => {
    expect(houseDeviceForTurn({ surface: "chat", deviceId: "device-reachy" }, deps())).toBeNull();
    expect(houseDeviceForTurn({ surface: "robot" }, deps())).toBeNull();
    expect(houseDeviceForTurn({ surface: "robot", deviceId: "device-missing" }, deps())).toBeNull();
    expect(houseDeviceForTurn({ surface: "robot", deviceId: "device-tv" }, deps())).toBeNull();
  });
  test("a robot with no list is not a permission holder, so the older owner-asks path still runs", () => {
    expect(houseBotForTurn({ surface: "robot", deviceId: "device-reachy" }, deps({ setting: () => undefined }))).toBeNull();
    expect(houseBotForTurn({ surface: "robot", deviceId: "device-reachy" }, deps())?.control).toBe("area:kitchen");
  });
  test("an unset list is empty and the owner's band is carried", () => {
    expect(houseDeviceForTurn({ surface: "robot", deviceId: "device-reachy" }, deps({ setting: () => undefined, ownerBand: () => "child" }))).toEqual({ kind: "robot", id: "device-reachy", ownerId: "person-oliver", assignedBand: "child", see: "", control: "" });
  });
});

// SHB-30: seen on the live hub (bot turn_off ... plan_refuse_device_not_allowed). The conversation's mark is never cleared.
describe("SHB-30: what counts as a run that read outside content", () => {
  const stored = { untrusted: true, private: true };
  test("on a bot the conversation's old mark and words from the room do not count; this request's own web reading does", () => {
    expect(houseRunReadOutside({ bot: true, context: [], stored })).toBe(false);
    expect(houseRunReadOutside({ bot: true, context: [{ source: "media_words" }, { source: "memory" }], stored })).toBe(false);
    for (const source of ["search_result", "page", "account"]) expect(houseRunReadOutside({ bot: true, context: [{ source }] })).toBe(true);
  });
  test("SHB-32: the robot's own mood note, which Home writes on every robot turn, is not outside content; a real page beside it still is", () => {
    expect(houseRunReadOutside({ bot: true, context: [{ id: "robot-mood", source: "page" }] })).toBe(false);
    expect(houseRunReadOutside({ bot: true, context: [{ id: "robot-mood", source: "page" }, { id: "web-1", source: "page" }] })).toBe(true);
    expect(houseRunReadOutside({ bot: false, context: [{ id: "robot-mood", source: "page" }] })).toBe(true);
  });
  test("for a person nothing changes: the stored mark and every outside source still count", () => {
    expect(houseRunReadOutside({ bot: false, context: [], stored })).toBe(true);
    expect(houseRunReadOutside({ bot: false, context: [{ source: "media_words" }] })).toBe(true);
    expect(houseRunReadOutside({ bot: false, context: [{ source: "search_result" }] })).toBe(true);
    expect(houseRunReadOutside({ bot: false, context: [] })).toBe(false);
  });
});

describe("when the house tool is offered", () => {
  const base = { bare: false, spoken: false, surfaceClass: "written", surface: "chat", role: "adult", houseMode: "ask", device: null as HouseDevice | null };
  test("a written person turn, as before", () => {
    expect(houseOfferFor(base)).toBe("person");
    expect(houseOfferFor({ ...base, role: "guest" })).toBe("none");
    expect(houseOfferFor({ ...base, houseMode: "never" })).toBe("none");
    expect(houseOfferFor({ ...base, bare: true })).toBe("none");
  });
  test("SHB-25: a spoken turn on the person's own signed-in surface counts as theirs; a shared pod or TV does not", () => {
    const voice = { ...base, spoken: true, surfaceClass: "spoken" };
    for (const surface of ["chat", "overlay", "phone"]) expect(houseOfferFor({ ...voice, surface })).toBe("person");
    for (const surface of ["pod", "tv"]) expect(houseOfferFor({ ...voice, surface })).toBe("none");
    expect(houseOfferFor({ ...voice, role: "guest" })).toBe("none");
    expect(houseOfferFor({ ...voice, houseMode: "never" })).toBe("none");
    expect(houseOfferFor({ ...voice, bare: true })).toBe("none");
    expect(houseOfferFor({ ...base, surface: "tv" })).toBe("person");
  });
  test("a robot turn only through a bot that holds a list", () => {
    const robot = { ...base, spoken: true, surfaceClass: "spoken", surface: "robot", role: "guest" };
    expect(houseOfferFor({ ...robot, device: null })).toBe("none");
    expect(houseOfferFor({ ...robot, device: bot({ control: "" }) })).toBe("none");
    expect(houseOfferFor({ ...robot, device: bot() })).toBe("bot");
    expect(houseOfferFor({ ...robot, device: bot(), houseMode: "never" })).toBe("none");
  });
});
