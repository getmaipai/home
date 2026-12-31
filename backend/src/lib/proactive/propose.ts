// PROACT-02: the one door for a source that wants a robot to speak first. `propose` gathers the scene, asks `decide`,
// and acts on the answer: say now (wake cue, look, then the line), wait, show on screens only, ask first, or drop.
// `said` is written to the ledger from the robot's own answer, never when the command is sent. Spoken lines go live
// only (never replayed after a reconnect). Logs carry the action, the reason code and the tier; never the words.
import { decide, type Decision, type Item } from "@/lib/proactive/governor";
import { ownerOf, sceneInputFor, settingsInputFor } from "@/lib/proactive/inputs";
import { acknowledge, householdLedgerFor, lastIntent, lastLowTierSaidAt, ledgerFor, precursorHistory, recentOpeners, recordMissed, recordSaid } from "@/lib/proactive/ledger";
import { LOOK_BACK_WAIT_MS, pickPrecursor, type PrecursorKind } from "@/lib/proactive/precursor";
import { noteSaid, ringFor } from "@/lib/phrasingRing";
import { openerOf, pickIntent, safetyLine, writeLine, type Intent, type Writer } from "@/lib/proactive/phrasing";
import { listRobotsPairedUnderPerson, sendEphemeralDeviceCommand, sendEphemeralDeviceCommandForAck, type CommandAckResult } from "@/lib/deviceCommands";
import { noteUnprompted } from "@/lib/unpromptedBudget";
import { robotQuiet } from "@/lib/robotQuiet";
import { isChildBand } from "@/lib/audience";
import { inMeetingNow } from "@/lib/calendarBusy";

export interface Proposal {
  deviceId: string;
  item: Item;
  /** Short noun for the "What it told you today" page, never the spoken words. */
  label: string;
  /** The plain fact line (also the `direct` line). */
  plain: string;
  /** Facts the companion may put in its own words. */
  facts?: Record<string, string | number | boolean>;
  /** A fixed, reviewed line for a child band. Without it a child band hears the plain line. */
  childLine?: string;
  /** What kind of notice this is (spec `card_kind`), so a robot with a screen can title its card. */
  cardKind?: "weather_alert" | "alert" | "notice";
  /** The content word that must sit mid-sentence in a short line (tier 3 and up). */
  key?: string;
  /** Event name for the tier 1 bank slot. */
  what?: string;
  /** The caller already wrote the line (a notice composed from its facts): say it as it is, no second rewrite, no precursor. */
  verbatim?: boolean;
  /** Send the line flagged urgent to the robot (a body may speak louder); tier 1 always is. */
  urgent?: boolean;
}
export interface Deps { now?: number; writer?: Writer; sleep?: (ms: number) => Promise<void>; ackTimeoutMs?: number }
export interface Outcome { decision: Decision; sent: boolean; said: boolean }

export const WAKE_SETTLE_MS = 2500;
let testSleep: ((ms: number) => Promise<void>) | null = null;
/** Tests that go through a source (notices, greetings) skip the wake settle and look-back waits. */
export function __setProposeSleepForTests(fn: ((ms: number) => Promise<void>) | null): void { testSleep = fn; }
const stats = { say: 0, wait: 0, screen: 0, offer: 0, gesture: 0, drop: 0 };
export function proactiveCounts(): Readonly<typeof stats> { return stats; }
export function __resetProactiveCountsForTests(): void { for (const key of Object.keys(stats) as (keyof typeof stats)[]) stats[key] = 0; }

async function defaultWriter(deviceId: string, band: "adult" | "teen" | "child"): Promise<Writer> {
  const [{ robotCompanionOf, robotControlsOf }, { DEFAULT_PERSONA, adaptPersonaToBand, composePersonaPrompt, resolvePersona }, { complete }] = await Promise.all([import("@/lib/robotCompanion"), import("@/lib/persona"), import("@/lib/llm")]);
  const persona = robotCompanionOf(deviceId);
  const companion = persona ? resolvePersona(persona.id) : DEFAULT_PERSONA;
  const system = composePersonaPrompt(adaptPersonaToBand(companion, robotControlsOf(deviceId)), "spoken");
  void band;
  return async (guide, facts) => {
    const result = await complete("chat", [{ role: "system", content: `${system}\n${guide}` }, { role: "user", content: facts }], { max_tokens: 120 });
    return result.ok && result.value.model !== "stub" ? result.value.text : "";
  };
}

export async function propose(p: Proposal, deps: Deps = {}): Promise<Outcome> {
  const now = deps.now ?? Date.now();
  const owner = ownerOf(p.deviceId);
  const done = (decision: Decision, sent = false, said = false): Outcome => { stats[decision.action]++; console.info(`[proactive] ${decision.action} ${decision.reason} tier=${decision.tier}`); return { decision, sent, said }; };
  if (!owner) return done({ action: "drop", reason: "no_owner", tier: 5, wake: "none", duck: false, band: "adult", telling: "first", everyRobot: false });
  // RING-01: the ring is keyed by person and companion, so a proactive line and the replies that follow it share one memory.
  const companionId = (await import("@/lib/robotCompanion")).robotCompanionOf(p.deviceId)?.id ?? null;
  const scene = sceneInputFor(p.deviceId, owner, now, lastLowTierSaidAt(p.deviceId));
  const settings = settingsInputFor(p.deviceId, owner, now);
  const ledger = (p.item.source.startsWith("weather.extreme") || ["safety.alarm", "safety.stove"].includes(p.item.source)) ? ledgerFor(p.deviceId, p.item.fingerprint, now) : householdLedgerFor(p.item.fingerprint, now);
  const decision = decide(p.item, scene, ledger, settings);
  if (decision.action !== "say") return done(decision);
  // Ambient and social words wait while the person is in a calendar meeting; safety, timers and time-bound items do not.
  if (decision.tier >= 3 && await inMeetingNow(owner.id, now)) return done({ ...decision, action: "wait", reason: "calendar_busy" });
  // Told to be quiet: only the safety tier speaks.
  if (decision.tier !== 1 && robotQuiet(p.deviceId, now)) return done({ ...decision, action: "wait", reason: "robot_quiet" });

  // The words: a fixed reviewed line (tier 1 or a child band) or the companion's own, with an intent and the last 8 openers.
  let text = p.plain; let intent: Intent = "direct"; let precursor: PrecursorKind = "none"; let bodyCue = false;
  if (decision.tier === 1) text = isChildBand(decision.band) && p.childLine ? p.childLine : safetyLine(owner.id, p.what ?? p.label.toLowerCase());
  else if (isChildBand(decision.band)) text = p.childLine ?? p.plain;
  else if (!p.verbatim) {
    intent = pickIntent(decision.tier, { facing: scene.lastTurnAt != null && now - scene.lastTurnAt < 30_000, busy: false, afterTurn: scene.lastTurnAt != null && now - scene.lastTurnAt < 60_000, knowsPerson: true }, lastIntent(p.deviceId));
    const facing = scene.lastTurnAt != null && now - scene.lastTurnAt < 30_000;
    const history = precursorHistory(p.deviceId, now);
    const chosen = pickPrecursor({ tier: decision.tier, facing, midConversation: false, far: false, busy: false, othersPresent: false, knowsName: false }, { lastKinds: history.lastKinds as PrecursorKind[], todayKinds: history.todayKinds as PrecursorKind[] }, `${p.deviceId}:${p.item.fingerprint}`);
    precursor = chosen.kind; bodyCue = !chosen.skipAll && decision.tier >= 3;
    const writer = deps.writer ?? await defaultWriter(p.deviceId, decision.band).catch(() => null);
    const { evaluateSafety } = await import("@/lib/safety");
    const written = writer ? await writeLine({ persona: "", intent, tier: decision.tier, key: p.key, precursor, facts: p.facts ?? {}, recentOpeners: [...new Set([...ringFor(owner.id, companionId).map((entry) => entry.opener), ...recentOpeners(p.deviceId)])].slice(0, 8), plain: p.plain, writer, safe: (t) => !evaluateSafety(t, decision.band).flagged }) : { text: p.plain, intent: "direct" as Intent };
    text = written.text; intent = written.intent;
    if (intent === "direct") precursor = "none";
  }

  // Wake, look, then speak: the cue first, a short settle, then the line. Tier 1 speaks even with no face.
  const sleep = deps.sleep ?? testSleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms)));
  if (decision.wake !== "none") {
    sendEphemeralDeviceCommand(p.deviceId, "notify_gesture", { gesture: "perk" });
    await sleep(WAKE_SETTLE_MS);
  } else if (bodyCue) {
    // The body leads: look up or turn, give the person a moment to look back, then the line.
    sendEphemeralDeviceCommand(p.deviceId, "notify_gesture", { gesture: "perk" });
    await sleep(LOOK_BACK_WAIT_MS);
  }
  // WAKE-FIRST: speech implies awake. The body wakes itself before it speaks (one gate in the body); Home says how hard
  // to wake and where to look. A failed wake or a busy body is tried once more, then another body of the same person.
  const payload = { text, urgent: decision.wake === "now" || decision.tier === 1 || p.urgent === true, wake: decision.wake === "none" ? "none" : decision.wake === "now" ? "now" : "soft", ...(precursor !== "none" ? { precursor } : {}), look_at: "person", ...(p.cardKind ? { card_kind: p.cardKind } : {}) };
  const timeout = deps.ackTimeoutMs ?? 20_000;
  const bodies = [p.deviceId, ...listRobotsPairedUnderPerson(owner.id).filter((id) => id !== p.deviceId)];
  let ack: CommandAckResult | null = null; let spokeOn = p.deviceId; let reason = "not_connected"; let reached = false;
  for (const body of bodies) {
    if (decision.tier !== 1 && robotQuiet(body, now)) continue;
    for (let attempt = 0; attempt < 2; attempt++) {
      const waiting = sendEphemeralDeviceCommandForAck(body, "announce", payload, timeout);
      if (!waiting) { reason = "not_connected"; break; }
      reached = true;
      const got = await waiting;
      if (!got) { reason = "no_ack"; break; }
      if (!got.result || got.result === "said") { ack = got; spokeOn = body; break; }
      reason = got.result.replace(/^refused:/, "").replace(/[^a-z_]/g, "").slice(0, 30) || "refused";
      if (reason !== "wake_failed" && reason !== "busy") return done({ ...decision, action: "wait", reason }, true, false);   // quiet hours, muted, off: policy, final
    }
    if (ack) break;
  }
  if (!ack) {
    const missed = { deviceId: p.deviceId, source: p.item.source, fingerprint: p.item.fingerprint, stateKey: p.item.stateKey, tier: decision.tier, intent, opener: openerOf(text), precursor, label: p.label, now };
    if (reached && (reason === "wake_failed" || reason === "busy")) recordMissed(missed);   // kept in the ledger so one later retry is allowed
    return done({ ...decision, action: "wait", reason }, reached, false);
  }
  void spokeOn;
  const row = { deviceId: p.deviceId, source: p.item.source, fingerprint: p.item.fingerprint, stateKey: p.item.stateKey, tier: decision.tier, intent, opener: openerOf(text), precursor, label: p.label, now };
  // A line nobody looked at or answered is unsaid: kept only so one retry in other words is allowed, never counted as spoken.
  // A signal that the microphone caught the body's own voice says nothing about a person: never heard, never confirmed.
  const heardBySomeone = ack.selfVoice ? false : ack.heardBySomeone;
  if (decision.tier >= 3 && !ack.selfVoice && heardBySomeone === false) { recordMissed(row); return done({ ...decision, action: "wait", reason: "missed" }, true, false); }
  recordSaid({ ...row, telling: decision.telling, heard: ack.selfVoice ? false : (heardBySomeone ?? scene.present) });
  // The turn side reads this: the next reply on this robot's person does not open the way this line did. Hook for `origin: proactive` turns, which will store their own reply.
  noteSaid(owner.id, companionId, text, "proactive");
  if (decision.tier >= 3) noteUnprompted(owner.id, now);
  return done(decision, true, true);
}

/** "ok, got it", a touch or a read mark on the matching bell notification. */
export function acknowledgeItem(fingerprint: string, deviceId?: string): number { return acknowledge(fingerprint, deviceId); }
