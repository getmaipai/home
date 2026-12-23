// HOME-03: an unattended house step is only done once the device state reads back as intended. performHouseAction already reads the
// device after the command (four reads, 400 ms apart) and answers "not_confirmed" when it never matched. This adds the one retry after
// 5 s the step runner owes, the plain-words line for each outcome, and the honest "could not be read back" for a scene (a scene has no
// state of its own to compare). Nothing here decides who may act: the grant, the never-alone list and the card stay where they were.
import type { HouseEntity } from "./registry";
import type { HouseActionInput, HouseActionResult, StateSnapshot } from "./act";

export const READ_BACK_RETRY_MS = 5_000;
export type ReadBackStatus = "verified" | "skipped" | "mismatch" | "unreachable";
export type ReadBackEntry = { name: string; kind: string; status: ReadBackStatus; line: string };
export type ReadBackDeps = {
  perform: (entity: HouseEntity, action: HouseActionInput) => Promise<HouseActionResult>;
  /** What the device shows now, asked only after a failed check so the line can say it. */
  readState?: (entity: HouseEntity) => Promise<StateSnapshot | null>;
  sleep?: (ms: number) => Promise<void>;
};

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const PAST: Record<string, string> = { turn_on: "turned on", turn_off: "turned off", open: "opened", close: "closed", lock: "locked", unlock: "unlocked", activate: "ran", set_brightness: "set the brightness of", set_color: "changed the color of", set_speed: "set the speed of", set_temperature: "set the temperature of" };
const TRIED: Record<string, string> = { turn_on: "turn on", turn_off: "turn off", open: "open", close: "close", lock: "lock", unlock: "unlock", activate: "run", set_brightness: "set the brightness of", set_color: "change the color of", set_speed: "set the speed of", set_temperature: "set the temperature of" };

/** True when the device kind keeps a state the check can compare. A scene only remembers when it last ran. */
export const canReadBack = (entity: HouseEntity, action: HouseActionInput): boolean => entity.kind !== "scene" && action.name !== "activate";

function subject(entity: HouseEntity): string {
  const name = entity.name.trim();
  return name.toLocaleLowerCase().includes(entity.kind) ? name.toLocaleLowerCase() : `${name.toLocaleLowerCase()} ${entity.kind}`;
}

export const lineFor = {
  verified: (entity: HouseEntity, action: HouseActionInput) => `I ${PAST[action.name] ?? "changed"} the ${subject(entity)} and checked that it shows the new state.`,
  skipped: (entity: HouseEntity) => `I ran the ${subject(entity)}, but a scene cannot be read back, so I could not check that it worked.`,
  mismatch: (entity: HouseEntity, action: HouseActionInput, seen: string | null) => seen
    ? `I ${PAST[action.name] ?? "changed"} the ${subject(entity)} but it still shows ${seen}.`
    : `I ${PAST[action.name] ?? "changed"} the ${subject(entity)} but I could not confirm that it changed.`,
  unreachable: (entity: HouseEntity, action: HouseActionInput) => `I tried to ${TRIED[action.name] ?? "change"} the ${subject(entity)} but could not reach it, so I stopped.`,
};

/** Performs one device action and reads the result back. A mismatch or an unreachable device is tried once more after 5 s; a second miss
 * is reported and the caller ends the step "needs you". A refusal is not retried: the device said no, so waiting will not change it. */
export async function performWithReadBack(entity: HouseEntity, action: HouseActionInput, deps: ReadBackDeps): Promise<{ result: HouseActionResult; entry: ReadBackEntry }> {
  const sleep = deps.sleep ?? wait;
  let result = await deps.perform(entity, action);
  if (!result.ok && result.kind !== "refused") {
    await sleep(READ_BACK_RETRY_MS);
    result = await deps.perform(entity, action);
  }
  const base = { name: entity.name, kind: entity.kind };
  if (result.ok) {
    return canReadBack(entity, action)
      ? { result, entry: { ...base, status: "verified", line: lineFor.verified(entity, action) } }
      : { result, entry: { ...base, status: "skipped", line: lineFor.skipped(entity) } };
  }
  if (result.kind === "not_confirmed") {
    const seen = await deps.readState?.(entity).then((state) => state?.state ?? null).catch(() => null) ?? null;
    return { result, entry: { ...base, status: "mismatch", line: lineFor.mismatch(entity, action, seen) } };
  }
  return { result, entry: { ...base, status: "unreachable", line: lineFor.unreachable(entity, action) } };
}
