// SHB-21: found on the live hub (trace: registry_ok_devices=577 match_ok_intent=yes_matched=0 plan_refuse_missing). Home Assistant
// matched nothing for "turn off the upstairs hallway light" and Home's own lookup wanted every word and a device of kind light.
import { describe, expect, test } from "bun:test";
import type { HouseArea, HouseEntity } from "../../src/lib/house/registry.js";
import { bestNameMatches, runHouseTool, type HouseToolDeps } from "../../src/lib/house/tool.js";

const thing = (id: string, area: string, name: string, kind = id.split(".")[0]!): HouseEntity => ({ id, area, kind, sensitive: null, name, state: "on", deviceClass: null, rgb: null, brightness: null, sceneMembers: null } as unknown as HouseEntity);
const areas: HouseArea[] = [{ id: "upstairs", name: "Upstairs" }, { id: "kitchen", name: "Kitchen" }, { id: "office", name: "Office" }] as HouseArea[];
const hallSwitch = thing("switch.upstairs_hallway", "upstairs", "Hallway");
const bathFan = thing("switch.upstairs_bath_fan", "upstairs", "Bath Fan");
const kitchenMain = thing("light.kitchen_main", "kitchen", "Main Lights");
const officeLamp = thing("light.office_lamp", "office", "Desk Lamp");
const all = [hallSwitch, bathFan, kitchenMain, officeLamp];
const ids = (rows: HouseEntity[]) => rows.map((row) => row.id);

describe("SHB-21: the best match for what was asked", () => {
  test("a wall switch answers to \"light\", with the room given in the name or as the area", () => {
    expect(ids(bestNameMatches({ name: "upstairs hallway light" }, all, areas))).toEqual(["switch.upstairs_hallway"]);
    expect(ids(bestNameMatches({ area: "Upstairs", name: "hallway light", kind: "light" }, all, areas))).toEqual(["switch.upstairs_hallway"]);
    expect(ids(bestNameMatches({ name: "hall light" }, all, areas))).toEqual(["switch.upstairs_hallway"]);
  });
  test("a device whose display name says nothing is found by its Home Assistant id", () => {
    const sconce = thing("switch.upstairs_hallway", "upstairs", "Sconces");
    expect(ids(bestNameMatches({ name: "upstairs hallway light" }, [sconce, bathFan, kitchenMain], areas))).toEqual(["switch.upstairs_hallway"]);
  });
  test("a room and a kind alone never pick one device, and an unknown name finds nothing", () => {
    expect(bestNameMatches({ name: "upstairs light" }, all, areas)).toEqual([]);
    expect(bestNameMatches({ name: "garage freezer" }, all, areas)).toEqual([]);
  });
  test("two devices that fit equally are both returned, so the person is asked which", () => {
    const second = thing("light.downstairs_hallway", "kitchen", "Hallway");
    expect(ids(bestNameMatches({ name: "hallway light" }, [hallSwitch, second], areas)).sort()).toEqual(["light.downstairs_hallway", "switch.upstairs_hallway"]);
  });
  test("a lock is never reached by asking for a light", () => {
    const lock = thing("lock.upstairs_hallway", "upstairs", "Hallway");
    expect(bestNameMatches({ name: "upstairs hallway light", kind: "light" }, [lock], areas)).toEqual([]);
  });
});

describe("SHB-21: the whole call in written chat", () => {
  const owner = { id: "person-oliver", role: "owner" } as never;
  test("Home Assistant matches nothing and the light is still switched, and named in the reply", async () => {
    const performed: string[] = [];
    const deps: HouseToolDeps = {
      loadRegistry: async () => ({ ok: true, areas, entities: all }), permissionsOf: () => [], brakeMode: () => "do",
      perform: async (entity) => { performed.push(entity.id); return { ok: true, before: { state: "on", brightness: null, rgb: null, percentage: null, temperature: null }, after: { state: "off", brightness: null, rgb: null, percentage: null, temperature: null }, undo: { name: "turn_on" } }; },
      audit: () => undefined, undo: () => ({ id: "undo-1", expiresAt: new Date().toISOString() }),
      parseSentence: async () => ({ ok: true, intent: "HassTurnOff", matched: [] }),
    };
    const out = await runHouseTool({ actor: owner, band: "adult", args: { action: "turn_off", targets: [{ name: "upstairs hallway light" }] }, callId: "c", deps, heard: "turn off the upstairs hallway light\"" });
    expect(performed).toEqual(["switch.upstairs_hallway"]);
    expect(JSON.stringify(out)).toContain("Turned off the Hallway in Upstairs.");
  });
});
