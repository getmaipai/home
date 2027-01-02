// SHB-02 part 2 (rule 0): on a robot turn the house tool follows the permissions an admin gave that bot, whoever speaks.
import { runTaint } from "@/lib/accounts/taint";
import { db } from "@/db";
import { devices, people } from "@/db/schema";
import { eq } from "drizzle-orm";
import { getDeviceSettingValue } from "@/lib/settings";
import { isGuestRole } from "@/lib/audience";
import { speakerAgeBand } from "@/lib/ageBand";
import type { PersonRow } from "@/types";
import type { HouseDevice } from "./deviceAccess";

export type DeviceTurnDeps = {
  deviceRow: (id: string) => { kind: string; personId: string } | null;
  setting: (deviceId: string, key: string) => unknown;
  ownerBand: (personId: string) => "child" | "teen" | "adult" | "guest" | null;
};

const listText = (value: unknown): string => (typeof value === "string" ? value : "");

/** The lists this turn's robot holds, or null when the turn is not on a robot or the row is missing. */
export function houseDeviceForTurn(turn: { surface: string; deviceId?: string | null }, deps?: DeviceTurnDeps): HouseDevice | null {
  if (turn.surface !== "robot" || !turn.deviceId) return null;
  const read = deps ?? {
    deviceRow: (id: string) => db.select({ kind: devices.kind, personId: devices.personId }).from(devices).where(eq(devices.id, id)).get() ?? null,
    setting: (deviceId: string, key: string) => getDeviceSettingValue(deviceId, key),
    ownerBand: (personId: string) => {
      const person = db.select().from(people).where(eq(people.id, personId)).get();
      if (!person) return null;
      return isGuestRole(String(person.role)) ? "guest" : speakerAgeBand(person as PersonRow, new Date());
    },
  };
  const row = read.deviceRow(turn.deviceId);
  if (!row || row.kind !== "robot") return null;
  return { kind: "robot", id: turn.deviceId, ownerId: row.personId, assignedBand: read.ownerBand(row.personId), see: listText(read.setting(turn.deviceId, "device.house.see")), control: listText(read.setting(turn.deviceId, "device.house.control")) };
}

/** The bot whose lists decide this turn, or null. A robot nobody gave a list keeps the older path: an unrecognized voice's
 * home change goes to the owner as a question (socialAsk), so giving a bot nothing never makes it act or go quiet differently. */
export function houseBotForTurn(turn: { surface: string; deviceId?: string | null }, deps?: DeviceTurnDeps): HouseDevice | null {
  const device = houseDeviceForTurn(turn, deps);
  return device && (device.see.trim() !== "" || device.control.trim() !== "") ? device : null;
}

/** SHB-25 (owner decision 2027-01-01: "Yes, same as typed"): the surfaces where the speaker is the signed-in person, so a spoken
 * request there uses that person's own permissions. A pod or a TV is a shared device in a room, where the speaker is not known
 * to be the signed-in person, so a spoken turn there still gets nothing. */
const OWN_VOICE_SURFACES = new Set(["chat", "overlay", "phone"]);

/** Who gets the house tool this turn: a person's own turn (typed, or spoken on their own signed-in surface), a robot turn with a
 * bot that holds a list, or nothing. */
export function houseOfferFor(input: { bare: boolean; spoken: boolean; surfaceClass: string; surface: string; role: string; houseMode: string; device: HouseDevice | null }): "person" | "bot" | "none" {
  if (input.bare || input.houseMode === "never") return "none";
  if (input.surface === "robot") return input.device && (input.device.see.trim() !== "" || input.device.control.trim() !== "") ? "bot" : "none";
  if (isGuestRole(input.role)) return "none";
  const spoken = input.spoken || input.surfaceClass !== "written";
  return !spoken || OWN_VOICE_SURFACES.has(input.surface) ? "person" : "none";
}
/** SHB-30 (owner decision 2027-01-01, "Judge each request on its own"): whether this house call counts as a run that read outside
 * content. For a person it is as before: what this run read, or the mark stored on the conversation. On a bot the stored mark is
 * not used, because it is never cleared and one web search made the bot refuse every device from then on (seen on the live hub);
 * only what this same request read counts: a web search result, a web page or account content. Words picked up from the room do
 * not count here. A request that itself searched the web still cannot change a device. */
const BOT_OUTSIDE_SOURCES = new Set(["search_result", "page", "account"]);
/** SHB-32: context Home writes itself from fixed words and settings, although it carries the "page" source. The robot's mood note is on
 * every robot turn, so counting it marked every robot request as having read outside content (the live trace, 2027-01-02:
 * bot_outside_content=yes on a plain spoken request). It is not something the request read. */
const HOME_WRITTEN_CONTEXT = new Set(["robot-mood"]);
export function houseRunReadOutside(input: { bot: boolean; context: readonly { source: string; id?: string }[]; stored?: { untrusted: boolean; private: boolean } | undefined }): boolean {
  if (input.bot) return input.context.some((item) => BOT_OUTSIDE_SOURCES.has(item.source) && !HOME_WRITTEN_CONTEXT.has(item.id ?? ""));
  return runTaint(input.context, input.stored).untrusted;
}

/** SHB-08: the room a bot was told it is in. It is the device row's own area field, so every surface that names the bot's place agrees. */
export function botRoomFor(deviceId: string | undefined): { get: () => string | null; set: (name: string) => void } {
  return {
    get: () => (deviceId ? db.select({ area: devices.area }).from(devices).where(eq(devices.id, deviceId)).get()?.area ?? null : null),
    set: (name: string) => { if (deviceId) db.update(devices).set({ area: name, updatedAt: new Date().toISOString() }).where(eq(devices.id, deviceId)).run(); },
  };
}
