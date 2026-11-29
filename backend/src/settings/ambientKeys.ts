import { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";
import { audienceBand, isAdultBand, isGuestRole } from "@/lib/audience";
import type { PersonRow } from "@/types";

export const DEVICE_AMBIENT_KEY = "device.ambient";
export const HOUSE_AMBIENT_ENABLED_KEY = "house.ambient.enabled";
export const AMBIENT_SETTINGS_KEYS = [
  SettingsKey.parse({ key: DEVICE_AMBIENT_KEY, scope: "device", selector: "select", range: { options: ["none", "continual", "on_demand"] }, default: "none", label: "Listen for household sounds", help: "MaiPai listens for a few household sounds. Nothing is recorded.", level: "basic", lives_in: "device.ambient", honoured_by: ["home"] }),
  SettingsKey.parse({ key: HOUSE_AMBIENT_ENABLED_KEY, scope: "household", selector: "boolean", default: true, label: "Allow household sounds to be heard", level: "basic", lives_in: "household.ambient", honoured_by: ["home"] }),
];
export function ambientAllowedFor(deviceId: string, person: PersonRow | null, options: { householdEnabled: unknown; deviceMode: unknown; deviceKind: string }): boolean {
  void deviceId;
  const band = audienceBand(person);
  return options.householdEnabled === true && (options.deviceMode === "continual" || options.deviceMode === "on_demand") && (options.deviceKind === "robot" || options.deviceKind === "hub" || options.deviceKind === "pod") && !!person && !isGuestRole(person.role) && isAdultBand(band);
}

/** The live "listening" sign (SCENE-02c, rule A1: a sign, never a history). True while the device switch and the
 *  household switch are both on for a device kind that can listen. It carries no sound name and stores nothing. */
export function soundListeningNow(options: { householdEnabled: unknown; deviceMode: unknown; deviceKind: string }): boolean {
  return options.householdEnabled === true && (options.deviceMode === "continual" || options.deviceMode === "on_demand") && (options.deviceKind === "robot" || options.deviceKind === "hub" || options.deviceKind === "pod");
}
