// Talk timing, step 1: the addressed decision wired onto the robot's duplex voice path, behind one per-robot setting that is off
// by default. The gate keeps the recent lines, reads "when did the robot last speak" from the store attentive listening already
// has, bounds the judge call, and logs one line per decision with no words in it. Step 2 adds what the robot saw while the line was
// spoken: the face reading for this line, whether the robot looked there, and whether that direction has been found empty before.
// Step 3 runs each decision through the offer state and returns the body cues.
import { sourceLabelerFor, type SourceLabel } from "@/lib/robotSourceLabel";
import { attentionSettings, attentionStateFor, closeFollowUp, noteRobotSpoke, overheardSilenceReason } from "@/lib/attentiveListening";
import { SAME_DIRECTION_RAD, cuesFor, decideAddressed, decideByRules, decideFromJudge, decideOverheard, isDismissal, judgeContextFor, nameUse, type AddressedDecision, type AddressedInput, type AddressedJudge, type JudgeContext, type JudgeReading, type OverheardInfo, type RecentLine, calledByName, fromWakePhrase, hasWakePhrase, WAKE_GREETINGS } from "@/lib/robotAddressed";
import type { EvidenceSummary } from "@/lib/robotSourceEvidence";
import { floorFor } from "@/lib/robotFloor";
import { getDeviceSettingValue } from "@/lib/settings";
import { decideSoftWord, softWordLevel, softWordOn } from "@/lib/robotSoftWord";
import { labelFromNextLine, type PendingDecision } from "@/lib/robotAddressedLabels";
import { labelRecordedDecision, recordDecision, tunedOffsetMs } from "@/lib/robotAddressedLog";
import { tunedFollowUpMs } from "@/lib/robotAddressedTuner";
import { ROBOT_ADDRESSED_KEY, ROBOT_SELF_TUNE_KEY } from "@/settings/robotAddressedKeys";
import { robotCue, type RobotCueMessage } from "@/lib/robotAddressedCue";
import { offerStateFor, type OfferLine, type OfferLineResult } from "@/lib/robotAddressedOffer";
import type { GateResult } from "@/lib/duplexSession";
import { heardBeforeFor } from "@/lib/voiceHeardBefore";
import { demoModeOn } from "@/lib/robotDemoMode";
import { noteRoomLine } from "@/lib/robotPeopleTalking";

/** How long a judge reading may take before the decision falls back to the rules-only reading. */
export const ADDRESSED_JUDGE_TIMEOUT_MS = 1500;
/** Speech runs at about this many milliseconds per character; used to estimate when a reply finishes playing. */
export const SPEECH_MS_PER_CHAR = 65;

const MAX_RECENT_LINES = 40;
/** How long after a wake the first line still counts as said to the robot. */
export const WOKE_WINDOW_MS = 30_000;

export interface AddressedGateOptions {
  deviceId: string;
  names: () => string[];
  judge?: AddressedJudge;
  now?: () => number;
  log?: (line: string) => void;
  judgeTimeoutMs?: number;
  personId?: string | null;
  /** How long an offer made for a kept clip holds its words (default: the robot's engagement silence, 6 s). */
  offerHoldMs?: number;
}

/** `voicePrint` is the speaker embedding of this turn, held in memory only (rule A6). It becomes a cue about where the line came from
 * ("a voice heard before", or a learned media voice); it carries no name and never changes what a child may do, only whether the robot answers. */
/** The robot's silence after a soft wake that ends its wait for Home (commons `presence/soft_word.py` DROP_AFTER_S). */
export const CLIP_OFFER_HOLD_MS = 6000;
export interface AddressedGateInput { /** OVERHEARD-01: the line is a clip the robot kept before the look. `speakerId` is the matched household person, when there is one. */ overheard?: OverheardInfo & { speakerId?: string | null }; text: string; directionRad?: number; faceAtVoice?: boolean; evidence?: EvidenceSummary; voicePrint?: number[]; /** How long ago this line's speech began, in milliseconds, on the same clock as the gate's `now`. */ saidAgoMs?: number; /** The floor is open (lib/robotFloor.ts): the line is answered whoever seems to be speaking; only the robot's own voice is passed over. */ floorOpen?: boolean }

/** The addressed decision after the offer state: the text to answer when an offer was accepted, and the body cues to send. */
export type GateDecision = AddressedDecision & {
  answerText?: string; cues?: RobotCueMessage[]; offer?: OfferLineResult["reason"];
  /** What the line was taken to come from (lib/robotSourceLabel.ts), for the turn record. */
  source?: SourceLabel;
  /**
   * A kept clip is judged without changing anything (SOFT-WORD-01 review, round 4): no voice print learned, no empty place marked, nothing recorded,
   * labelled, remembered or held. A verdict that is not "ignore" carries what it would change; the caller runs it only when the clip's final outcome
   * stands (after every check), and gets the decision to act on back. A clip that is dropped, lapses, times out or fails commits nothing.
   */
  commit?: () => GateDecision;
  /** An accepted offer joined held words that were a kept clip to this live line: the caller must vouch for them (a confirmed voice) before they are answered. */
  heldClip?: boolean;
};

export interface AddressedGate {
  on(): boolean;
  decide(input: AddressedGateInput): Promise<GateDecision | null>;
  decideSync(input: AddressedGateInput): GateDecision | null;
  /** Duplex speed: the words at the edge of a pause. Starts the judge call early; decide() uses its answer only for the same context. Nothing is decided, recorded or stored here. Returns a cancel for that call, for a line dropped before decide(). */
  prefetch(text: string, directionRad?: number): (() => void) | undefined;
  /** A person just woke the robot (wake word or antenna): the next line is for it, name or no name. */
  /** A wake word or antenna press; `directionRad` is where the wake word was said, in the same frame as a line's direction. */
  woke(directionRad?: number): void;
  /** True until that first line is decided or the window runs out. */
  wokePending(): boolean;
  robotReplying(): void;
  robotReplied(text: string): void;
  /** The robot reported that the reply's audio played to its end: the window after it starts now, not at the guessed end. */
  robotPlayed(): void;
  /** Everything this gate holds between lines, for tests and diagnostics. */
  snapshot(): { recent: RecentLine[]; pending: unknown; answeredDirectionRad: number | undefined; empty: Array<{ direction: number; count: number }>; wokeAt: number | null; lastReading: JudgeReading | null };
}

export function makeAddressedGate(options: AddressedGateOptions): AddressedGate {
  const now = options.now ?? (() => Date.now());
  const log = options.log ?? ((line: string) => console.info(line));
  const timeoutMs = options.judgeTimeoutMs ?? ADDRESSED_JUDGE_TIMEOUT_MS;
  const recent: RecentLine[] = [];
  // What each line came from is decided in one place for the whole bot (lib/robotSourceLabel.ts); the gate only reads it.
  const labeler = sourceLabelerFor(options.deviceId);
  const sources = new WeakMap<AddressedInput, SourceLabel>();
  let answeredDirectionRad: number | undefined;
  let replyStartedAt: number | null = null;
  let wokeAt: number | null = null;
  // Step 4: the last decision, held in memory only (its words included) until the next line labels it. The words are never stored.
  let pending: (PendingDecision & { id: string | null }) | null = null;
  let lastReading: JudgeReading | null = null;
  // Duplex speed: one judge call started on the edge partial. It is used only when decide() builds the identical judge context.
  let prefetched: { key: string; reading: Promise<JudgeReading | null>; abort: AbortController } | null = null;
  // The age of each line moves between the edge of a pause and the final words; it must not make the same question a second call that queues
  // behind the first on the judge's one slot and times out.
  const contextKey = (ctx: JudgeContext): string => JSON.stringify({ ...ctx, lines: ctx.lines.map((line) => [line.role, line.text]) });
  /** An early call nobody will read is cancelled, so it does not hold the judge's slot in front of the one that is read. */
  const dropPrefetch = (): void => { prefetched?.abort.abort(); prefetched = null; };
  // A live line's judge keeps its reading in `lastReading` for the line's record. A kept clip's judge keeps it in the clip's own holder and touches
  // neither the prefetch nor `lastReading`, so a live line finishing while the clip waits can never record the clip's reading.
  const judgeInto = (holder: { reading: JudgeReading | null } | null): AddressedJudge | undefined => options.judge
    ? async (ctx) => {
      const hit = holder === null && prefetched !== null && prefetched.key === contextKey(ctx) ? prefetched.reading : null;
      if (hit) prefetched = null; else if (holder === null) dropPrefetch();
      // An early call that failed is asked again inside this line's own time.
      const reading = (hit ? await hit : null) ?? await options.judge!(ctx);
      if (holder === null) lastReading = reading; else holder.reading = reading;
      return reading;
    }
    : undefined;
  const judge = judgeInto(null);

  const pushRecent = (line: RecentLine): void => {
    recent.push(line);
    while (recent.length > MAX_RECENT_LINES) recent.shift();
  };

  const on = (): boolean => getDeviceSettingValue(options.deviceId, ROBOT_ADDRESSED_KEY) === true && !demoModeOn(options.deviceId);
  const tuning = (): boolean => getDeviceSettingValue(options.deviceId, ROBOT_SELF_TUNE_KEY) === true;

  /** Labels the previous decision from this line, once, then forgets its words. */
  const labelPrevious = (text: string): void => {
    const before = pending;
    pending = null;
    lastReading = null;
    if (!before || before.id === null) return;
    try {
      const label = labelFromNextLine(before, { text, atMs: now(), names: options.names(), overRobot: replyStartedAt !== null });
      if (label) labelRecordedDecision(before.id, label, now());
    } catch (error) {
      log(`[robot-addressed] label failed ${error instanceof Error ? error.name : "error"}`);
    }
  };

  const wokePending = (): boolean => wokeAt !== null && now() - wokeAt < WOKE_WINDOW_MS;

  /** The wake hands the floor to the first line a person says. A dismissal still ends it. What the line came from is the source label's call:
   * a screen, the bot's own voice, or an unexplained sound away from where the wake word was said is passed over, unjudged, and the floor stays
   * open for the person. A line with no direction at all gets the floor, as before. */
  const decideWoke = (input: AddressedInput): AddressedDecision | null => {
    if (!wokePending() || isDismissal(input.text, input.names)) return null;
    const source = sources.get(input);
    // The wake phrase goes to the rules, which answer it, whatever the line came from (the robot's own voice aside).
    if (source?.source !== "own_voice" && calledByName(input.text, input.names)) return null;
    // A name said from a place marked as a loudspeaker keeps the usual rules (an offer, not silence).
    if (source?.source === "screen") return nameUse(input.text, input.names) === "none" ? { verdict: "ignore", reason: "source_screen" } : null;
    if (source?.source === "own_voice") return { verdict: "ignore", reason: "source_own_voice" };
    // Away from where the wake word was said: an unexplained sound is passed over; a person seen there is judged like any other line.
    if (source?.evidence.includes("away_from_wake")) return source.source === "unknown" ? { verdict: "ignore", reason: "source_unknown" } : null;
    const words = input.text.toLowerCase().split(/[^a-z']+/).filter(Boolean);
    // "Hey Reachy" caught on its own is the wake itself: leave the wake for the remark that follows.
    const rest = words.filter((word) => !WAKE_GREETINGS.has(word));
    if (rest.length === 1 && nameUse(input.text, input.names) === "address") return null;
    wokeAt = null;
    return { verdict: "answer", reason: "woke" };
  };

  /** The same silence gates a normal wake faces (quiet hours, media, a call, may-address), then the judge, bounded like any other. */
  const decideClip = async (input: AddressedGateInput, addressedInput: AddressedInput, judge: AddressedJudge | undefined): Promise<AddressedDecision> => {
    let blocked: ReturnType<typeof overheardSilenceReason> = null;
    try { blocked = overheardSilenceReason(options.deviceId, input.overheard?.speakerId ?? null, now()); } catch { blocked = null; }
    // Quiet hours and playing media silence what the robot would say unasked. A clip that calls the robot by name is a person asking, as the
    // wake word is, so those two do not stop it (owner, 2027-01-02: the bare name works on a sleeping robot). A call in progress and a person
    // who may not address the robot still do.
    const asked = calledByName(addressedInput.text, addressedInput.names) && (blocked === "quiet_hours" || blocked === "media");
    if (blocked !== null && !asked) return { verdict: "ignore", reason: "overheard_blocked" };
    if (addressedInput.overheard?.woke === "soft_word") return decideSoftWordClip(addressedInput, judge);
    if (nameUse(addressedInput.text, addressedInput.names) !== "none" || addressedInput.loudspeakerSuspected === true || !judge) return decideOverheard(addressedInput, null);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const raced = await Promise.race([
      judge(judgeContextFor(addressedInput)).then((reading) => decideOverheard(addressedInput, reading), () => decideOverheard(addressedInput, null)),
      new Promise<AddressedDecision>((resolve) => { timer = setTimeout(() => resolve(decideOverheard(addressedInput, null)), timeoutMs); }),
    ]);
    if (timer !== undefined) clearTimeout(timer);
    return raced;
  };

  /** SOFT-WORD-01: the setting off is a drop; a name the rules cannot place goes to the judge, bounded like any other. */
  const decideSoftWordClip = async (addressedInput: AddressedInput, judge: AddressedJudge | undefined): Promise<AddressedDecision> => {
    if (!softWordOn(options.deviceId)) return { verdict: "ignore", reason: "overheard_drop" };
    const level = softWordLevel(options.deviceId);
    if (nameUse(addressedInput.text, addressedInput.names) !== "unsure" || !judge) return decideSoftWord(addressedInput, null, level);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const raced = await Promise.race([
      judge(judgeContextFor(addressedInput)).then((reading) => decideSoftWord(addressedInput, reading, level), () => decideSoftWord(addressedInput, null, level)),
      new Promise<AddressedDecision>((resolve) => { timer = setTimeout(() => resolve(decideSoftWord(addressedInput, null, level)), timeoutMs); }),
    ]);
    if (timer !== undefined) clearTimeout(timer);
    return raced;
  };

  const followUpFor = (): number => {
    const base = attentionSettings(options.deviceId).followUpMs;
    if (!tuning()) return base;
    try { return tunedFollowUpMs(base, tunedOffsetMs(options.deviceId)); } catch { return base; }
  };

  const inputFor = (input: AddressedGateInput, deferred?: Array<() => void>): AddressedInput => {
    const built: AddressedInput = {
      text: input.text,
      names: options.names(),
      nowMs: now(),
      recent: [...recent],
      lastSpokeAtMs: attentionStateFor(options.deviceId).lastSpokeAt,
      followUpMs: followUpFor(),
    };
    if (typeof input.saidAgoMs === "number") built.saidAtMs = built.nowMs - input.saidAgoMs;
    if (typeof input.directionRad === "number") built.directionRad = input.directionRad;
    if (input.overheard) built.overheard = { secondsBeforeLook: input.overheard.secondsBeforeLook, speakerKnown: input.overheard.speakerKnown, speakerAdult: input.overheard.speakerAdult, ...(input.overheard.woke ? { woke: input.overheard.woke } : {}) };
    if (typeof answeredDirectionRad === "number") built.answeredDirectionRad = answeredDirectionRad;
    const seen = input.evidence !== undefined && input.evidence.samples > 0 ? input.evidence : undefined;
    const labeled = labeler.label({ directionRad: input.directionRad, ...(seen ? { evidence: seen } : {}), ...(seen === undefined && typeof input.faceAtVoice === "boolean" ? { faceAtVoice: input.faceAtVoice } : {}), wakeOpen: wokePending(), nowMs: built.nowMs, readOnly: deferred !== undefined });
    if (deferred && labeled.apply) deferred.push(labeled.apply);
    const { apply: _apply, ...first } = labeled;
    let source: SourceLabel = first;
    if (seen) {
      if (seen.faceAtVoice) built.faceAtVoice = true;
      if (seen.looked) built.looked = true;
      if (seen.noFaceAtVoice) built.noFaceAtVoice = true;
      if (seen.faceElsewhere) built.faceElsewhere = true;
    } else if (typeof input.faceAtVoice === "boolean") {
      built.faceAtVoice = input.faceAtVoice;
    }
    if (input.voicePrint && input.voicePrint.length > 0) {
      // A voice heard with a face at it before counts as a person's; a learned media voice is a cue for a screen. Neither is a name, and
      // what they mean for the line's source is the label's call.
      const heardSeen = { faceAtVoice: built.faceAtVoice === true, loudspeaker: source.source === "screen" || built.noFaceAtVoice === true };
      const print = input.voicePrint;
      const kind = deferred ? heardBeforeFor(options.deviceId).peek(print, heardSeen, built.nowMs) : heardBeforeFor(options.deviceId).observe(print, heardSeen, built.nowMs);
      if (deferred) deferred.push(() => { heardBeforeFor(options.deviceId).observe(print, heardSeen, built.nowMs); });
      source = labeler.withVoice(source, kind);
      if (kind === "person" && source.source !== "screen") built.knownVoice = true;
    }
    if (source.source === "screen") built.loudspeakerSuspected = true;
    sources.set(built, source);
    return built;
  };

  const finish = (input: AddressedGateInput, addressedInput: AddressedInput, decision: AddressedDecision, startedMs: number): GateDecision => {
    const offers = offerStateFor(options.deviceId);
    // A kept clip that is dropped leaves nothing behind: its words go to no offer, no recent line and no pending label (rule: overheard speech
    // not addressed to the robot is dropped, nothing stored).
    if (input.overheard && decision.verdict === "ignore") {
      log(`[robot-addressed] verdict=ignore reason=${decision.reason} chars=${input.text.length} judged=${decision.judged === true} ms=${Date.now() - startedMs} cues=none offer=verdict cue=none`);
      return { ...decision, offer: "verdict" };
    }
    // While an offer is pending, a line that is not for the robot, or that comes from a place it looked at and found empty, must not accept it.
    const refuse = offers.pending() !== null && decision.verdict !== "answer" && (decision.verdict === "ignore" || addressedInput.loudspeakerSuspected === true || addressedInput.noFaceAtVoice === true);
    const line: OfferLine = { text: input.text, nowMs: addressedInput.nowMs, verdict: refuse ? "ignore" : decision.verdict };
    if (refuse) line.broadcast = true;
    if (input.overheard) line.clip = true;
    if (typeof input.directionRad === "number") line.directionRad = input.directionRad;
    const outcome = offers.onLine(line);
    const final: GateDecision = { ...decision, offer: outcome.reason };
    // The request is what follows the wake phrase: words a television said before it in the same line are left out of what is answered.
    if (decision.verdict === "answer" && hasWakePhrase(input.text, addressedInput.names)) { const request = fromWakePhrase(input.text, addressedInput.names); if (request !== input.text) final.answerText = request; }
    const source = sources.get(addressedInput);
    if (source) final.source = source;
    if (outcome.action === "answer" && outcome.accepted) {
      final.verdict = "answer";
      final.answerText = outcome.texts.join(" ");
      if (outcome.heldClip === true) final.heldClip = true;
      final.cues = [robotCue("relax")];
    } else if (outcome.action === "offer" || outcome.action === "notice") {
      final.cues = [robotCue(outcome.action, outcome.bearingRad)];
    }
    if (input.overheard && final.verdict !== "answer") {
      // An offer made for a kept clip holds only its words, for the robot's engagement silence; nothing else of the clip is kept (no recent line,
      // no pending label, no recorded decision, no direction learning). When the silence runs out it is forgotten, and never counted as unaccepted.
      if (outcome.action === "offer") {
        const madeAt = addressedInput.nowMs;
        const timer = setTimeout(() => { const held = offers.pending(); if (held && held.atMs === madeAt) offers.discard(); }, options.offerHoldMs ?? CLIP_OFFER_HOLD_MS);
        timer.unref?.();
      }
      log(`[robot-addressed] verdict=${final.verdict} reason=${final.reason} chars=${input.text.length} judged=${final.judged === true} ms=${Date.now() - startedMs} cues=none offer=${outcome.reason} clip=held`);
      return final;
    }
    const heard: RecentLine = { role: "heard", text: input.text, atMs: addressedInput.nowMs };
    if (typeof input.directionRad === "number") heard.directionRad = input.directionRad;
    if (addressedInput.noFaceAtVoice === true) heard.noFaceAtVoice = true;
    // Step 4b: remember each line the robot did not answer (a dismissal aside), so the follow-up window is not handed to speech from the same place.
    if ((final.verdict === "ignore" || final.verdict === "offer") && final.reason !== "dismissal") heard.broadcast = true;
    // An accepted offer answers the lines held for it: they were not left unanswered, so they must not send the next follow-up to the judge.
    if (final.verdict === "answer" && decision.verdict !== "answer") {
      for (const line of recent) if (line.role === "heard" && line.broadcast === true && (typeof line.directionRad !== "number" || typeof input.directionRad !== "number" || Math.abs(line.directionRad - input.directionRad) <= SAME_DIRECTION_RAD)) delete line.broadcast;
    }
    pushRecent(heard);
    if (addressedInput.noFaceAtVoice !== true) noteRoomLine(options.deviceId, { atMs: addressedInput.nowMs, toRobot: final.verdict === "answer", ...(typeof input.directionRad === "number" ? { directionRad: input.directionRad } : {}) });
    if (final.verdict === "answer") answeredDirectionRad = input.directionRad;
    if (final.verdict === "answer") labeler.answered(input.directionRad, now());
    if (final.closeWindow) closeFollowUp(options.deviceId);
    const fired = cuesFor(addressedInput);
    try {
      const id = recordDecision({
        deviceId: options.deviceId, nowMs: now(), step: outcome.action, reason: final.reason, cues: fired, judged: final.judged === true,
        ...(final.judged === true && lastReading ? { judge: { style: lastReading.style, couldBeForMe: lastReading.could_be_for_me, nameUse: lastReading.name_use } } : {}),
        decisionMs: Date.now() - startedMs, followUpMs: addressedInput.followUpMs,
      });
      pending = { id, verdict: outcome.action, atMs: now(), text: input.text };
    } catch (error) {
      pending = null;
      log(`[robot-addressed] record failed ${error instanceof Error ? error.name : "error"}`);
    }
    log(`[robot-addressed] verdict=${final.verdict} reason=${final.reason} chars=${input.text.length} judged=${final.judged === true} ms=${Date.now() - startedMs} cues=${fired.length === 0 ? "none" : fired.join(",")} offer=${outcome.reason} cue=${final.cues ? final.cues.map((c) => c.cue).join(",") : "none"}`);
    return final;
  };

  return {
    on,
    async decide(input: AddressedGateInput): Promise<GateDecision | null> {
      if (!on()) return null;
      const startedMs = Date.now();
      // OVERHEARD-01: a clip is never the first line after a wake and never a follow-up; the wake stays for what the person says next.
      // It is judged without changing anything (round 4); `commit` applies what a live line would have changed, once the outcome stands.
      if (input.overheard) {
        const deferred: Array<() => void> = [];
        const addressedClip = inputFor(input, deferred);
        const pendingAtJudge = pending; // the decision this clip may label, and no other
        const holder: { reading: JudgeReading | null } = { reading: null };
        const decision = await decideClip(input, addressedClip, judgeInto(holder));
        // finish() records the line's reading from `lastReading`: lend it the clip's own for the moment of the call, then give back the live line's.
        const withClipReading = <T,>(run: () => T): T => { const live = lastReading; lastReading = holder.reading; try { return run(); } finally { lastReading = live; } };
        if (decision.verdict === "ignore") return withClipReading(() => finish(input, addressedClip, decision, startedMs));
        let done: GateDecision | null = null;
        return { ...decision, commit: () => {
          if (done) return done; // a clip is committed once
          // Only an answer is a line that stands: it labels the decision before it (if that is still the pending one) and teaches the voice and place evidence.
          // An offer holds its words and the cue and nothing else; a notice, or an offer while another is held, is dropped (a clip is never a follow-up).
          if (decision.verdict === "notice" || (decision.verdict === "offer" && offerStateFor(options.deviceId).pending() !== null)) {
            done = { verdict: "ignore", reason: "overheard_drop", offer: "verdict" };
            return done;
          }
          const liveOpen = pending !== pendingAtJudge; // a live line was decided while this clip waited
          if (decision.verdict === "answer") { if (!liveOpen) labelPrevious(input.text); for (const apply of deferred) apply(); }
          const live = pending;
          done = withClipReading(() => finish(input, addressedClip, decision, startedMs));
          if (liveOpen) pending = live; // the clip never replaces the live line's pending label
          return done;
        } };
      }
      labelPrevious(input.text);
      const addressedInput = inputFor(input);
      // The floor is checked first: while it is open no who-is-speaking rule runs. The robot's own voice is still not a person.
      const inFloor: AddressedDecision | null = input.floorOpen === true
        ? (sources.get(addressedInput)?.source === "own_voice" ? { verdict: "ignore", reason: "source_own_voice" } : { verdict: "answer", reason: "floor" })
        : null;
      if (inFloor?.verdict === "answer") wokeAt = null; // the wake's first line is this one
      // The caller that keeps the floor says so either way; then the floor is the only wake window. The one-line window below is for a caller with no floor.
      const settled = inFloor ?? (input.floorOpen === false ? null : decideWoke(addressedInput)) ?? decideByRules(addressedInput);
      if (settled) { dropPrefetch(); return finish(input, addressedInput, settled, startedMs); }
      let timer: ReturnType<typeof setTimeout> | undefined;
      const raced = await Promise.race([
        decideAddressed(addressedInput, judge),
        new Promise<ReturnType<typeof decideFromJudge>>((resolve) => { timer = setTimeout(() => resolve(decideFromJudge(addressedInput, null)), timeoutMs); }),
      ]).catch(() => decideFromJudge(addressedInput, null));
      if (timer !== undefined) clearTimeout(timer);
      return finish(input, addressedInput, raced, startedMs);
    },
    decideSync(input: AddressedGateInput): GateDecision | null {
      if (!on()) return null;
      const startedMs = Date.now();
      // A kept clip is judged only by `decide`, which changes nothing before its outcome stands; the sync gate drops it.
      if (input.overheard) return { verdict: "ignore", reason: "overheard_drop" };
      labelPrevious(input.text);
      const addressedInput = inputFor(input);
      return finish(input, addressedInput, decideWoke(addressedInput) ?? decideByRules(addressedInput) ?? decideFromJudge(addressedInput, null), startedMs);
    },
    prefetch(text: string, directionRad?: number): (() => void) | undefined {
      if (!on() || !options.judge || wokePending()) return undefined;
      try {
        const early: AddressedInput = { text, names: options.names(), nowMs: now(), recent: [...recent], lastSpokeAtMs: attentionStateFor(options.deviceId).lastSpokeAt, followUpMs: followUpFor() };
        if (typeof directionRad === "number") early.directionRad = directionRad;
        if (decideByRules(early) !== null) return undefined;
        const ctx = judgeContextFor(early);
        const key = contextKey(ctx);
        const cancel = (): void => { if (prefetched?.key === key) dropPrefetch(); };
        if (prefetched?.key === key) return cancel;
        dropPrefetch();
        const abort = new AbortController();
        const reading = Promise.resolve(options.judge(ctx, abort.signal)).catch(() => null);
        prefetched = { key, reading, abort };
        return cancel;
      } catch { dropPrefetch(); return undefined; }
    },
    snapshot: () => ({ recent: recent.map((r) => ({ ...r })), pending: pending ? { ...pending } : null, answeredDirectionRad, empty: labeler.snapshot().empty, wokeAt, lastReading: lastReading ? { ...lastReading } : null }),
    woke(directionRad?: number): void { wokeAt = now(); labeler.woke(directionRad, wokeAt); floorFor(options.deviceId).robotWoke(); },
    wokePending,
    robotReplying(): void {
      if (!on()) return;
      replyStartedAt = now();
      noteRobotSpoke(options.deviceId, options.personId ?? null, replyStartedAt);
    },
    robotReplied(text: string): void {
      if (!on()) return;
      const start = replyStartedAt ?? now();
      const at = Math.max(now(), start + text.length * SPEECH_MS_PER_CHAR);
      noteRobotSpoke(options.deviceId, options.personId ?? null, at);
      floorFor(options.deviceId).answered(at); // the guessed end of the answer; the real end of playback moves it (robotPlayed)
      replyStartedAt = null;
      if (text.trim() !== "") pushRecent({ role: "robot", text, atMs: at });
    },
    robotPlayed(): void {
      if (!on()) return;
      const last = recent.at(-1);
      // Only while the robot's line is still the last thing in the room: a person who already answered must not be pushed back.
      if (last?.role !== "robot" || replyStartedAt !== null) return;
      const at = now();
      last.atMs = at;
      noteRobotSpoke(options.deviceId, options.personId ?? null, at);
    },
  };
}

/** What the duplex session does with a decision: answer or drop the line, with the text to answer and the cues to send when there are any. */
export function gateOutcome(decision: GateDecision | null): GateResult {
  if (decision === null) return "allow";
  const action = decision.verdict === "answer" ? "allow" : "drop";
  // TURN-LINE-01: a drop carries the gate's reason word so the turn's one log line can say why the robot stayed quiet.
  if (decision.answerText === undefined && decision.cues === undefined) return action === "drop" && decision.reason ? { action, reason: decision.reason } : action;
  return { action, ...(action === "drop" && decision.reason ? { reason: decision.reason } : {}), ...(decision.answerText === undefined ? {} : { text: decision.answerText }), ...(decision.cues === undefined ? {} : { cues: decision.cues }) };
}
