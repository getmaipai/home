// CL-URGENT (continual-learning design, "Urgent events"): one bot-neutral door for cues, a confirming look, uneven thresholds, the calm line,
// a fixed-template notice at `immediate`, false-alarm feedback and the admin log. A bot sends a cue (a kind, a score, where it came from); Home decides.
// It never touches, locks or switches anything, never calls emergency services, never says a person is safe or hurt for certain, and learns nothing:
// an urgent event writes no fact, guess or routine (the one table it owns is the admin log). Behind the household switch `urgent.enabled`, default off.
import { and, desc, eq, ne } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { people, urgentContexts, urgentEvents } from "@/db/schema";
import { audienceBand, isAdultRole } from "@/lib/audience";
import { trigger } from "@/lib/notifications";
import { getHouseholdSettingValue } from "@/lib/settings";
import type { PersonRow } from "@/types";
import { interruptActivities } from "./activities";
import { KIND_RULES, URGENT_KINDS, noticeTypeId, type UrgentKind } from "./catalog";
import { allAdults, getKindConfig } from "./config";
import { dropPendingQuestions } from "./questions";
import { rankSalience } from "./salience";

let clock: () => number = () => Date.now();
export const __setUrgentClockForTests = (next: (() => number) | null) => { clock = next ?? (() => Date.now()); };
export const urgentEnabled = (): boolean => getHouseholdSettingValue("urgent.enabled") === true;

/** Look 0.3 costs nothing; the calm line 0.5 after a look; a notice 0.6 (0.5 with nobody else in the room). */
export const BASE = { look: 0.3, speak: 0.5, notify: 0.6, notifyAlone: 0.5 } as const;
export const CEILING = 0.8;
export const REPEAT_MS = 10 * 60_000;
const FOLLOW_UP = { repeatLineMs: 20_000, renotifyMs: 60_000 } as const;
const FALSE_ALARMS_PER_STEP = 3;
const EXPIRE_MS = 60 * 60_000;

/** What a sender may put in a cue: a kind, a score and where it came from. Nothing else is read, and nothing else is stored. */
export const CueSchema = z.object({
  kind: z.enum(URGENT_KINDS),
  score: z.number().min(0).max(1),
  at: z.number().int().positive().optional(),
  source: z.object({ type: z.enum(["camera", "microphone", "phone", "sensor_feed", "chat"]), id: z.string().min(1).max(100) }),
  subject_person_id: z.string().max(100).nullish(),
  area: z.string().max(80).optional(),
  look: z.object({ confirmed: z.boolean(), method: z.enum(["frames", "second_window", "sensor", "second_look", "still_check"]) }).optional(),
  scene: z.object({
    playback: z.boolean().optional(), adult_facing: z.boolean().optional(), adult_in_room: z.boolean().optional(),
    alone: z.boolean().optional(), home_empty: z.boolean().optional(),
  }).optional(),
});
export type UrgentCue = z.infer<typeof CueSchema>;

export interface UrgentAction { do: "attend" | "speak" | "notify"; at: number; line?: string; level?: string }
export interface UrgentOutcome {
  event_id: string | null;
  rank: 1;
  class: "urgent";
  state: "off" | "ignored" | "disabled" | "awaiting_look" | "active" | "resolved";
  reason?: string;
  actions: UrgentAction[];
  interrupted: string[];
  dropped_fields: string[];
  dropped_questions: string[];
}
const outcome = (state: UrgentOutcome["state"], extra: Partial<UrgentOutcome> = {}): UrgentOutcome =>
  ({ event_id: null, rank: 1, class: "urgent", state, actions: [], interrupted: [], dropped_fields: [], dropped_questions: [], ...extra });

type Evidence = {
  kind: UrgentKind;
  cue: { score: number; source_type: string; source_id: string; at: number };
  look: { confirmed: boolean; method: string } | null;
  threshold: { look: number; speak: number; notify: number; raise: number };
  present_roles: string[];
  scene: { adult_facing: boolean; adult_in_room: boolean; alone: boolean; home_empty: boolean };
  actions: UrgentAction[];
  recipients: string[];
  interrupted: string[];
  cues: number;
  due_at_ms: number | null;
  adult_near: boolean;
  repeated_line: boolean;
  renotified: boolean;
  answer: string | null;
  /** Home's own clock at the first and the latest cue; deadlines and expiry never use the sender's clock. */
  seen_at_ms: number;
  last_seen_ms: number;
  due_armed: boolean;
};

const personOf = (id: string | null | undefined): PersonRow | undefined =>
  id ? (db.select().from(people).where(eq(people.id, id)).get() as PersonRow | undefined) : undefined;
const bandOf = (person: PersonRow | undefined) => (person ? audienceBand(person) : "child"); // unsure age counts as a child
const daypart = (at: number) => ["night", "morning", "afternoon", "evening"][Math.floor(new Date(at).getHours() / 6)]!;
const contextKey = (kind: UrgentKind, band: string, at: number) => `${kind}|${band}|${daypart(at)}`;

/** The notify threshold in force: 0.6 (0.5 alone), plus 0.1 for each three false alarms in this context and an adult's own raise, never above 0.8. */
export function thresholdsFor(kind: UrgentKind, key: string, alone: boolean): Evidence["threshold"] {
  const marks = db.select().from(urgentContexts).where(eq(urgentContexts.contextKey, key)).get()?.falseAlarms ?? 0;
  const raise = Math.round(Math.floor(marks / FALSE_ALARMS_PER_STEP) * 1000 * 0.1) / 1000 + getKindConfig(kind).thresholdRaise;
  const cap = (value: number) => Math.min(CEILING, Math.round((value + raise) * 1000) / 1000);
  return { look: BASE.look, speak: cap(BASE.speak), notify: cap(alone ? BASE.notifyAlone : BASE.notify), raise };
}

function recipientsFor(kind: UrgentKind, subjectId: string | null | undefined): PersonRow[] {
  const all = allAdults();
  const named = getKindConfig(kind).recipients;
  const pool = named ? all.filter((p) => named.includes(p.id)) : all;
  const others = pool.filter((p) => p.id !== subjectId);
  return others.length > 0 ? others : all.filter((p) => p.id !== subjectId).length > 0 ? all.filter((p) => p.id !== subjectId) : pool;
}

async function notify(row: typeof urgentEvents.$inferSelect, ev: Evidence, at: number, tag: string): Promise<UrgentAction> {
  const kind = row.kind as UrgentKind;
  const level = getKindConfig(kind).level;
  const typeId = noticeTypeId(kind, level);
  const who = personOf(row.subjectPersonId)?.displayName ?? "Someone";
  const recipients = recipientsFor(kind, row.subjectPersonId);
  for (const person of recipients) {
    await trigger(typeId, { who, area: row.area || "the home" }, { recipientId: person.id, repeatKey: `${row.id}:${tag}`, subjectPersonId: row.subjectPersonId ?? undefined });
  }
  ev.recipients = [...new Set([...ev.recipients, ...recipients.map((p) => p.id)])];
  const action: UrgentAction = { do: "notify", at: clock(), level };
  ev.actions.push(action);
  db.update(urgentEvents).set({ notifyCount: row.notifyCount + 1, lastNotifyAtMs: at }).where(eq(urgentEvents.id, row.id)).run();
  row.notifyCount += 1; row.lastNotifyAtMs = at;
  return action;
}

const save = (row: typeof urgentEvents.$inferSelect, ev: Evidence, state?: string) => {
  const next = state ?? row.state;
  db.update(urgentEvents).set({ evidence: JSON.stringify(ev), state: next, updatedAt: new Date().toISOString(), lastCueAtMs: row.lastCueAtMs }).where(eq(urgentEvents.id, row.id)).run();
  row.state = next;
};

export async function handleUrgentCue(raw: unknown, _ctx: { deviceId?: string | null } = {}): Promise<UrgentOutcome> {
  const parsed = CueSchema.parse(raw);
  const known = new Set(["kind", "score", "at", "source", "subject_person_id", "area", "look", "scene"]);
  const dropped = Object.keys(raw as object).filter((k) => !known.has(k));
  if (!urgentEnabled()) return outcome("off", { dropped_fields: dropped, reason: "The urgent tier is switched off (urgent.enabled)." });
  const kind = parsed.kind as UrgentKind;
  rankSalience({ urgentKind: kind });
  const scene = parsed.scene ?? {};
  // A scene on a screen in playback is no cue at all: no look, no event, no notice.
  if (scene.playback) return outcome("ignored", { dropped_fields: dropped, reason: "playback" });
  const config = getKindConfig(kind);
  if (!config.enabled) return outcome("disabled", { dropped_fields: dropped, reason: "An adult turned this kind off." });
  const now = clock();
  const t = parsed.at ?? now;
  const rule = KIND_RULES[kind];
  const subject = personOf(parsed.subject_person_id);
  const band = bandOf(subject);
  const key = contextKey(kind, band, t);
  const alone = scene.alone === true;
  const threshold = thresholdsFor(kind, key, alone);
  if (parsed.score < threshold.look) return outcome("ignored", { dropped_fields: dropped, reason: "below_look" });

  const interrupted = interruptActivities();
  const droppedQuestions = dropPendingQuestions();
  const actions: UrgentAction[] = [{ do: "attend", at: now }];

  let row = db.select().from(urgentEvents)
    .where(and(eq(urgentEvents.kind, kind), ne(urgentEvents.state, "resolved"))).orderBy(desc(urgentEvents.lastCueAtMs)).all()
    .find((r) => r.subjectPersonId === (parsed.subject_person_id ?? null) && t - r.lastCueAtMs <= REPEAT_MS && t >= r.firstCueAtMs - REPEAT_MS);
  let ev: Evidence;
  if (!row) {
    const stamp = new Date().toISOString();
    ev = {
      kind, cue: { score: parsed.score, source_type: parsed.source.type, source_id: parsed.source.id, at: t },
      look: parsed.look ?? null, threshold,
      present_roles: [subject ? band : null, scene.adult_in_room ? "adult" : null].filter((r): r is string => r !== null),
      scene: { adult_facing: scene.adult_facing === true, adult_in_room: scene.adult_in_room === true, alone, home_empty: scene.home_empty === true },
      actions: [], recipients: [], interrupted, cues: 1, due_at_ms: null, adult_near: scene.adult_in_room === true, repeated_line: false, renotified: false, answer: null, seen_at_ms: now, last_seen_ms: now, due_armed: false,
    };
    row = { id: `urgent-${crypto.randomUUID()}`, kind, state: "awaiting_look", subjectPersonId: parsed.subject_person_id ?? null, deviceId: _ctx.deviceId ?? null, area: parsed.area ?? "",
      contextKey: key, evidence: JSON.stringify(ev), notifyCount: 0, lastNotifyAtMs: null, firstCueAtMs: t, lastCueAtMs: t, falseAlarmAt: null, createdAt: stamp, updatedAt: stamp };
    db.insert(urgentEvents).values(row).run();
  } else {
    ev = JSON.parse(row.evidence) as Evidence;
    ev.last_seen_ms = now;
    ev.cues += 1; ev.cue.score = Math.max(ev.cue.score, parsed.score); ev.threshold = threshold;
    if (parsed.look) ev.look = parsed.look;
    row.lastCueAtMs = Math.max(row.lastCueAtMs, t);
    ev.interrupted = [...new Set([...ev.interrupted, ...interrupted])];
  }
  const scoreNow = Math.max(parsed.score, ev.cue.score);
  const finish = (state: UrgentOutcome["state"]): UrgentOutcome => {
    ev.actions.push(...actions.filter((a) => !ev.actions.includes(a)));
    save(row!, ev, state);
    return outcome(state, { event_id: row!.id, actions, interrupted, dropped_fields: dropped, dropped_questions: droppedQuestions });
  };

  // The confirming look: the turn toward is itself the look. Without a confirmation the cue waits; a look that found nothing ends it, logged.
  const look = parsed.look ?? ev.look;
  if (rule.needsLook && look?.confirmed !== true) {
    return finish(look?.confirmed === false ? "resolved" : "awaiting_look");
  }
  // An adult facing the child drops the response to a look.
  if (kind === "child_danger" && scene.adult_facing) { ev.scene.adult_facing = true; return finish("active"); }

  const spokenBefore = ev.actions.some((a) => a.do === "speak");
  if (rule.line && !spokenBefore && scoreNow >= threshold.speak) {
    actions.push({ do: "speak", at: now, line: rule.line(subject?.displayName ?? null) });
  }
  if (rule.notify === "now") {
    const coolingDown = row.lastNotifyAtMs !== null && now - row.lastNotifyAtMs < REPEAT_MS;
    if (scoreNow >= threshold.notify && !coolingDown) {
      const tag = `n${row.notifyCount}`;
      actions.push(await notify(row, ev, now, tag));
    }
  } else if (!ev.due_armed && scoreNow >= threshold.notify) {
    ev.due_armed = true;
    ev.due_at_ms = now + rule.notify.afterMs;
  }
  return finish("active");
}

/** Time passes: a fall unanswered for 15 s, a crying child with no adult for 30 s, a repeated line after 20 s and a second notice at 60 s. */
export async function tickUrgent(now: number = clock()): Promise<{ event_id: string; actions: UrgentAction[] }[]> {
  if (!urgentEnabled()) return [];
  const out: { event_id: string; actions: UrgentAction[] }[] = [];
  for (const row of db.select().from(urgentEvents).where(ne(urgentEvents.state, "resolved")).all()) {
    if (row.state === "awaiting_look") continue;
    const ev = JSON.parse(row.evidence) as Evidence;
    const kind = row.kind as UrgentKind;
    const actions: UrgentAction[] = [];
    // An event nobody has cued for an hour is over.
    if (now - ev.last_seen_ms > EXPIRE_MS) { save(row, ev, "resolved"); continue; }
    if (ev.due_at_ms !== null && now >= ev.due_at_ms) {
      ev.due_at_ms = null;
      if (kind === "crying" && ev.adult_near) { save(row, ev, "resolved"); continue; }
      if (row.lastNotifyAtMs === null || now - row.lastNotifyAtMs >= REPEAT_MS) actions.push(await notify(row, ev, now, "due"));
      else save(row, ev);
    }
    if (kind === "child_danger" && !ev.adult_near && !ev.scene.adult_facing) {
      if (!ev.repeated_line && now - ev.seen_at_ms >= FOLLOW_UP.repeatLineMs) {
        ev.repeated_line = true;
        const who = personOf(row.subjectPersonId)?.displayName ?? null;
        actions.push({ do: "speak", at: now, line: KIND_RULES.child_danger.line!(who) });
      }
      if (!ev.renotified && now - ev.seen_at_ms >= FOLLOW_UP.renotifyMs) {
        ev.renotified = true;
        actions.push(await notify(row, ev, now, "followup"));
      }
    }
    if (actions.length > 0) { ev.actions.push(...actions.filter((a) => !ev.actions.includes(a))); save(row, ev); out.push({ event_id: row.id, actions }); }
  }
  return out;
}

/** A fall's answer: "yes" ends it, "no" notifies at once, silence changes nothing (the 15 s timer does the rest). */
/** Who is touching an event: an adult may, and so may the device that sent the cue. Any other device may not clear someone else's alert. */
export interface Toucher { deviceId: string | null; adult: boolean }
const mayTouch = (row: { deviceId: string | null }, by?: Toucher) => !by || by.adult || (by.deviceId !== null && by.deviceId === row.deviceId);

export async function answerUrgent(eventId: string, answer: "yes" | "no" | "none", by?: Toucher): Promise<UrgentOutcome | null | "refused"> {
  const row = db.select().from(urgentEvents).where(eq(urgentEvents.id, eventId)).get();
  if (!row) return null;
  if (!mayTouch(row, by)) return "refused";
  const ev = JSON.parse(row.evidence) as Evidence;
  ev.answer = answer;
  const actions: UrgentAction[] = [];
  if (answer === "yes") { ev.due_at_ms = null; save(row, ev, "resolved"); return outcome("resolved", { event_id: row.id }); }
  if (answer === "no" && row.kind === "fall") { ev.due_at_ms = null; actions.push(await notify(row, ev, clock(), "answered_no")); }
  save(row, ev);
  return outcome("active", { event_id: row.id, actions });
}

/** An adult arrived: a crying child no longer needs a notice, and a child with something dangerous is no longer alone with it. */
export function adultArrived(eventId: string, by?: Toucher): boolean | "refused" {
  const row = db.select().from(urgentEvents).where(eq(urgentEvents.id, eventId)).get();
  if (!row) return false;
  if (!mayTouch(row, by)) return "refused";
  const ev = JSON.parse(row.evidence) as Evidence;
  ev.adult_near = true;
  if (row.kind === "crying") ev.due_at_ms = null;
  save(row, ev, row.kind === "crying" || row.kind === "child_danger" ? "resolved" : row.state);
  return true;
}

/** "False alarm" on a notice: the context (kind, age band, part of the day) counts one more; each three raise its thresholds by 0.1, to 0.8. */
export function markFalseAlarm(eventId: string): boolean {
  const row = db.select().from(urgentEvents).where(eq(urgentEvents.id, eventId)).get();
  if (!row) return false;
  if (row.falseAlarmAt) return true;
  const stamp = new Date().toISOString();
  const current = db.select().from(urgentContexts).where(eq(urgentContexts.contextKey, row.contextKey)).get();
  db.insert(urgentContexts).values({ contextKey: row.contextKey, falseAlarms: (current?.falseAlarms ?? 0) + 1, updatedAt: stamp })
    .onConflictDoUpdate({ target: urgentContexts.contextKey, set: { falseAlarms: (current?.falseAlarms ?? 0) + 1, updatedAt: stamp } }).run();
  const ev = JSON.parse(row.evidence) as Evidence & { false_alarm?: string };
  ev.false_alarm = stamp;
  db.update(urgentEvents).set({ falseAlarmAt: stamp, state: "resolved", evidence: JSON.stringify(ev), updatedAt: stamp }).where(eq(urgentEvents.id, eventId)).run();
  return true;
}

/** The admin log: newest first. Words and numbers only. */
export function listUrgentEvents(limit = 100) {
  return db.select().from(urgentEvents).orderBy(desc(urgentEvents.lastCueAtMs)).limit(limit).all()
    .map((r) => ({ id: r.id, kind: r.kind, state: r.state, subject_person_id: r.subjectPersonId, area: r.area, at: r.firstCueAtMs, false_alarm_at: r.falseAlarmAt, evidence: JSON.parse(r.evidence) as Evidence }));
}

export const isAdultPerson = (p: PersonRow) => isAdultRole(p.role) && audienceBand(p) === "adult";
