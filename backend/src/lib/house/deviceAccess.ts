// SHB-02 (docs/design/smart-home-bots-and-cameras-2026-12-31.md section 2): a bot holds its own smart home permissions.
// Pure checks over the see and control lists an admin gave the device; nothing here talks to the network or logs.

import type { HouseEntity } from "./registry.js";

export type HouseDevice = { kind: string; assignedBand: "child" | "teen" | "adult" | "guest" | null; see: string; control: string; /** The person this bot is assigned to; audit rows for an unrecognized speaker go to them. */ ownerId?: string; /** The device row id, for what the bot itself remembers (its room). */ id?: string };
export type DeviceAccessResult = { allowed: boolean; confirm: boolean; reason: "device_list" | "not_listed" | "not_a_bot" | "minor_device" | "read_only" };

type Target = { instance: string; kind: "entity" | "area"; id: string };

function parseList(list: string): Target[] {
  const targets: Target[] = [];
  for (const raw of list.split(",")) {
    const entry = raw.trim();
    if (entry === "") continue;
    const slash = entry.indexOf("/");
    let instance = "default";
    let rest = entry;
    if (slash !== -1) {
      instance = entry.slice(0, slash).trim();
      rest = entry.slice(slash + 1).trim();
    }
    const colon = rest.indexOf(":");
    if (colon === -1) continue;
    const kind = rest.slice(0, colon).trim();
    const id = rest.slice(colon + 1).trim();
    if (id === "" || (kind !== "entity" && kind !== "area")) continue;
    targets.push({ instance, kind, id });
  }
  return targets;
}

function matches(targets: readonly Target[], entity: HouseEntity): boolean {
  const instance = entity.instance ?? "default";
  return targets.some((target) => {
    if (target.instance !== instance) return false;
    if (target.kind === "entity") return target.id === entity.id;
    // A room never reaches a sensitive item: it needs its own entity target.
    return entity.sensitive === null && target.id === entity.area;
  });
}

export function deviceAccess(input: { device: HouseDevice; entity: HouseEntity; level: "see" | "control" }): DeviceAccessResult {
  const { device, entity, level } = input;
  if (device.kind !== "robot") return { allowed: false, confirm: false, reason: "not_a_bot" };
  if (level === "control" && entity.sensitive === "camera") return { allowed: false, confirm: false, reason: "read_only" };
  if (entity.sensitive !== null && (device.assignedBand === "child" || device.assignedBand === "guest")) {
    return { allowed: false, confirm: false, reason: "minor_device" };
  }
  const controlTargets = parseList(device.control);
  const lists = level === "see" ? [...parseList(device.see), ...controlTargets] : controlTargets;
  if (!matches(lists, entity)) return { allowed: false, confirm: false, reason: "not_listed" };
  return { allowed: true, confirm: level === "control" && entity.sensitive !== null, reason: "device_list" };
}

export function visibleToDevice(input: { device: HouseDevice; entities: readonly HouseEntity[]; level: "see" | "control" }): HouseEntity[] {
  const { device, entities, level } = input;
  return entities.filter((entity) => deviceAccess({ device, entity, level }).allowed);
}
