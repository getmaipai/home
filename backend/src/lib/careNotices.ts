// PERCEPT-37 (rules I15 and I16): the wiring between sensors Home Assistant already reports and the notices named adults get. One household
// switch turns it on, an admin names the people told, and no consent step is asked. Home only tells: nothing here locks, unlocks or switches.
// State lives in memory and dies with the instance, so a restart forgets which door was open. lib/perception/careSensors.ts holds the wording
// and the once-per-period gates; lib/perception/frigateEvents.ts holds the away watch; this file only reads settings, subscribes and sends.
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { getHouseholdSettingValue } from "@/lib/settings";
import { subscribeHomeAssistantEntities, type HomeAssistantChange } from "@/lib/integrations/homeAssistant";
import { trigger as realTrigger } from "@/lib/notifications";
import { audienceBand } from "@/lib/audience";
import { careTick, initialCareState, observeSensor, type CareConfig, type CareNotice, type CarePerson, type CareState } from "@/lib/perception/careSensors";
import { createFrigateNotices } from "@/lib/perception/frigateEvents";
import { listCameras, pictureFrom } from "@/lib/perception/cameraSource";
import { createPostureCare } from "@/lib/perception/posture";
import { getStackClient } from "@/lib/stackEngine";
import type { PersonRow } from "@/types";

/** Settings are re-read on this beat, so an admin's change reaches the sensors without a restart. */
export const CARE_REFRESH_MS = 60_000;
/** How often a door still open or a stove still on is checked against its limit. */
export const CARE_TICK_MS = 30_000;
/** How often each fall-watch camera is looked at. */
export const POSTURE_LOOK_MS = 10_000;

/** How often each fall-watch camera is looked at right now, so a test can shorten the beat. */
export const postureLookMs = (): number => limitMs("MAIPAI_POSTURE_LOOK_MS", POSTURE_LOOK_MS);

/** One joint of one person in one frame, as the Stack reports it. */
interface Keypoint { x: number; y: number; confidence: number }
type Keypoints = Record<string, Keypoint>;

/** What one look at one camera gives back: the posture read and the joints of the first person in the frame. */
export interface PostureLook {
  posture: "upright" | "lying" | "unknown";
  keypoints: Keypoints;
}

/** Two joints closer than this between frames count as not moving. */
const STILL_MEAN_DISTANCE = 0.02;

const NIGHT_FROM_HOUR = 22;
const NIGHT_TO_HOUR = 6;
const STOVE_AFTER_MS = 30 * 60_000;
const DOOR_OPEN_AFTER_MS = 15 * 60_000;

export interface CareNoticeDeps {
  /** Registers the entity ids this module cares about and hands back the way to drop them. */
  subscribe: (owner: string, entityIds: readonly string[], callback: (change: HomeAssistantChange) => void) => () => void;
  /** Delivers one notice to one person. */
  send: (typeId: string, vars: Record<string, string>, opts: { recipientId?: string }) => Promise<void>;
  /** The clock every gate reads. */
  now: () => number;
  /** One picture from one camera, read for the joints of the people in it. Null when nothing could be seen. */
  look: (entityId: string) => Promise<PostureLook | null>;
}

/** Still means the joints present in both frames barely moved. With no previous frame there is nothing to compare, so nothing is still yet. */
function stillBetween(previous: Keypoints | null, current: Keypoints): boolean {
  if (!previous) return false;
  let total = 0;
  let counted = 0;
  for (const [name, point] of Object.entries(current)) {
    const other = previous[name];
    if (!other) continue;
    total += Math.hypot(point.x - other.x, point.y - other.y);
    counted++;
  }
  return counted > 0 && total / counted < STILL_MEAN_DISTANCE;
}

/** Takes one picture through the first adult owner, who must have added the camera, and reads the joints out of it. The picture is dropped after the call. */
async function lookThroughCamera(entityId: string): Promise<PostureLook | null> {
  const actor = activePeople().find((row) => row.role === "owner" && audienceBand(row) === "adult");
  if (!actor) return null;
  if (!listCameras().includes(entityId)) return null;
  const shot = await pictureFrom(actor, entityId);
  if (!shot.ok) return null;
  const form = new FormData();
  form.append("image", new Blob([shot.value.bytes], { type: "image/jpeg" }), "frame.jpg");
  const reply = await getStackClient().bodyKeypoints(form);
  const person = reply.data.people[0];
  if (!person) return null;
  return { posture: person.posture, keypoints: person.keypoints };
}

const defaultDeps: CareNoticeDeps = {
  subscribe: subscribeHomeAssistantEntities,
  send: async (typeId, vars, opts) => { await realTrigger(typeId, vars, opts); },
  now: () => Date.now(),
  look: lookThroughCamera,
};

/** Splits a comma-separated household key into trimmed, non-empty entries, keeping the order an admin typed. */
function listSetting(key: string): string[] {
  const raw = getHouseholdSettingValue(key);
  if (typeof raw !== "string") return [];
  return raw.split(",").map((entry) => entry.trim()).filter((entry) => entry.length > 0);
}

/** Every active person in the household, so a named id can be checked against a real profile. */
function activePeople(): PersonRow[] {
  return db.select().from(people).where(and(isNull(people.deletedAt))).all();
}

/** Who gets told: the ids an admin named that exist and are adults; with none named, the adult owners. Never a child, teen or guest.
 * The roster comes back narrowed to those people, so a name that resolves to nobody leaves nobody rather than falling back to the owners. */
function recipients(named: string[], rows: PersonRow[]): Array<{ id: string; adult: boolean; owner: boolean }> {
  const byId = new Map(rows.map((row) => [row.id, row]));
  if (named.length > 0) {
    return named.flatMap((id) => {
      const row = byId.get(id);
      return row && audienceBand(row) === "adult" ? [{ id, adult: true, owner: row.role === "owner" }] : [];
    });
  }
  return rows.filter((row) => row.role === "owner" && audienceBand(row) === "adult").map((row) => ({ id: row.id, adult: true, owner: true }));
}

/** The wait before a stove or an open door is told. An installer or a test may shorten it with the named environment variable; unset, it is the default. */
function limitMs(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function careConfig(named: string[], rows: PersonRow[]): CareConfig {
  return {
    enabled: true,
    turnedOnByAdultAdmin: true,
    carers: recipients(named, rows).map((r) => r.id),
    localHour: (at) => new Date(at).getHours(),
    nightFrom: NIGHT_FROM_HOUR,
    nightTo: NIGHT_TO_HOUR,
    stoveAfterMs: limitMs("MAIPAI_CARE_STOVE_AFTER_MS", STOVE_AFTER_MS),
    doorOpenAfterMs: limitMs("MAIPAI_CARE_DOOR_OPEN_AFTER_MS", DOOR_OPEN_AFTER_MS),
    throughQuietHours: false,
  };
}

function carePeople(rows: PersonRow[]): CarePerson[] {
  return rows.map((row) => ({ id: row.id, adult: audienceBand(row) === "adult", owner: row.role === "owner" }));
}

/** Sends every notice through the caller's send(), one failure never stopping the rest. */
async function deliver(deps: CareNoticeDeps, notices: Array<{ to: string; text: string }>, typeId: string): Promise<void> {
  for (const notice of notices) {
    try { await deps.send(typeId, { text: notice.text }, { recipientId: notice.to }); }
    catch (error) { console.error(`[care-notices] Could not send ${typeId}: ${(error as Error).message}`); }
  }
}

/** One fall watch per camera, held in memory with the joints of its last frame. Exported so a beat can be driven by hand. */
export function createPostureWatch(deps: CareNoticeDeps) {
  const watches = new Map<string, { care: ReturnType<typeof createPostureCare>; last: Keypoints | null }>();
  let looking = false;

  /** Looks at every listed camera once. Never two looks at once: a slow beat is skipped rather than queued. */
  const beat = async (): Promise<void> => {
    if (getHouseholdSettingValue("care.enabled") !== true || looking) return;
    const cameras = listSetting("care.posture_cameras");
    if (cameras.length === 0) return;
    looking = true;
    try {
      const chosen = recipients(listSetting("care.recipients"), activePeople()).map((r) => r.id);
      for (const entityId of cameras) {
        let watch = watches.get(entityId);
        if (!watch) {
          watch = { care: createPostureCare(() => ({ enabled: true, turnedOnByAdultAdmin: true, carers: chosen, deviceMaySeeAndHear: true })), last: null };
          watches.set(entityId, watch);
        }
        const shot = await deps.look(entityId);
        if (!shot) continue;
        const still = stillBetween(watch.last, shot.keypoints);
        watch.last = shot.keypoints;
        const at = deps.now();
        const words = [...watch.care.observe(shot.posture, still, at), ...watch.care.tick(at)];
        // No speaker to ask through yet, so the question only starts the wait and is not sent as a notice.
        if (words.some((word) => word.kind === "ask")) watch.care.asked(at);
        await deliver(deps, words.filter((word) => word.kind === "tell").map((word) => ({ to: word.to, text: word.text })), "house.care_sensor");
      }
      for (const entityId of [...watches.keys()]) if (!cameras.includes(entityId)) watches.delete(entityId);
    } catch (error) {
      console.error(`[care-notices] Could not look for a fall: ${(error as Error).message}`);
    } finally {
      looking = false;
    }
  };

  return { beat };
}

/** Start the watch. Returns the way to stop it: both timers cleared and the subscription dropped. */
export function startCareNotices(deps: CareNoticeDeps = defaultDeps): () => void {
  const state: CareState = initialCareState();
  const frigate = createFrigateNotices();
  let unsubscribe: (() => void) | null = null;
  let subscribedKey = "";

  /** Reads the household keys and resubscribes when the entity list changed. Does nothing while the switch is off. */
  const refresh = (): void => {
    const enabled = getHouseholdSettingValue("care.enabled") === true;
    if (!enabled) {
      unsubscribe?.();
      unsubscribe = null;
      subscribedKey = "";
      return;
    }
    const doors = listSetting("care.door_sensors");
    const stoves = listSetting("care.stove_sensors");
    const persons = listSetting("care.person_sensors");
    const awayWatch = getHouseholdSettingValue("care.away_watch") === true;
    const named = listSetting("care.recipients");
    const all = [...doors, ...stoves, ...persons];
    const key = JSON.stringify(all);
    if (key === subscribedKey) return;
    subscribedKey = key;
    unsubscribe?.();
    unsubscribe = null;
    if (all.length === 0) return;
    const callback = (change: HomeAssistantChange): void => {
      const rows = activePeople();
      const chosen = recipients(named, rows);
      const config = careConfig(chosen.map((r) => r.id), rows);
      const seen = carePeople(rows).filter((p) => chosen.some((r) => r.id === p.id));
      const at = Date.parse(change.at) || deps.now();
      const on = change.newState.state === "on";
      let notices: CareNotice[] = [];
      if (doors.includes(change.entityId)) {
        notices = observeSensor(state, { kind: on ? "door_opened" : "door_closed", sensorId: change.entityId, at }, config, seen).notices;
      } else if (stoves.includes(change.entityId)) {
        notices = observeSensor(state, { kind: on ? "stove_on" : "stove_off", sensorId: change.entityId, at }, config, seen).notices;
      } else if (persons.includes(change.entityId)) {
        const events = frigate.observe(
          { type: on ? "new" : "end", id: change.entityId, camera: change.entityId, label: "person", zones: ["home"] },
          { awayWatch, cameras: persons, recipients: chosen.map((r) => ({ id: r.id, adult: r.adult })) },
          deps.now(),
        );
        for (const event of events) void deliver(deps, [{ to: event.to, text: event.text }], "house.person_seen");
      }
      void deliver(deps, notices, "house.care_sensor");
    };
    unsubscribe = deps.subscribe("care-notices", all, callback);
  };

  refresh();
  const refreshTimer = setInterval(refresh, CARE_REFRESH_MS);
  const tickTimer = setInterval(() => {
    if (getHouseholdSettingValue("care.enabled") !== true) return;
    const rows = activePeople();
    const named = listSetting("care.recipients");
    const chosen = recipients(named, rows);
    const result = careTick(state, careConfig(chosen.map((r) => r.id), rows), carePeople(rows).filter((p) => chosen.some((r) => r.id === p.id)), deps.now());
    void deliver(deps, result.notices, "house.care_sensor");
  }, CARE_TICK_MS);
  refreshTimer.unref?.();
  tickTimer.unref?.();

  // PERCEPT-38: one watch per listed camera, looked at on its own beat.
  const posture = createPostureWatch(deps);
  const postureTimer = setInterval(() => { void posture.beat(); }, postureLookMs());
  postureTimer.unref?.();

  return () => {
    clearInterval(refreshTimer);
    clearInterval(tickTimer);
    clearInterval(postureTimer);
    unsubscribe?.();
    unsubscribe = null;
  };
}