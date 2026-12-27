// HOME-03 screen: which devices a person may let a task turn on or off. The same rule the task step enforces when it runs (a light or a
// switch, not sensitive, and every device that shares the name must qualify), so the screen lists exactly what the step will accept.
import type { HouseArea, HouseEntity } from "@/lib/house/registry";

export const TASK_DEVICE_REFUSAL = "A task can only turn a light or a switch on or off. Locks, doors, alarms, cameras and everything else stay with you.";
export const TASK_DEVICE_DOWN = "I could not reach your home just now, so I cannot check that device. Try again in a minute.";
export const TASK_DEVICE_NOT_SET = "Home is not connected to your devices yet, so no device can be allowed. Connect Home Assistant in Settings, Connections.";
export type TaskDevice = { name: string; room: string };

const key = (name: string): string => name.trim().toLocaleLowerCase();
const qualifies = (item: HouseEntity): boolean => (item.kind === "light" || item.kind === "switch") && !item.sensitive;

/** The one rule: a name is allowed when something carries it and every device that carries it is a light or a switch that is not sensitive. */
export const nameIsTaskDevice = (entities: readonly HouseEntity[], name: string): boolean => { const same = entities.filter((item) => key(item.name) === key(name)); return same.length > 0 && same.every(qualifies); };

/** One line per device name, in registry order; a name shared with anything that does not qualify is left out. */
export function taskDevices(entities: readonly HouseEntity[], areas: readonly HouseArea[]): TaskDevice[] {
  const room = new Map(areas.map((area) => [area.id, area.name]));
  const seen = new Set<string>();
  const out: TaskDevice[] = [];
  for (const item of entities) {
    const k = key(item.name);
    if (seen.has(k)) continue;
    seen.add(k);
    if (nameIsTaskDevice(entities, item.name)) out.push({ name: item.name, room: (item.area ? room.get(item.area) : undefined) ?? "Other" });
  }
  return out;
}

/** The device names written in a grant scope ("device: Porch light"). */
export const deviceNamesIn = (scope: readonly string[]): string[] => scope.flatMap((entry) => { const match = /^\s*device\s*:\s*(.+)$/i.exec(entry); return match ? [match[1]!.trim()] : []; });
