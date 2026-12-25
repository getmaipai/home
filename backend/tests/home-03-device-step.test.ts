// HOME-03: a task step may turn a light or switch on or off, but only a device an adult named in the grant at hand-off, and the step is
// done only when the device reads back as asked. Runs through the real plan step, the real task runner and the real house step, with a
// fake integration for the devices. A lock, a thermostat or a minor's task never acts.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { resetDb } from "./reset-db";
import { createBenchPeople } from "../scripts/bench/conversationRunner";
import { createErrandGrant, listErrandGrants } from "@/lib/errandGrants";
import { createErrand, listErrands, realDeps, runDueErrands, __setPlanStepModelForTests, type ErrandDeps, type ErrandRow } from "@/lib/errands/errand";
import type { HouseToolDeps } from "@/lib/house/tool";
import type { HouseActionResult, StateSnapshot } from "@/lib/house/act";
import type { HouseEntity } from "@/lib/house/registry";
import type { PersonRow } from "@/types";

const snap = (state: string): StateSnapshot => ({ state, brightness: null, rgb: null, percentage: null, temperature: null });
const entity = (id: string, name: string, kind: HouseEntity["kind"], extra: Partial<HouseEntity> = {}): HouseEntity => ({ id, name, kind, area: "h", state: "off", sensitive: null, deviceClass: null, rgb: null, brightness: null, sceneMembers: null, ...extra });
const DEVICE_KINDS_FOR_REFUSAL: [string, HouseEntity][] = [
  ["lock", entity("lock.back", "Back door lock", "lock", { sensitive: "lock" })],
  ["cover", entity("cover.garage", "Garage door", "cover", { sensitive: "garage" })],
  ["camera", entity("camera.porch", "Porch camera", "camera", { sensitive: "camera" })],
  ["alarm", entity("alarm.home", "House alarm", "alarm", { sensitive: "alarm" })],
  ["climate", entity("climate.up", "Upstairs heat", "climate")],
  ["fan", entity("fan.attic", "Attic fan", "fan")],
  ["media_player", entity("media.tv", "Living room TV", "media_player")],
  // A switch flagged sensitive by the integration is refused by the house tool's own class check, even though the kind is allowed.
  ["sensitive switch", entity("switch.gate", "Driveway gate", "switch", { sensitive: "garage" })],
];
const entities = [
  ...DEVICE_KINDS_FOR_REFUSAL.map(([, item]) => item),
  entity("switch.oven", "Oven", "switch"),
  entity("scene.goodnight", "Goodnight", "scene", { sceneMembers: ["light.hall", "lock.back"] }),entity("light.hall", "Hallway light", "light"), entity("light.porch", "Porch light", "light"), entity("lock.front", "Front door", "lock", { sensitive: "lock" }), entity("climate.main", "Thermostat", "climate")];

let owner: PersonRow;
let child: PersonRow;
beforeEach(() => {
  resetDb();
  const made = createBenchPeople();
  owner = db.select().from(people).where(eq(people.id, made.owner.id)).get() as PersonRow;
  child = db.select().from(people).where(eq(people.id, made.child.id)).get() as PersonRow;
});
afterEach(() => __setPlanStepModelForTests(null));

/** A fake integration: each perform answers from the queue (default ok), and the device is read back as `after`. */
function fake(results: HouseActionResult[] = []) {
  const queue = [...results];
  const calls: string[] = [];
  const deps: HouseToolDeps = {
    loadRegistry: async () => ({ ok: true, areas: [{ id: "h", name: "Hall" }], entities }), permissionsOf: () => [], brakeMode: () => "do", audit: () => {},
    undo: () => ({ id: "undo-1", expiresAt: new Date().toISOString() }),
    perform: async (target, act) => { calls.push(`${target.id}:${act.name}`); return queue.shift() ?? { ok: true, before: snap("off"), after: snap("on"), undo: null }; },
    readState: async () => snap("off"),
  };
  return { deps, calls };
}

async function run(person: PersonRow, opts: { scope?: string[]; house: unknown; integration: ReturnType<typeof fake> }) {
  const errand = (await createErrand(person.id, "Hallway light for the evening")) as ErrandRow;
  if (opts.scope) expect(createErrandGrant({ person: { id: owner.id, role: "owner" }, errandId: errand.id, scope: opts.scope, uses: 3 }).ok).toBe(true);
  __setPlanStepModelForTests(async () => ({ ok: true, text: JSON.stringify({ result: "Asked for the light.", house: opts.house }) } as never));
  const deps: ErrandDeps = {
    allowed: async () => true, search: async () => [], compare: async () => [], plan: async () => "Turn on the hallway light",
    runPlanStep: realDeps.runPlanStep,
    houseStep: async (p, id, args) => (await import("@/lib/errands/houseStep")).runHouseStep({ person: p, taskId: id, args, deps: { house: opts.integration.deps, sleep: async () => {} } }),
  };
  for (let i = 0; i < 3; i++) await runDueErrands(deps, new Date(Date.now() + 1000));
  return { row: listErrands(person.id)[0]!, errand };
}
const light = (name = "Hallway light", action = "turn_on") => ({ kind: "device", name, action });

describe("only a light or switch ever acts", () => {
  // The fake integration offers turn_on and turn_off for every kind, so only the step's own allow-list and the house tool's class check refuse.
  for (const [label, device] of DEVICE_KINDS_FOR_REFUSAL) {
    for (const action of ["turn_on", "turn_off"]) {
      test(`${label}: ${action} is left for the person even when the grant names it`, async () => {
        const integration = fake();
        const { row, errand } = await run(owner, { scope: [`device: ${device.name}`], house: light(device.name, action), integration });
        expect(integration.calls).toEqual([]);
        expect(row.status).toBe("waiting");
        expect(row.planState?.acted?.[0]?.read_back).toBe("needs_you");
        expect(listErrandGrants(owner.id, errand.id)[0]!.uses_left).toBe(3);
      });
    }
  }
  test("a scene that would also move a lock is left for the person (the house tool's class check)", async () => {
    const integration = fake();
    const { row } = await run(owner, { scope: ["Goodnight"], house: { kind: "scene", name: "Goodnight" }, integration });
    expect(integration.calls).toEqual([]);
    expect(row.planState?.acted?.[0]?.read_back).toBe("needs_you");
  });
  test("a plug named Oven that the adult put in the grant is acted on: a switch is trusted as the integration reports it", async () => {
    const integration = fake();
    const { row } = await run(owner, { scope: ["device: Oven"], house: light("Oven"), integration });
    expect(integration.calls).toEqual(["switch.oven:turn_on"]);
    expect(row.planState?.acted?.[0]?.read_back).toBe("verified");
  });
});

describe("a task step on one device, with read-back", () => {
  test("a named light in the grant is turned on, read back, recorded, and one use is counted", async () => {
    const integration = fake();
    const { row, errand } = await run(owner, { scope: ["device: Hallway light"], house: light(), integration });
    expect(integration.calls).toEqual(["light.hall:turn_on"]);
    expect(row.status).toBe("done");
    expect(row.planState?.acted?.[0]).toMatchObject({ step: 0, read_back: "verified" });
    expect(row.planState?.acted?.[0]?.line).toContain("hallway light");
    expect(row.planState?.acted?.[0]?.line).toContain("checked that it shows the new state");
    expect(listErrandGrants(owner.id, errand.id)[0]!.uses_left).toBe(2);
  });
  test("a light that never reaches the new state is not confirmed, the person is told, and nothing says it worked", async () => {
    const stuck: HouseActionResult = { ok: false, kind: "not_confirmed" };
    const integration = fake([stuck, stuck]);
    const { row } = await run(owner, { scope: ["device: Hallway light"], house: light(), integration });
    expect(row.status).toBe("waiting");
    expect(row.planState?.acted?.[0]).toMatchObject({ read_back: "needs_you" });
    expect(row.question).toContain("still shows off");
    expect(row.question).toMatch(/Ask me in Chat|check|try again/i);
    expect(row.planState?.progress).toBe(0);
  });
  test("a light that does not answer is reported as unreachable, with what to do next", async () => {
    const integration = fake([{ ok: false, kind: "unreachable" }, { ok: false, kind: "unreachable" }]);
    const { row } = await run(owner, { scope: ["device: Hallway light"], house: light(), integration });
    expect(row.status).toBe("waiting");
    expect(row.question).toContain("could not reach");
    expect(row.question).toMatch(/Ask me in Chat|check|try again/i);
  });
  test("a light the grant does not name is left alone and no use is counted", async () => {
    const integration = fake();
    const { row, errand } = await run(owner, { scope: ["device: Porch light"], house: light(), integration });
    expect(integration.calls).toEqual([]);
    expect(row.status).toBe("waiting");
    expect(row.planState?.acted?.[0]?.read_back).toBe("needs_you");
    expect(listErrandGrants(owner.id, errand.id)[0]!.uses_left).toBe(3);
  });
  test("a scene name in the grant does not cover a device of the same name", async () => {
    const integration = fake();
    await run(owner, { scope: ["Hallway light"], house: light(), integration });
    expect(integration.calls).toEqual([]);
  });
  test("with no grant at all nothing is sent", async () => {
    const integration = fake();
    const { row } = await run(owner, { house: light(), integration });
    expect(integration.calls).toEqual([]);
    expect(row.status).toBe("waiting");
  });
  test("a lock stays with the person even when the grant names it", async () => {
    const integration = fake();
    for (const action of ["turn_on", "turn_off", "lock", "unlock"]) {
      resetDb();
      const made = createBenchPeople();
      owner = db.select().from(people).where(eq(people.id, made.owner.id)).get() as PersonRow;
      await run(owner, { scope: ["device: Front door"], house: light("Front door", action), integration });
    }
    expect(integration.calls).toEqual([]);
  });
  test("a thermostat change is not offered to a task step", async () => {
    const integration = fake();
    const { row } = await run(owner, { scope: ["device: Thermostat"], house: { kind: "device", name: "Thermostat", action: "set_temperature" }, integration });
    expect(integration.calls).toEqual([]);
    expect(row.planState?.acted ?? []).toEqual([]);
  });
  test("a child's task never acts on the house", async () => {
    const integration = fake();
    const { row } = await run(child, { house: light(), integration });
    expect(integration.calls).toEqual([]);
    expect(row?.planState?.acted ?? []).toEqual([]);
  });
});
