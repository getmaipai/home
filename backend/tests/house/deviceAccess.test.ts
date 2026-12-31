// SHB-02 (docs/design/smart-home-bots-and-cameras-2026-12-31.md section 2, rule 0 "A bot holds its own smart home permissions"):
// a bot uses the see and control lists an admin gave it, for whoever speaks. Being recognized adds nothing.
import { describe, expect, test } from "bun:test";
import { deviceAccess, visibleToDevice, type HouseDevice } from "../../src/lib/house/deviceAccess.js";
import type { HouseEntity } from "../../src/lib/house/registry.js";

const light: HouseEntity = { id: "light.kitchen_ceiling", area: "kitchen", kind: "light", sensitive: null, name: "", state: "off", deviceClass: null, rgb: null, brightness: null, sceneMembers: null };
const lamp: HouseEntity = { ...light, id: "light.office_lamp", area: "office" };
const lock: HouseEntity = { ...light, id: "lock.front_door", kind: "lock", sensitive: "lock" };
const camera: HouseEntity = { ...light, id: "camera.driveway", area: "driveway", kind: "camera", sensitive: "camera" };
const second: HouseEntity = { ...light, id: "light.cabin_porch", area: "porch", instance: "cabin" };
const bot = (over: Partial<HouseDevice> = {}): HouseDevice => ({ kind: "robot", assignedBand: null, see: "", control: "", ...over });

describe("a bot's own smart home permissions", () => {
  test("a new bot has nothing", () => {
    expect(deviceAccess({ device: bot(), entity: light, level: "see" })).toEqual({ allowed: false, confirm: false, reason: "not_listed" });
    expect(deviceAccess({ device: bot(), entity: light, level: "control" }).allowed).toBe(false);
    expect(visibleToDevice({ device: bot(), entities: [light, lock, camera], level: "see" })).toEqual([]);
  });

  test("the see list reads and never changes; the control list does both", () => {
    const reader = bot({ see: "area:kitchen" });
    expect(deviceAccess({ device: reader, entity: light, level: "see" })).toEqual({ allowed: true, confirm: false, reason: "device_list" });
    expect(deviceAccess({ device: reader, entity: light, level: "control" }).reason).toBe("not_listed");
    const writer = bot({ control: "entity:light.kitchen_ceiling" });
    expect(deviceAccess({ device: writer, entity: light, level: "control" }).allowed).toBe(true);
    expect(deviceAccess({ device: writer, entity: light, level: "see" }).allowed).toBe(true);
    expect(deviceAccess({ device: writer, entity: lamp, level: "see" }).allowed).toBe(false);
  });

  test("lists are comma separated, tolerate spaces, and name the instance when it is not the default", () => {
    const device = bot({ control: " area:kitchen , cabin/entity:light.cabin_porch ,default/entity:light.office_lamp" });
    expect(visibleToDevice({ device, entities: [light, lamp, second, lock], level: "control" }).map((entity) => entity.id)).toEqual([light.id, lamp.id, second.id]);
    expect(deviceAccess({ device: bot({ control: "entity:light.cabin_porch" }), entity: second, level: "control" }).allowed).toBe(false);
  });

  test("a room never reaches a lock or a camera: those need the item itself, and a lock asks first", () => {
    const lockInKitchen: HouseEntity = { ...lock, area: "kitchen" };
    expect(deviceAccess({ device: bot({ control: "area:kitchen" }), entity: lockInKitchen, level: "control" }).reason).toBe("not_listed");
    expect(deviceAccess({ device: bot({ control: "entity:lock.front_door" }), entity: lock, level: "control" })).toEqual({ allowed: true, confirm: true, reason: "device_list" });
    expect(deviceAccess({ device: bot({ see: "area:driveway" }), entity: camera, level: "see" }).allowed).toBe(false);
    expect(deviceAccess({ device: bot({ see: "entity:camera.driveway" }), entity: camera, level: "see" }).allowed).toBe(true);
  });

  test("a camera is read only, whatever the control list says", () => {
    expect(deviceAccess({ device: bot({ control: "entity:camera.driveway" }), entity: camera, level: "control" }).reason).toBe("read_only");
  });

  test("a child's or guest's robot never gets a lock or a camera", () => {
    for (const assignedBand of ["child", "guest"] as const) {
      const device = bot({ assignedBand, see: "entity:camera.driveway", control: "entity:lock.front_door,area:kitchen" });
      expect(deviceAccess({ device, entity: lock, level: "control" }).reason).toBe("minor_device");
      expect(deviceAccess({ device, entity: camera, level: "see" }).reason).toBe("minor_device");
      expect(deviceAccess({ device, entity: light, level: "control" }).allowed).toBe(true);
    }
  });

  test("only a robot holds lists: a TV, overlay or pod gets nothing", () => {
    for (const kind of ["tv", "overlay", "pod", "phone"]) {
      expect(deviceAccess({ device: bot({ kind, control: "area:kitchen" }), entity: light, level: "control" }).reason).toBe("not_a_bot");
    }
  });
});
