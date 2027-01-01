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

const isCamera = (item: Room["entities"][number]): boolean => !canControl(item);
const isGuarded = (item: Room["entities"][number]): boolean => item.sensitive !== null && !isCamera(item);
/** The level one item ends up with: its own choice or what its room gives, whichever is more. */
export function shownLevel(see: unknown, control: unknown, room: Room, item: Room["entities"][number]): Level {
  const own = levelOf(see, control, `entity:${item.id}`); const given = fromRoom(see, control, room, item);
  return own === "control" || given === "control" ? "control" : own === "see" || given === "see" ? "see" : "none";
}
/** One choice for a whole room: its ordinary items at that level and its cameras to see. Locks, garage doors and alarms are
 * left as they are; those are always chosen by name. */
export function withRoomLevel(see: unknown, control: unknown, room: Room, level: Level): { see: string; control: string } {
  let next = { see: entries(see).join(", "), control: entries(control).join(", ") };
  if (REAL_ROOM(room)) next = withLevel(next.see, next.control, `area:${room.id}`, level);
  for (const item of room.entities) {
    if (isGuarded(item)) continue;
    const own: Level = isCamera(item) ? (level === "none" ? "none" : "see") : REAL_ROOM(room) ? "none" : level;
    next = withLevel(next.see, next.control, `entity:${item.id}`, own);
  }
  return next;
}
/** One choice for the whole house. */
export function withAllLevel(see: unknown, control: unknown, rooms: readonly Room[], level: Level): { see: string; control: string } {
  return rooms.reduce((next, room) => withRoomLevel(next.see, next.control, room, level), { see: entries(see).join(", "), control: entries(control).join(", ") });
}
/** What a room's choice reads as: one level when every ordinary item and camera in it agrees, else "mixed". A camera that
 * can be seen agrees with any level but "none". */
export function roomLevel(see: unknown, control: unknown, room: Room): Level | "mixed" {
  const items = room.entities.filter((item) => !isGuarded(item));
  const plain = new Set(items.filter((item) => !isCamera(item)).map((item) => shownLevel(see, control, room, item)));
  const cams = new Set(items.filter(isCamera).map((item) => shownLevel(see, control, room, item)));
  if (REAL_ROOM(room)) plain.add(levelOf(see, control, `area:${room.id}`));
  if (plain.size > 1 || cams.size > 1) return "mixed";
  if (plain.size === 0) return cams.has("see") ? "see" : "none";
  const level = [...plain][0] as Level;
  if (cams.size === 1 && (level === "none") !== cams.has("none")) return "mixed";
  return level;
}
/** A room whose only choosable things are cameras can be seen and nothing more. */
export const roomSeeOnly = (room: Room): boolean => !REAL_ROOM(room) && room.entities.length > 0 && room.entities.every((item) => isCamera(item) || isGuarded(item));
/** The whole house as one level, or "mixed". Camera-only groups agree with any level but "none". */
export function allLevel(see: unknown, control: unknown, rooms: readonly Room[]): Level | "mixed" {
  const plain = new Set<Level | "mixed">(); const cams = new Set<Level | "mixed">();
  for (const room of rooms) (roomSeeOnly(room) ? cams : plain).add(roomLevel(see, control, room));
  if (plain.has("mixed") || cams.has("mixed") || plain.size > 1 || cams.size > 1) return "mixed";
  if (plain.size === 0) return cams.has("see") ? "see" : "none";
  const level = [...plain][0] as Level;
  if (cams.size === 1 && (level === "none") !== cams.has("none")) return "mixed";
  return level;
}
