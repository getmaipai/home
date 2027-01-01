// SHB-09: a robot's two smart home lists as the picker sees them. The stored form is the comma-separated text the hub reads
// ("area:kitchen, entity:light.porch"); this turns it into one choice per room and item and back. Entries the picker does not
// show (another Home Assistant instance, an item that is gone) are kept as they were.
export type Level = "none" | "see" | "control";
export type Room = { id: string; name: string; entities: Array<{ id: string; name: string; kind: string; sensitive: string | null }> };
const REAL_ROOM = (room: Room): boolean => room.id !== "other" && room.id !== "frigate";

const entries = (text: unknown): string[] => (typeof text === "string" ? text.split(",").map((entry) => entry.trim()).filter(Boolean) : []);
const has = (list: readonly string[], entry: string): boolean => list.includes(entry);

/** The choice stored for one room or item. */
export function levelOf(see: unknown, control: unknown, entry: string): Level {
  return has(entries(control), entry) ? "control" : has(entries(see), entry) ? "see" : "none";
}
/** Both lists with one entry set to a level. */
export function withLevel(see: unknown, control: unknown, entry: string, level: Level): { see: string; control: string } {
  const drop = (list: string[]) => list.filter((item) => item !== entry);
  const nextSee = drop(entries(see)); const nextControl = drop(entries(control));
  if (level === "see") nextSee.push(entry);
  if (level === "control") nextControl.push(entry);
  return { see: nextSee.join(", "), control: nextControl.join(", ") };
}
/** What a room's own choice already gives an ordinary item in it. Cameras, locks and the like never come with the room. */
export function fromRoom(see: unknown, control: unknown, room: Room, item: Room["entities"][number]): Level {
  return REAL_ROOM(room) && item.sensitive === null ? levelOf(see, control, `area:${room.id}`) : "none";
}
export const roomCanBeChosen = REAL_ROOM;
/** A camera can only be looked through. */
export const canControl = (item: Room["entities"][number]): boolean => item.sensitive !== "camera" && item.kind !== "camera";
/** How many rooms and items the robot has been given anything in. */
export function givenCount(see: unknown, control: unknown): number { return new Set([...entries(see), ...entries(control)]).size; }
