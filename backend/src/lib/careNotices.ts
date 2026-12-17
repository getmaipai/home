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
import type { PersonRow } from "@/types";

/** Settings are re-read on this beat, so an admin's change reaches the sensors without a restart. */
export const CARE_REFRESH_MS = 60_000;
/** How often a door still open or a stove still on is checked against its limit. */
export const CARE_TICK_MS = 30_000;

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
}

const defaultDeps: CareNoticeDeps = {
  subscribe: subscribeHomeAssistantEntities,
  send: async (typeId, vars, opts) => { await realTrigger(typeId, vars, opts); },
  now: () => Date.now(),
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

function careConfig(named: string[], rows: PersonRow[]): CareConfig {
  return {
    enabled: true,
    turnedOnByAdultAdmin: true,
    carers: recipients(named, rows).map((r) => r.id),
    localHour: (at) => new Date(at).getHours(),
    nightFrom: NIGHT_FROM_HOUR,
    nightTo: NIGHT_TO_HOUR,
    stoveAfterMs: STOVE_AFTER_MS,
    doorOpenAfterMs: DOOR_OPEN_AFTER_MS,
    throughQuietHours: false,
  };
}

function carePeople(rows: PersonRow[]): CarePerson[] {
  return rows.map((row) => ({ id: row.id, adult: audienceBand(row) === "adult", owner: row.role === "owner" }));
}

/** Start the watch. Returns the way to stop it: both timers cleared and the subscription dropped. */
export function startCareNotices(deps: CareNoticeDeps = defaultDeps): () => void {
  const state: CareState = initialCareState();
  const frigate = createFrigateNotices();
  let unsubscribe: (() => void) | null = null;
  let subscribedKey = "";

  const deliver = async (notices: CareNotice[], typeId: string): Promise<void> => {
    for (const notice of notices) {
      try { await deps.send(typeId, { text: notice.text }, { recipientId: notice.to }); }
      catch (error) { console.error(`[care-notices] Could not send ${typeId}: ${(error as Error).message}`); }
    }
  };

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
        for (const event of events) void deliver([{ to: event.to, text: event.text, throughQuietHours: false }], "house.person_seen");
      }
      void deliver(notices, "house.care_sensor");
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
    void deliver(result.notices, "house.care_sensor");
  }, CARE_TICK_MS);
  refreshTimer.unref?.();
  tickTimer.unref?.();

  return () => {
    clearInterval(refreshTimer);
    clearInterval(tickTimer);
    unsubscribe?.();
    unsubscribe = null;
  };
}