// PERCEPT-37 (rule I15): a door opened at night, a door left open or a stove left on, reported by a sensor. Library only, nothing calls it yet.
// Holding notices in quiet hours is the caller's job; an admin's opt-in only marks a notice as allowed through. It never locks or switches anything.
// This is not a safety or medical device. There is no database, no network call, no logging and no notify path here; state lives in memory and dies with the instance.

/** How long a door must stay closed before opening it again counts as a new event worth telling about. */
const DOOR_REOPEN_MS = 10 * 60 * 1000;

/** One sensor report as the hardware sends it. The kind says what happened; the time says when. */
export interface SensorEvent {
  kind: "door_opened" | "door_closed" | "stove_on" | "stove_off";
  sensorId: string;
  at: number;
}

/** What the caller hands in: whether care sensing is on, who turned it on, whether consent stands, who to tell, and how to read the hour. */
export interface CareConfig {
  enabled: boolean;
  turnedOnByAdultAdmin: boolean;
  consent: { given: boolean; withdrawn: boolean };
  carers: string[];
  /** Turns a timestamp into the local hour of day, so night can be judged where the home is. */
  localHour: (at: number) => number;
  nightFrom: number;
  nightTo: number;
  stoveAfterMs: number;
  doorOpenAfterMs: number;
  /** An admin chose to let these sensor notices through quiet hours. */
  throughQuietHours: boolean;
}

export interface CareNotice {
  to: string;
  text: string;
  throughQuietHours: boolean;
}

/** A person the caller knows about: adults may be told, owners get notices when no carers are named. */
export interface CarePerson {
  id: string;
  adult: boolean;
  owner: boolean;
}

interface SensorState {
  /** When this sensor last reported, so an older report is dropped. */
  lastAt: number;
  /** When the door was opened or the stove went on; null when closed or off. */
  onSince: number | null;
  stove: boolean;
  closedSince: number | null;
  /** Which sentences this open or on period has already been told. */
  told: Set<string>;
}

/** Everything the library remembers between calls: one entry per sensor, nothing else. */
export interface CareState {
  sensors: Map<string, SensorState>;
}

/** Start with an empty memory. Nothing has been seen yet. */
export function initialCareState(): CareState {
  return { sensors: new Map() };
}

/** Who gets told: the named carers that are known adults; with no carers named, the adult owners. Unknown ids are dropped. */
export function careRecipients(config: CareConfig, people: CarePerson[]): string[] {
  const byId = new Map(people.map((p) => [p.id, p]));
  if (config.carers.length > 0) {
    return config.carers.filter((id) => byId.get(id)?.adult === true);
  }
  return people.filter((p) => p.owner && p.adult).map((p) => p.id);
}

/** Whether the hour falls inside the night window, wrapping past midnight when nightTo is earlier than nightFrom. */
function isNight(hour: number, config: CareConfig): boolean {
  if (config.nightFrom <= config.nightTo) return hour >= config.nightFrom && hour < config.nightTo;
  return hour >= config.nightFrom || hour < config.nightTo;
}

/** The fixed wording. Nothing else joins these sentences. */
export function careNoticeText(kind: "door_opened" | "door_left_open" | "stove_on"): string {
  if (kind === "door_opened") return "A door was opened at night.";
  if (kind === "door_left_open") return "A door has been left open.";
  return "A stove has been on for a long time.";
}

function isActive(config: CareConfig): boolean {
  return config.enabled && config.turnedOnByAdultAdmin && config.consent.given && !config.consent.withdrawn;
}

function tell(kind: "door_opened" | "door_left_open" | "stove_on", config: CareConfig, people: CarePerson[]): CareNotice[] {
  const text = careNoticeText(kind);
  return careRecipients(config, people).map((to) => ({ to, text, throughQuietHours: config.throughQuietHours }));
}

/** Take one sensor report. A repeated "open" or "on" changes nothing; a door is a new opening only after ten closed minutes. */
export function observeSensor(state: CareState, event: SensorEvent, config: CareConfig, people: CarePerson[]): { state: CareState; notices: CareNotice[] } {
  let s = state.sensors.get(event.sensorId);
  if (!s) {
    s = { lastAt: -Infinity, onSince: null, stove: false, closedSince: null, told: new Set() };
    state.sensors.set(event.sensorId, s);
  }
  if (event.at < s.lastAt) return { state, notices: [] };
  s.lastAt = event.at;

  if (event.kind === "door_closed" || event.kind === "stove_off") {
    if (s.onSince !== null) s.closedSince = event.at;
    s.onSince = null;
    if (event.kind === "stove_off") s.told.clear();
    return { state, notices: [] };
  }

  if (s.onSince !== null) return { state, notices: [] };
  s.onSince = event.at;
  s.stove = event.kind === "stove_on";
  if (s.stove) return { state, notices: [] };

  if (s.closedSince === null || event.at - s.closedSince >= DOOR_REOPEN_MS) s.told.clear();
  if (!isActive(config) || s.told.has("door_opened") || !isNight(config.localHour(event.at), config)) return { state, notices: [] };
  s.told.add("door_opened");
  return { state, notices: tell("door_opened", config, people) };
}

/** Called on a schedule: a door still open or a stove still on past its limit is told once. */
export function careTick(state: CareState, config: CareConfig, people: CarePerson[], now: number): { state: CareState; notices: CareNotice[] } {
  const notices: CareNotice[] = [];
  if (!isActive(config)) return { state, notices };
  for (const s of state.sensors.values()) {
    if (s.onSince === null) continue;
    const kind = s.stove ? "stove_on" : "door_left_open";
    if (s.told.has(kind) || now - s.onSince < (s.stove ? config.stoveAfterMs : config.doorOpenAfterMs)) continue;
    s.told.add(kind);
    notices.push(...tell(kind, config, people));
  }
  return { state, notices };
}
