// Activity and screen-text observations (continual-learning design section 4 and section 6, phase 5). A sensor of any kind (a robot, a fixed
// camera, a phone) reports "this person is holding and moving a game controller"; Home keeps a session in RAM, writes evidence through the
// one evidence writer, and runs the curiosity loop. Two new observation kinds feed the writer:
//   activity     modality vision_activity: an activity event after 10 minutes, a hobby after 3 sessions of 10 minutes on 3 days in 30
//   screen_text  modality vision_text: a title read off a screen that was classified "media" first; a private screen is never read
// Nothing here stores a picture, a transcript or screen text other than the one title of a media screen. Off until `learning.enabled` and
// `learning.curiosity` are on.
import { learnedRows, learningOn, recordEvidence } from "./evidenceWriter";
import { curiosityDeps, curiosityOn, findOut, glance, intrusionOf, isAdultPerson, pickCheck, scoreCheck, GLANCES_PER_SESSION, GLANCE_GAP_S, type Moment, type Scored } from "./curiosity";
import type { IdentityLevel } from "./types";

export const ACTIVITIES = {
  game_controller: { event: "Played video games.", hobby: "Plays video games.", subject: "video game" },
} as const;
export type ActivityKind = keyof typeof ACTIVITIES;

/** Held for at least this long, the belief earns a glance. Under it (a controller moved off the couch) nothing is noted at all. */
export const HOLD_MIN_S = 60;
/** Ten minutes of the activity earns an event, and counts as one hobby session. */
export const EVENT_MIN_S = 600;
/** No sign of the activity for this long ends the session. */
export const SESSION_GAP_S = 90;
export const SCREEN_GAIN = 0.6;
export const GLANCE_FEASIBILITY = 0.9;

export interface ActivityObservation {
  /** The bound person. Null (a poster, a stranger) writes nothing. */
  personId: string | null;
  activity: ActivityKind;
  score: number;
  identity: IdentityLevel;
  /** The gate's verdict: only a live person. A person on a screen or a photo is playback and writes nothing. */
  live: boolean;
  encounterId: string;
  deviceId?: string | null;
  at: string;
  sourceId: string;
  moment?: Moment;
}

interface Session {
  id: string; personId: string; activity: ActivityKind; startMs: number; lastMs: number; encounter: string; deviceId: string | null; identity: IdentityLevel; score: number;
  glances: number; lastGlanceMs: number | null; private: boolean; gist: string | null; title: string | null; titleScore: number; genre: string | null; thingId: string | null;
  started: boolean; milestones: number; hobbyId: string | null; searched: boolean;
}
const sessions = new Map<string, Session>();
export function resetActivitySessions(): void { sessions.clear(); }

export interface ObserveResult {
  ignored?: string;
  heldSeconds: number;
  /** What the loop did in this call, in order, for the caller and for tests. */
  did: string[];
  /** A labeled gist of a private screen. Never stored and never spoken; the discretion gate decides whether any gist is ever mentioned. */
  gist?: string | null;
}

const ev = (s: Session, over: Record<string, unknown>) => ({ source_person_id: s.personId, encounter_id: s.encounter, device_id: s.deviceId, identity_level: s.identity, ...over });

/** The scored checks for the open question "what is on the screen?" at this moment. */
export function screenQuestionChecks(s: { glances: number; lastGlanceMs: number | null; private: boolean; title: string | null; deviceId: string | null }, nowMs: number, moment: Moment): Scored[] {
  const intrusion = intrusionOf(moment);
  const waited = s.lastGlanceMs === null || (nowMs - s.lastGlanceMs) / 1000 >= GLANCE_GAP_S;
  const feasible = !s.private && !s.title && s.glances < GLANCES_PER_SESSION && waited && curiosityDeps().screenSource(s.deviceId) !== null;
  const glanceFeasibility = feasible ? GLANCE_FEASIBILITY : 0;
  return [
    { check: "glance", gain: SCREEN_GAIN, feasibility: glanceFeasibility, intrusion, score: scoreCheck(SCREEN_GAIN, glanceFeasibility, intrusion) },
    { check: "wait", gain: 0, feasibility: 1, intrusion: 0, score: 0 },
  ];
}

function sessionFor(o: ActivityObservation, nowMs: number): Session {
  const key = `${o.personId}|${o.activity}`;
  let s = sessions.get(key);
  if (s && (nowMs - s.lastMs) / 1000 > SESSION_GAP_S) { sessions.delete(key); s = undefined; }
  if (!s) {
    s = { id: `act-${o.encounterId}-${nowMs}`, personId: o.personId!, activity: o.activity, startMs: nowMs, lastMs: nowMs, encounter: o.encounterId, deviceId: o.deviceId ?? null, identity: o.identity, score: o.score, glances: 0, lastGlanceMs: null, private: false, gist: null, title: null, titleScore: 0, genre: null, thingId: null, started: false, milestones: 0, hobbyId: null, searched: false };
    sessions.set(key, s);
  }
  s.lastMs = Math.max(s.lastMs, nowMs); s.score = o.score; s.identity = o.identity; s.deviceId = o.deviceId ?? s.deviceId;
  return s;
}

const confirmedHobby = (personId: string, text: string) => learnedRows(personId, "hobby").find((r) => r.text === text && r.row.beliefStatus === "confirmed") ?? null;

/** Write the activity's evidence for the time held so far, once per milestone. */
function writeActivityEvidence(s: Session, at: string): void {
  const a = ACTIVITIES[s.activity];
  const base = { modality: "vision_activity" as const, kind: "observation" as const, score: s.score };
  if (!s.started) {
    s.started = true;
    recordEvidence({ personId: s.personId, factType: "activity_event", value: a.event, now: at, evidence: ev(s, { ...base, source_id: `${s.id}:held`, duration_s: HOLD_MIN_S, source_ref: s.id }) as never });
  }
  const m = Math.floor((s.lastMs - s.startMs) / 1000 / EVENT_MIN_S);
  while (s.milestones < m) {
    s.milestones += 1;
    const id = `${s.id}:m${s.milestones}`;
    recordEvidence({ personId: s.personId, factType: "activity_event", value: a.event, now: at, evidence: ev(s, { ...base, source_id: id, duration_s: EVENT_MIN_S, source_ref: s.id }) as never });
    if (s.title) recordEvidence({ personId: s.personId, factType: "activity_event", value: `Played ${s.title}.`, now: at, evidence: ev(s, { ...base, source_id: id, duration_s: EVENT_MIN_S, source_ref: s.id }) as never });
    const h = recordEvidence({ personId: s.personId, factType: "hobby", value: a.hobby, now: at, evidence: ev(s, { ...base, source_id: id, duration_s: EVENT_MIN_S, source_ref: s.id }) as never });
    s.hobbyId = h.recordId ?? s.hobbyId;
  }
}

/** A title read off a screen that was classified "media". Written as `vision_text` (a detail needs two modalities, so it stays a guess until
 * a lookup or ten minutes of activity corroborates it). With the hobby already confirmed, the schema fast path lets one clean reading
 * confirm it, citing the hobby as the premise it rests on. */
function writeTitle(s: Session, title: { text: string; score: number }, at: string, did: string[]): void {
  s.title = title.text; s.titleScore = title.score;
  const a = ACTIVITIES[s.activity];
  const claim = `Played ${title.text}.`;
  recordEvidence({ personId: s.personId, factType: "activity_event", value: claim, now: at, evidence: ev(s, { source_id: `${s.id}:title:${s.glances}`, kind: "observation", modality: "vision_text", score: title.score, source_ref: s.id }) as never });
  recordEvidence({ personId: s.personId, factType: "hobby", value: a.hobby, now: at, evidence: ev(s, { source_id: `${s.id}:title:${s.glances}`, kind: "observation", modality: "vision_text", score: title.score, duration_s: 0, source_ref: s.id }) as never });
  did.push(`title:${title.text}`);
  const premise = confirmedHobby(s.personId, a.hobby);
  if (premise) {
    recordEvidence({ personId: s.personId, factType: "activity_event", value: claim, now: at, derivedFrom: [premise.row.id], evidence: ev(s, { source_id: `${s.id}:schema`, kind: "inference", modality: null, source_ref: premise.row.id }) as never });
    did.push("schema");
  }
}

async function lookItUp(s: Session, at: string, did: string[]): Promise<void> {
  if (!s.title || s.searched) return;
  s.searched = true;
  const found = await findOut({ personId: s.personId, title: s.title, screen: "media", now: at });
  if (!found.done) { did.push(`unknown:${found.reason}`); s.searched = found.reason === "budget" ? false : true; return; }
  s.genre = found.genre; s.thingId = found.thingId;
  did.push(found.source === "local" ? "local" : `lookup:${found.query}`);
  if (found.source === "lookup") {
    recordEvidence({ personId: s.personId, factType: "activity_event", value: `Played ${s.title}.`, now: at, evidence: ev(s, { source_id: `${s.id}:lookup`, kind: "lookup", modality: "web_text", source_ref: found.thingId ?? `lookup-${s.id}` }) as never });
  }
}

/** One glance, if the scored check says so. */
async function curiosityStep(s: Session, nowMs: number, at: string, moment: Moment, did: string[]): Promise<void> {
  if (!curiosityOn() || !isAdultPerson(s.personId)) return;
  // A lookup that waited on its budget gets another try.
  if (s.title && !s.searched) await lookItUp(s, at, did);
  const chosen = pickCheck(screenQuestionChecks(s, nowMs, moment));
  if (!chosen || chosen.check !== "glance") return;
  s.glances += 1; s.lastGlanceMs = nowMs;
  const g = await glance(s.id, s.deviceId, at);
  did.push(`glance:${g?.verdict ?? "none"}`);
  if (!g) return;
  // A private screen: nothing read or kept, no second glance, no lookup. Only a label of what kind of screen it was.
  if (g.verdict !== "media") { s.private = true; s.gist = "a private screen"; return; }
  if (g.title && g.title.score >= 0.8) { writeTitle(s, g.title, at, did); await lookItUp(s, at, did); }
}

/** The sensor's report: this person is holding and moving the controller right now. Call it on every sample; it keeps the session. */
export async function observeActivity(o: ActivityObservation): Promise<ObserveResult> {
  const idle = (ignored: string): ObserveResult => ({ ignored, heldSeconds: 0, did: [] });
  try {
    if (!learningOn()) return idle("learning is off");
    if (!o.personId) return idle("nobody is bound to this sighting");
    if (!o.live) return idle("not a live person");
    if (o.identity !== "two_signal") return idle("identity is not sure enough");
    if (!isAdultPerson(o.personId)) return idle("told facts only for children and guests");
    const nowMs = Date.parse(o.at);
    const s = sessionFor(o, nowMs);
    const held = Math.floor((s.lastMs - s.startMs) / 1000);
    const did: string[] = [];
    if (held < HOLD_MIN_S) return { heldSeconds: held, did };
    writeActivityEvidence(s, o.at);
    await curiosityStep(s, nowMs, o.at, o.moment ?? "idle", did);
    return { heldSeconds: held, did, gist: s.gist };
  } catch { return { heldSeconds: 0, did: [], ignored: "error" }; /* learning never blocks anything */ }
}

/** A screen read pushed by a sensor on its own (not asked for by a glance): sorted first, read only when media, then the same path. */
export async function observeScreenText(input: { personId: string; picture: Uint8Array; at: string }): Promise<{ verdict: string; title: string | null }> {
  if (!learningOn() || !curiosityOn() || !isAdultPerson(input.personId)) return { verdict: "ignored", title: null };
  const s = [...sessions.values()].find((x) => x.personId === input.personId && Date.parse(input.at) - x.lastMs <= SESSION_GAP_S * 1000);
  const { lookAtScreen } = await import("@/lib/perception/privateScreen");
  const d = curiosityDeps();
  let lines: Array<{ text: string; score?: number }> = [];
  const look = await lookAtScreen(input.picture, { classify: (p) => d.classify(p), readText: async (p) => { const r = await d.readText(p); lines = r.lines; return { lines: r.lines.map((l) => ({ text: l.text })), language: r.language }; } });
  if (look.screen !== "media") { if (s) { s.private = true; s.gist = "a private screen"; } return { verdict: look.screen, title: null }; }
  const { titleFrom } = await import("./curiosity");
  const t = titleFrom(lines);
  if (!s || !t || t.score < 0.8) return { verdict: "media", title: null };
  const did: string[] = [];
  writeTitle(s, t, input.at, did);
  await lookItUp(s, input.at, did);
  return { verdict: "media", title: t.text };
}

/** "Do you know what I'm playing?" The person asked, so the answer may use what was looked up. Null when nothing is known. */
export function whatAmIPlaying(personId: string, nowMs: number): { say: string; title: string } | null {
  const s = [...sessions.values()].find((x) => x.personId === personId && nowMs - x.lastMs <= 30 * 60_000 && x.title);
  if (!s || !s.title) return null;
  return { title: s.title, say: s.genre ? `${s.title}. I looked it up, it's a ${s.genre}.` : `${s.title}.` };
}

export const activitySession = (personId: string): { title: string | null; glances: number; private: boolean; thingId: string | null } | null => {
  const s = [...sessions.values()].find((x) => x.personId === personId);
  return s ? { title: s.title, glances: s.glances, private: s.private, thingId: s.thingId } : null;
};
