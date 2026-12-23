// DETAIL-06: the camera look as a short list of things, each marked `changed` (new since the last look), `notable` and `mentioned`
// (this companion already said it to this person). Marks live in process memory only, like the scene itself (rule R1): a restart costs
// at most one repeated detail. The hub never stores what was seen. People are not items here (they ride the "people in view" line).
import type { SeenObject } from "@/lib/robotVision";

export interface DigestItem {
  id: string;
  phrase: string;
  certain: boolean;
  /** Not in the digest a moment ago. The first look of a robot has no baseline, so nothing is changed then. */
  changed: boolean;
  /** Worth saying unprompted: a change. Furniture and room never are unless they changed (DETAIL report 3b). */
  notable: boolean;
  mentioned: boolean;
}

/** How long a new thing stays "changed". */
export const CHANGED_FOR_MS = 90_000;
const PERSON = "person";

const firstSeen = new Map<string, Map<string, number>>();
const baselined = new Set<string>();
const told = new Map<string, Set<string>>();

export function __resetDigestForTests(): void { firstSeen.clear(); baselined.clear(); told.clear(); }

const idOf = (object: SeenObject) => `obj:${object.label}`;
const phraseOf = (object: SeenObject) => {
  const named = [object.colour, object.make, object.model].filter(Boolean).join(" ");
  const base = named ? `${named} ${object.kind ?? object.label}`.trim() : object.label;
  return object.count > 1 ? `${object.count} ${base}s` : `a ${base}`;
};

/** Ranks the newest look's objects, updates the change memory, and returns the items: changed first, then the rest. `viewer` is "person|companion". */
export function digestFor(deviceId: string, viewer: string, objects: readonly SeenObject[], now = Date.now()): DigestItem[] {
  const current = objects.filter((object) => object.label !== PERSON);
  const seen = firstSeen.get(deviceId) ?? new Map<string, number>();
  const hadBaseline = baselined.has(deviceId);
  const liveIds = new Set(current.map(idOf));
  for (const id of [...seen.keys()]) if (!liveIds.has(id)) seen.delete(id);          // gone: it counts as new if it comes back
  for (const object of current) if (!seen.has(idOf(object))) seen.set(idOf(object), hadBaseline ? now : -Infinity);   // the first look is the baseline
  firstSeen.set(deviceId, seen);
  baselined.add(deviceId);
  const mentioned = told.get(`${deviceId}|${viewer}`) ?? new Set<string>();
  const items = current.map((object): DigestItem => {
    const id = idOf(object);
    const changed = hadBaseline && now - (seen.get(id) ?? now) < CHANGED_FOR_MS;
    return { id, phrase: phraseOf(object), certain: !object.uncertain, changed, notable: changed, mentioned: mentioned.has(id) };
  });
  return items.sort((a, b) => Number(b.changed) - Number(a.changed));
}

/** The one thing a turn may add: the top changed item not yet said, and sure enough to say. Null on most turns. */
export function pickOneFact(items: readonly DigestItem[]): DigestItem | null {
  return items.find((item) => item.notable && !item.mentioned && item.certain) ?? null;
}

export function markMentioned(deviceId: string, viewer: string, id: string): void {
  const key = `${deviceId}|${viewer}`;
  told.set(key, (told.get(key) ?? new Set()).add(id));
}
