// SHB-27: seen on the live hub. A robot turned a light on, then "turn it off" failed:
// bot turn_off ... match_ok_intent=yes_matched=0 plan_refuse_ambiguous result_failed. The words named no device.
import { beforeEach, describe, expect, test } from "bun:test";
import type { HouseArea, HouseEntity } from "../../src/lib/house/registry.js";
import { __resetLastChangedForTests, POINT_BACK_TARGET, pointBackCommand, runHouseTool, type HouseToolDeps } from "../../src/lib/house/tool.js";

const thing = (id: string, area: string, name: string, kind = id.split(".")[0]!): HouseEntity => ({ id, area, kind, sensitive: null, name, state: "on", deviceClass: null, rgb: null, brightness: null, sceneMembers: null } as unknown as HouseEntity);
const areas: HouseArea[] = [{ id: "upstairs", name: "Upstairs" }, { id: "kitchen", name: "Kitchen" }] as HouseArea[];
const hall = thing("light.upstairs_hallway", "upstairs", "Hallway");
const kitchen = thing("light.kitchen_main", "kitchen", "Main");
const owner = { id: "person-oliver", role: "owner" } as never;

function setup(start = new Date("2027-01-01T16:00:00Z")) {
  const performed: string[] = [];
  let clock = start;
  const deps: HouseToolDeps = {
    loadRegistry: async () => ({ ok: true, areas, entities: [hall, kitchen] }), permissionsOf: () => [], brakeMode: () => "do", now: () => clock,
    perform: async (entity, action) => { performed.push(`${action.name}:${entity.id}`); return { ok: true, before: { state: "on", brightness: null, rgb: null, percentage: null, temperature: null }, after: { state: "off", brightness: null, rgb: null, percentage: null, temperature: null }, undo: { name: "turn_on" } }; },
    audit: () => undefined, undo: () => ({ id: "undo-1", expiresAt: new Date().toISOString() }),
    parseSentence: async () => ({ ok: true, intent: "HassTurnOff", matched: [] }),
  };
  const say = (heard: string, args: Record<string, unknown>) => runHouseTool({ actor: owner, band: "adult", args, callId: "c", deps, heard });
  return { performed, say, deps, later: (minutes: number) => { clock = new Date(clock.getTime() + minutes * 60_000); } };
}

describe("SHB-27: \"it\" means the device that was just changed", () => {
  beforeEach(() => __resetLastChangedForTests());
  test("turn it off switches off the light that was just turned on", async () => {
    const { performed, say } = setup();
    await say("turn on the upstairs hallway light", { action: "turn_on", targets: [{ name: "upstairs hallway light" }] });
    const out = await say("turn it off", { action: "turn_off", targets: [{ name: "light" }] });
    expect(performed).toEqual(["turn_on:light.upstairs_hallway", "turn_off:light.upstairs_hallway"]);
    expect(out.status).toBe("succeeded");
    expect(JSON.stringify(out)).toContain("Turned off the Hallway in Upstairs.");
  });
  test("a request that names a different device is not redirected", async () => {
    const { performed, say } = setup();
    await say("turn on the upstairs hallway light", { action: "turn_on", targets: [{ name: "upstairs hallway light" }] });
    await say("turn off the kitchen main light", { action: "turn_off", targets: [{ area: "Kitchen", name: "Main" }] });
    expect(performed.at(-1)).toBe("turn_off:light.kitchen_main");
  });
  test("without a word that points back, or after ten minutes, nothing is guessed", async () => {
    const { performed, say, later } = setup();
    await say("turn on the upstairs hallway light", { action: "turn_on", targets: [{ name: "upstairs hallway light" }] });
    expect((await say("turn off the light", { action: "turn_off", targets: [{ name: "light" }] })).status).not.toBe("succeeded");
    later(11);
    expect((await say("turn it off", { action: "turn_off", targets: [{ name: "light" }] })).status).not.toBe("succeeded");
    expect(performed).toEqual(["turn_on:light.upstairs_hallway"]);
  });
  test("SHB-28: it carries across surfaces: another person's or a bot's change a moment ago is what it means", async () => {
    const { performed, say, deps } = setup();
    const other = { id: "person-sage", role: "owner" } as never;
    await runHouseTool({ actor: other, band: "adult", args: { action: "turn_on", targets: [{ name: "upstairs hallway light" }] }, callId: "c", deps, heard: "turn on the upstairs hallway light" });
    const out = await say("turn it off", { action: "turn_off", targets: [{ name: "light" }] });
    expect(out.status).toBe("succeeded");
    expect(performed).toEqual(["turn_on:light.upstairs_hallway", "turn_off:light.upstairs_hallway"]);
  });
  test("SHB-28: the speaker's own last change wins over someone else's newer one", async () => {
    const { performed, say, deps, later } = setup();
    await say("turn on the upstairs hallway light", { action: "turn_on", targets: [{ name: "upstairs hallway light" }] });
    later(1);
    await runHouseTool({ actor: { id: "person-sage", role: "owner" } as never, band: "adult", args: { action: "turn_on", targets: [{ area: "Kitchen", name: "Main" }] }, callId: "c", deps, heard: "turn on the kitchen main light" });
    await say("turn it off", { action: "turn_off", targets: [{ name: "light" }] });
    expect(performed.at(-1)).toBe("turn_off:light.upstairs_hallway");
  });
  test("with nothing changed before, turn it off changes nothing", async () => {
    const { performed, say } = setup();
    expect((await say("turn it off", { action: "turn_off", targets: [{ name: "light" }] })).status).not.toBe("succeeded");
    expect(performed).toEqual([]);
  });
});

// SHB-32: seen on a robot on 2027-01-02. "Turn it off" was answered "Turned off the ceiling light" with no house call at all.
describe("SHB-32: a whole \"turn it off\" is a command the code runs itself", () => {
  beforeEach(() => __resetLastChangedForTests());
  const at = new Date("2027-01-01T16:01:00Z");
  test("the exact shapes are recognized only while a device was changed in the last ten minutes", async () => {
    expect(pointBackCommand("turn it off", at)).toBeNull();
    const { say } = setup();
    await say("turn on the upstairs hallway light", { action: "turn_on", targets: [{ name: "upstairs hallway light" }] });
    for (const heard of ["turn it off", "Turn it off.", "Okay, turn that off please", "Hey Rivet, turn it off", "switch it back on", "turn off that", "can you turn them off now"]) expect(pointBackCommand(heard, at)).not.toBeNull();
    expect(pointBackCommand("turn it off", at)).toEqual({ action: "turn_off" });
    expect(pointBackCommand("Turn it back on again", at)).toEqual({ action: "turn_on" });
    for (const heard of ["turn off the kitchen light", "turn it off and lock the door", "is it off", "turn it up", "it is off", "what does turn it off mean"]) expect(pointBackCommand(heard, at)).toBeNull();
    expect(pointBackCommand("turn it off", new Date("2027-01-01T16:12:00Z"))).toBeNull();
  });
  test("the call the code makes switches the last changed device, even when a device's name would match a plain word", async () => {
    const { performed, say } = setup();
    await say("turn on the upstairs hallway light", { action: "turn_on", targets: [{ name: "upstairs hallway light" }] });
    const out = await say("turn it off", { action: "turn_off", targets: [{ name: POINT_BACK_TARGET }] });
    expect(out.status).toBe("succeeded");
    expect(performed).toEqual(["turn_on:light.upstairs_hallway", "turn_off:light.upstairs_hallway"]);
    expect(JSON.stringify(out)).toContain("Turned off the Hallway in Upstairs.");
  });
  test("the model node makes that call before the model's first pass when the house tool is offered", async () => {
    const source = await Bun.file(new URL("../../src/lib/turnMachine/nodes/model.ts", import.meta.url)).text();
    const seam = source.indexOf("const back = pointBackCommand(input.utterance);");
    expect(seam).toBeGreaterThan(-1);
    expect(source.slice(seam - 260, seam)).toContain("tools.some((tool) => tool.id === HOUSE_TOOL_ID)");
    expect(source.slice(seam, seam + 320)).toContain("targets: [{ name: POINT_BACK_TARGET }]");
  });
});
