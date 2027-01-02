import { computeVoiceVerdict } from "@/lib/voiceMatch";
import { bodyOfDevice } from "@/lib/robotClips";
import { sourceLabelerFor, type SourceLabel } from "@/lib/robotSourceLabel";
import { afterSourceLine, glanceAtTelevision } from "@/lib/robotSourceFollow";
import { armHoldingLine, HOLDING_LINE_POOLS } from "@/lib/robotHoldingLine";
import { resolvePersona } from "@/lib/persona";
import { noteVoiceActivity } from "@/lib/familyActivity";
// Bridges the duplex socket session onto Home's turn pipeline so a full-
// duplex conversation runs through the same safety, child gates and
// memory as every other surface.
import { languageHeardDetail } from "@/lib/stt";
import { newLanguageFloor, nextSpokenLanguage } from "@/lib/languageFloor";
import { companionLanguage } from "@/lib/companionLanguage";
import { makeAmbientListener } from "@/lib/ambientListener";
import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { people, robotOffers } from "@/db/schema";

/** Offers whose line a session already said, so a reconnect does not say it again. */
const spokenOffers = new Set<string>();
import { getPendingAsk } from "@/lib/conversationHistory";
import { runTurnNextStream } from "@/lib/turnMachine/turnNext";
import { makeWaitAdapter } from "@/lib/learnedWait";
import { collectFrames, framesOf, holdingAudio, makeSynthesizer, makeTranscriber, trimLeadingSilence } from "@/lib/duplexSpeech";
import { prewarmPrefix } from "@/lib/prefixPrewarm";
import type { DuplexDeps, EdgeHeard, GateResult } from "@/lib/duplexSession";
import type { PersonRow } from "@/types";
import { StreamSafetyRefusal, conversationInCrisis, type StreamOutcome } from "@/lib/turnShared";
import { SPECULATION_HOLD_MS, SPECULATION_MAX_WORDS, SPECULATIVE_START_KEY, newSpeculationHold, noteSpeculation, wordCount, type SpeculationHold } from "@/lib/speculation";
import { safetyRefusalLine } from "@/lib/failureCopy";
import { speakerAgeBand } from "@/lib/ageBand";
import { isGuestRole } from "@/lib/audience";
import { evaluateReply } from "@/lib/safety";
import { isMinorContentCandidate } from "@/lib/minorContentCheck";
import { audienceBand } from "@/lib/audience";
import { nameVoice, voicePrintAllowed } from "@/lib/perception/robotVoiceName";
import { getDeviceById } from "@/lib/devices";
import { currentPlace } from "@/lib/placeRoom";
import { rememberedBearing, rememberedElevation, recordSighting } from "@/lib/placeMemory";
import { waitForFindPicture, robotBearingOffset } from "@/lib/findAim";
import { findThing, parseFindTarget, parsePersonSearch, type Geometry } from "@/lib/findThing";
import { locatePerson, searchablePeople } from "@/lib/robotFaces";
import { rememberGeometry } from "@/lib/robotGeometry";
import { priorFor, requestUnknownPrior } from "@/lib/placeLabels";
import { readRobotTvDirections } from "@/lib/robotTvDirection";
import { learnedTvSnapshot } from "@/lib/robotTvLearning";
import { askPictureBytes } from "@/lib/chatPictures";
import sharp from "sharp";
import { recognize, wasFindUnavailable, type RecognizeDeps } from "@/lib/perception/recognize";
import { newConversationTurnId, randomSuffix } from "@/lib/id";
import { robotLookToWake } from "@/lib/robotLook";
import { askForPicture, markRobotSeek, onPresence, onSlowLook, robotVisionMode, runLookNow, VISUAL_SEEK_WAIT_MS } from "@/lib/robotVision";
import { voiceForSpeech } from "@/lib/voiceForSpeech";
import { decide, newState, type PartnerState } from "@/lib/duplexPartner";
import { getDeviceSettingValue, getHouseholdSettingValue, setValue } from "@/lib/settings";
import { parseRobotCommand, runRobotCommand, VOLUME_FLOOR } from "@/lib/robotCommands";
import { parseDemoCommand, runDemoCommand, setDemoMode } from "@/lib/robotDemoMode";
import { recentRobotTurnBand, robotCompanionOf, robotControlsOf } from "@/lib/robotCompanion";
import { isSleepRequest, isVisualSeekRequest, type DuplexReplyOptions } from "@/lib/duplexSession";
import { replyMoodFor, robotCue } from "@/lib/robotAddressedCue";
import { unheardLineFor } from "@/lib/unheardLine";
import { closingLineFor, isClosingTurn } from "@/lib/closingLine";
import { createFillerFilter, noteReplyTrim } from "@/lib/replyFiller";
import { REPLY_FILLER_KEY } from "@/settings/replyFillerKeys";
import { carriesCrisisSignal, evaluateSafety, isMinorBand } from "@/lib/safety";
import { checkSafety } from "@maipai/spec/safety/ts/classifier.js";
import { busyRoomFor } from "@/lib/busyRoom";
import { BUSY_ROOM } from "@/lib/busyRoomThresholds";
import { hearingHelp, noteRoomReading, noteSeparationUse, robotListens } from "@/lib/hearingHelp";
import { isOneVoice, makeVoiceSeparator } from "@/lib/voiceSeparate";
import { askToInstallSeparation, separationInstalled } from "@/lib/voiceSeparateInstallAsk";
import { forgetWakerSample, wakerSampleFor } from "@/lib/wakerSample";
import { getStackClient } from "@/lib/stackEngine";
import { encodeWav } from "@/lib/sttSession";
import { companionInfo } from "@/lib/robotCompanion";
import { currentCompanionId } from "@/lib/companionsApp";
import { automaticTvDirectionDropForTurn, tvDirectionDropForTurn, updateRobotTvDirection } from "@/lib/robotTvDirection";
import { gateOutcome, makeAddressedGate } from "@/lib/robotAddressedGate";
import { beginTurnTrace, noteTurnStage, noteTurnWords, setDeviceTurnTrace } from "@/lib/robotTurnTrace";
import { peopleGateOn } from "@/lib/peopleGate";
import { isOpenPhrase, isOpenToEveryone, openToEveryone } from "@/lib/openToEveryone";
import { homeSpeakerEvidence, lookedRecently, summarizeEvidence, voiceFacePlace } from "@/lib/robotSourceEvidence";
import { turnAgeBand } from "@/lib/turnMachine/speaker";
import { softWordOn } from "@/lib/robotSoftWord";
import { judgeAddressed } from "@/lib/robotAddressedJudge";
import { modelDeclinesOverheard, type OverheardDecline } from "@/lib/robotOverheardDecline";
import { calledByName, isDismissal, nameUse, onlyWakePhrase, softWordName, type AddressedJudge } from "@/lib/robotAddressed";
import { floorFor } from "@/lib/robotFloor";
import { QUICK_REACTION_KEY } from "@/settings/robotQuickReactionKeys";
import { quickReaction } from "@/lib/quickReaction";
import { createCueEchoFilter } from "@/lib/cueEcho";
import { OVERHEARD_DEFAULT_WINDOW_S, OVERHEARD_ENABLED_KEY, OVERHEARD_WINDOW_KEY } from "@/settings/robotOverheardKeys";
import { takeRobotNotice } from "@/lib/robotNotices";
import { robotMuted, robotQuiet } from "@/lib/robotQuiet";
import { publishSettingsChanged } from "@/lib/deviceCommands";
import { ROBOT_MUTED_KEY, ROBOT_QUIET_UNTIL_KEY } from "@/settings/robotQuietKeys";
import { hearForMeeting, LEARN_AT_HOME_KEY } from "@/lib/perception/meetVoice";
import { hearIntroduction } from "@/lib/perception/nameFromSpeech";
import { hearLine } from "@/lib/learning/fastLoop";
import { NO_EVIDENCE, heardMemoryFor, noteHeardMemory, traceHeardMemory, type HeardMemoryDecision } from "@/lib/heardMemoryGate";
import { metSpeakerFor } from "@/lib/perception/speakerNow";
import { noteSpeaker } from "@/lib/perception/speakerRegistry";
import { speakerNow } from "@/lib/perception/speakerNow";
import { noteVoice } from "@/lib/perception/speakingMouth";
import { applyLink } from "@/lib/robotFaces";
import { rememberForSpeaker } from "@/lib/perception/personMemory";
import { parseNaming } from "@/lib/perception/naming";
import { noteHeardFact, saysSomethingLasting } from "@/lib/perception/heardFact";
import { heardDuringTask, startTask } from "@/lib/perception/taskSession";
import { parseWatchRequest } from "@/lib/perception/watchTask";
import { parseWhereTarget, whereIs } from "@/lib/whereIs";

type RunTurn = typeof runTurnNextStream;

/** Splits completed sentences out of a token stream: a sentence ends after
 * . ! ? followed by whitespace. For the first piece of a reply only, a clause
 * mark (, ; : or a dash) also ends the piece once it is long enough, so speech starts
 * before the first full stop. The remainder is yielded at the end.
 * Generic over the source generator's return value so the caller can still
 * read the StreamOutcome a `for await` would drop. */
export function splitSentences<T>(chunks: AsyncGenerator<string, T>): AsyncGenerator<string, T> {
  return (async function* () {
    let buffer = "";
    let outcome: T | undefined;
    /** True until a full stop ends the first piece of the reply. */
    let firstPiece = true;
    /** Minimum length of the pending text before a clause mark splits it. */
    const CLAUSE_MIN = 25;
    const iterator = chunks[Symbol.asyncIterator]();
    for (;;) {
      const step = await iterator.next();
      if (step.done) {
        outcome = step.value;
        break;
      }
      buffer += step.value;
      let index = 0;
      while (index < buffer.length) {
        const char = buffer[index];
        const isSentenceMark = char === "." || char === "!" || char === "?";
        const isClauseMark = char === "," || char === ";" || char === ":" || char === "\u2014" || char === "\u2013";
        if (!isSentenceMark && !(firstPiece && isClauseMark)) {
          index += 1;
          continue;
        }
        // A boundary needs whitespace (or the end) after the mark.
        let next = index + 1;
        while (buffer[next] === " " || buffer[next] === "\t" || buffer[next] === "\n") next += 1;
        if (next >= buffer.length) break;
        // A decimal point (3.50) or comma decimal (3,50) is not a boundary.
        if ((char === "." || char === ",") && isDigit(buffer[index - 1]) && isDigit(buffer[next])) {
          index += 1;
          continue;
        }
        // Clause marks only split once the piece has grown past the minimum.
        if (isClauseMark && buffer.length < CLAUSE_MIN) {
          index += 1;
          continue;
        }
        yield buffer.slice(0, next);
        buffer = buffer.slice(next);
        index = 0;
        if (!isClauseMark) firstPiece = false;
      }
    }
    const rest = buffer.trim();
    if (rest) yield rest;
    return outcome as T;
  })();
}

function isDigit(char: string | undefined): boolean {
  return char !== undefined && char >= "0" && char <= "9";
}

/** Minimum gap between two prompt cache primes from one duplex session. */
const WARM_MIN_GAP_MS = 20_000;
const DUPLEX_SAMPLE_RATE = 16000;
/** A met-at-home match already cleared its own bar; memory asks for a number, and this is the one a cleared match counts as. */
const MET_MATCH_CONFIDENCE = 0.9;
/** One embedding per clip: the turn record, the voice verdict and the gate all ask about the same one. */
type SpeakerEmbedding = Awaited<ReturnType<ReturnType<typeof getStackClient>["speakerEmbedding"]>>["data"];
const embeddings = new WeakMap<Float32Array, Promise<SpeakerEmbedding | null>>();
function embeddingData(clip: Float32Array): Promise<SpeakerEmbedding | null> {
  let found = embeddings.get(clip);
  if (!found) { found = requestEmbedding(clip); embeddings.set(clip, found); }
  return found;
}
async function embedClip(clip: Float32Array): Promise<number[] | null> {
  const embedding = (await embeddingData(clip))?.embedding;
  return Array.isArray(embedding) && embedding.length > 0 ? embedding : null;
}
async function requestEmbedding(clip: Float32Array): Promise<SpeakerEmbedding | null> {
  try {
    const form = new FormData();
    form.append("file", new File([encodeWav(clip, DUPLEX_SAMPLE_RATE)], "speech.wav", { type: "audio/wav" }));
    return (await getStackClient().speakerEmbedding(form, { timeoutMs: 10_000 })).data ?? null;
  } catch { return null; }
}
/** The companion's name, else the given device name. No body is the default, so a second body keeps its name (plan C5). */
export function partnerNameFor(actor: PersonRow, deviceName?: string): string {
  return companionInfo(currentCompanionId(actor))?.name || deviceName || "Robot";
}

/** One voice engine for the whole hub, so one measured pace: see DuplexDeps.speechPace. */
const speechPace: { factor: number | null } = { factor: null };

/** A line begun before a wake and ended this soon after it is the call, not the request (a request said in the same breath ends later). */
const CALL_LINE_MS = 1200;

export function makeDuplexDeps(actor: PersonRow, runTurn: RunTurn = runTurnNextStream, deviceId?: string, synthesizeSpeechImpl?: Parameters<typeof makeSynthesizer>[0], opts: { classify?: Parameters<typeof makeAmbientListener>[0]["classify"]; /** Test hook: the addressed judge. */ judge?: AddressedJudge; /** Test hook: the reply model's second look at an overheard line. */ decline?: OverheardDecline; /** Test hook for the Stack Look boundary. */ look?: RecognizeDeps["look"]; find?: RecognizeDeps["find"] } = {}): DuplexDeps {
  const robot = deviceId ? getDeviceById(deviceId) : null;
  const robotDeviceId = robot?.kind === "robot" ? deviceId : undefined;
  let geometry: Geometry | undefined;
  const searchTarget = robotDeviceId ? (request: string, move: (message: import("@/lib/duplexSession").DuplexMessage) => void, shouldStop: () => boolean, say: (line: string) => void): Promise<string> | null => {
    const whereTarget = parseWhereTarget(request);
    const requestedTarget = whereTarget ? `look for the ${whereTarget}` : request;
    // Anyone may ask where a household member is (owner's ruling): only an enrolled face is matched, and only when asked.
    const person = parsePersonSearch(request, searchablePeople(robotDeviceId));
    const target = person ? "person" : parseFindTarget(requestedTarget);
    if (robotVisionMode(robotDeviceId) === "none" || !target) return null;
    if (!geometry) return whereTarget ? whereIs(actor, whereTarget).then((answer) => answer ?? "I can't say where that is.") : null;
    const current = currentPlace(robotDeviceId);
    const offset = robotBearingOffset(robotDeviceId);
    const remembered = current ? rememberedBearing(current.placeId, target) : null;
    let pose: import("@/lib/findThing").Pose | undefined;
    const sourceId = `source-robot-${robotDeviceId.replace(/[^a-z0-9-]/g, "-").toLowerCase()}`;
    if (!person) requestUnknownPrior(target);
    return (async () => {
      if (whereTarget) {
        const answer = await whereIs(actor, whereTarget);
        if (answer) return answer;
      }
      const result = await findThing(target, {
      ...(person ? { name: person.name } : {}),
      geometry,
      aim: async (aim) => {
        const aimId = `aim-${randomSuffix(12)}`;
        const waiting = waitForFindPicture(robotDeviceId, aimId, 15_000);
        move({ type: "command", name: "aim", command_id: "aim", aim_id: aimId, ...(aim.yaw_deg !== undefined ? { yaw_deg: aim.yaw_deg } : {}), ...(aim.pitch_deg !== undefined ? { pitch_deg: aim.pitch_deg } : {}), max_deg_per_s: aim.max_deg_per_s, hold_s: aim.hold_s });
        const result = await waiting;
        if ("jpeg" in result) pose = result.pose;
        return result;
      },
      detect: async (jpeg) => {
        if (person) return (await locatePerson(jpeg, robotDeviceId, person.personId)).map((box) => ({ label: "person", score: 0.9, box }));
        const result = await recognize({ source_id: sourceId, media: { kind: "inline" }, context: { surface: "robot", asker_id: actor.id, want: ["find"], deadline_ms: 4000, learn: false }, find: { queries: [target] } }, jpeg, {
          geometry, pose,
          // Pose is added by the one-shot route result to each AimResult, then copied into this per-call closure below.
          look: opts.look, find: opts.find,
        });
        return wasFindUnavailable(result) ? { detections: [], unavailable: true } : result.objects.flatMap((object) => object.box.length === 4 ? [{ label: object.label, score: object.score, box: object.box as [number, number, number, number] }] : []);
      },
      say,
      shouldStop,
      now: Date.now,
      remembered: () => remembered === null ? null : remembered - offset,
      rememberedPitch: () => current ? rememberedElevation(current.placeId, target) : null,
      hints: () => {
        const robotRadToYaw = (rad: number) => 90 - rad * 180 / Math.PI;
        const learned = learnedTvSnapshot().candidates.filter(([device]) => device === robotDeviceId).map(([, candidate]) => candidate.direction);
        const calibrated = readRobotTvDirections(robotDeviceId).directions.map(robotRadToYaw);
        const prior = priorFor(target);
        return { ...(target === "tv" && (calibrated.length || learned.length) ? { heard: calibrated[0] ?? robotRadToYaw(learned[0]!) } : {}), near: prior.companions.flatMap((word) => { const b = current ? rememberedBearing(current.placeId, word) : null; return b === null ? [] : [b - offset]; }), away: prior.avoid.flatMap((word) => { const b = current ? rememberedBearing(current.placeId, word) : null; return b === null ? [] : [b - offset]; }) };
      },
      verify: async (jpeg, box) => {
        try {
          const meta = await sharp(jpeg).metadata(); if (!meta.width || !meta.height) return "unsure" as const;
          const left = Math.max(0, Math.floor(box[0] * meta.width)), top = Math.max(0, Math.floor(box[1] * meta.height));
          const width = Math.max(1, Math.min(meta.width - left, Math.ceil((box[2] - box[0]) * meta.width))), height = Math.max(1, Math.min(meta.height - top, Math.ceil((box[3] - box[1]) * meta.height)));
          const crop = new Uint8Array(await sharp(jpeg).extract({ left, top, width, height }).jpeg().toBuffer());
          const choices = [target, ...priorFor(target).rivals, "none", "unsure"];
          const answer = await askPictureBytes(crop, "image/jpeg", "Answer only the closed question in strict JSON. Do not describe the image.", `Which one is visible? Choose exactly one: ${choices.join(", ")}. JSON: {"answer":"..."}`);
          const word = answer?.match(/\"answer\"\s*:\s*\"([^\"]+)/)?.[1]?.toLowerCase();
          return word === target ? "yes" as const : word === "none" || priorFor(target).rivals.includes(word ?? "") ? "no" as const : "unsure" as const;
        } catch { return "unsure" as const; }
      },
      sighted: ({ bearing_deg, elevation_deg, looked_deg }) => {
        if (!current) return;
        recordSighting(current.placeId, { views: [], things: bearing_deg === null ? [] : [{ label: target, class: "object", bearing_deg, elevation_deg, source_id: sourceId, box: null }] }, new Date().toISOString(), { offsetDeg: offset, looked: looked_deg, onlyLabels: [target] });
      },
      });
      return result.line;
    })();
  } : undefined;
  // Whoever was last recognized talking to this robot; until then, what is learned belongs to the robot.
  let lastSpeakerId: string | null = null;
  const speech = makeTranscriber(undefined, makeWaitAdapter(() => {
    const speaker = lastSpeakerId ? db.select().from(people).where(eq(people.id, lastSpeakerId)).get() ?? actor : actor;
    return { key: lastSpeakerId ?? `robot:${deviceId ?? actor.id}`, child: audienceBand(speaker) === "child" };
  }));
  // PERCEPT-13: a robot answers in the voice of the language it was just spoken to in, when nobody chose a voice.
  let spoken: string | undefined;
  const languageFloor = newLanguageFloor();    // PERCEPT-53: noise and one word never flip the voice
  const voiceOf = robotDeviceId ? () => voiceForSpeech({ actor, deviceId: robotDeviceId, spoken: companionLanguage(actor, robotCompanionOf(robotDeviceId)?.id, recentRobotTurnBand(robotDeviceId) ?? "child") ?? spoken }) : undefined;
  const liveSynthesize = makeSynthesizer(synthesizeSpeechImpl, voiceOf);
  // COMPANION-PROMPT-01: a fixed holding line is played from audio kept for this voice (leading silence trimmed), so it costs no synthesis when spoken.
  // Anything else, or a line not warmed yet (first turn, voice just changed, engine restarted), is synthesized live as before.
  const holdingKey = (line: string): string => `${voiceOf?.() ?? "default"}|${line}`;
  const synthesize = (sentence: string) => {
    const kept = robotDeviceId ? holdingAudio.get(holdingKey(sentence)) : undefined;
    return kept ? framesOf(kept) : liveSynthesize(sentence);
  };
  let warmingHolding = false;
  /** Fills the kept audio for this companion's holding lines, one at a time, only the ones missing. Errors are swallowed: speech is the fallback. */
  async function warmHolding(): Promise<void> {
    if (!robotDeviceId || warmingHolding || process.env.MAIPAI_ROBOT_HOLDING_LINE === "off") return;
    warmingHolding = true;
    try {
      const flavor = resolvePersona(robotCompanionOf(robotDeviceId)?.id).speech_flavor;
      const pool = HOLDING_LINE_POOLS[flavor && Object.hasOwn(HOLDING_LINE_POOLS, flavor) ? flavor : "plain"];
      for (const line of pool) {
        if (holdingAudio.has(holdingKey(line))) continue;
        try {
          const frames = trimLeadingSilence(await collectFrames(liveSynthesize(line)));
          if (frames.length > 0) holdingAudio.set(holdingKey(line), frames);
        } catch { return; }
      }
    } catch { /* the holding lines are an extra */ } finally { warmingHolding = false; }
  }
  let conversationId: string | undefined;
  /** Wall clock ms of the last prompt cache prime, for the warm throttle. */
  let lastWarmAt = 0;
  let partners: PartnerState = newState(null);
  // Voice separation (docs/design/voice-separation-2027-01-01.md): the waker's voice sample is the bot's, kept in memory across calls.
  const separator = makeVoiceSeparator(robotDeviceId ? { sample: () => wakerSampleFor(robotDeviceId) } : {});
  /** Clips recorded while a busy room was separated without a strong result: mixed audio, which never joins the sample. */
  const mixedClips = new WeakSet<Float32Array>();
  const maySeparate = (): boolean => !!robotDeviceId && robotListens(robotDeviceId, actor);
  /** Lines that could not wait: a separation still running when one arrives is not used. */
  let urgentLines = 0;
  /** The decision last sent on this socket, so the bot hears of a change only. */
  let toldHelp = "";
  /** Two for a crisis signal, one for any other safety hit, else nought. */
  const safetyRank = (text: string): number => {
    const band = speakerAgeBand(actor, new Date());
    const safety = evaluateSafety(text, band, "message");
    if (carriesCrisisSignal(safety) || carriesCrisisSignal(checkSafety(text, { isMinor: isMinorBand(band) }))) return 2;
    return safety.action !== "allow" ? 1 : 0;
  };
  function separate(input: Parameters<NonNullable<DuplexDeps["separate"]>>[0]): Promise<string> | null {
    const token = (reason: string): void => noteTurnStage(input.traceId, "transcribed", { reason });
    const off = (why: "not_robot" | "ambient" | "quiet"): null => { token(`sep:off:${why}`); return null; };
    if (!robotDeviceId) return off("not_robot");
    noteSeparationUse(robotDeviceId, false);
    const state = hearingHelp(robotDeviceId, actor);
    const told = `${state.on}:${state.reason}`;
    if (told !== toldHelp) { toldHelp = told; input.tell?.({ type: "hearing_help", ...state }); }
    // A safety or crisis hit in what the microphone heard never waits: not on its own separation, nor behind an earlier line's.
    const urgent = safetyRank(input.text) > 0;
    if (urgent) { urgentLines += 1; input.hurry?.(); }
    if (state.reason === "ambient") { forgetWakerSample(robotDeviceId); return off("ambient"); }
    const room = busyRoomFor(robotDeviceId);
    if (!state.on) return off("quiet");
    askToInstallSeparation();
    if (urgent) { token("sep:kept:safety"); return null; }
    token(`sep:on:${state.reason}`);
    const urgentBefore = urgentLines;
    const sampled = separator.hasSample();
    return separator.run(input.clip, input.text, { atCap: input.atCap }).then((outcome) => {
      if (sampled && outcome.reason !== "strong") mixedClips.add(input.clip);
      if (outcome.secondVoice !== null) room.afterTurn({ secondVoice: outcome.secondVoice }, Date.now());
      if (outcome.reason === "not_installed") askToInstallSeparation();
      // The name heard only in the microphone's own audio means the separated words are somebody else's.
      const named = (line: string) => calledByName(line, robotNames());
      const kept = !outcome.used ? outcome.reason : urgentLines !== urgentBefore ? "safety" : named(input.text) && !named(outcome.text) ? "name" : null;
      token(kept === null ? "sep:used" : `sep:kept:${kept}`);
      token(`sep_ms:${Math.max(0, Math.round(outcome.ms))}`);
      noteSeparationUse(robotDeviceId, kept === null);
      return kept === null ? outcome.text : input.text;
    });
  }
  /** The body table's name for this robot, so a real Reachy answers to "Reachy" whatever it is stored as (plan C5). */
  const bodyName = (): string | undefined => (robotDeviceId ? bodyOfDevice(robotDeviceId)?.device_name : undefined);
  const name = () => partnerNameFor(actor, bodyName() ?? robot?.name);

  // Talk timing, step 1: one per-robot switch, off by default. Names: the robot's own name and its companion's.
  const robotNames = () => [...new Set([robot?.name, name(), bodyName()].filter((n): n is string => !!n))];
  const addressed = robotDeviceId ? makeAddressedGate({ deviceId: robotDeviceId, names: robotNames, judge: opts.judge ?? judgeAddressed, personId: actor.id }) : null;

  /** Stores a robot setting a spoken command changed, and sends it to the robot, as the settings page does. */
  function tellRobot(deviceId: string, key: string, value: unknown): boolean {
    if (!setValue(actor, `device:${deviceId}`, key, value).ok) return false;
    publishSettingsChanged(`device:${deviceId}`, key, value);
    return true;
  }

  /** A spoken command for this robot, or null. Volume goes through the robot's own robot.volume setting, as the speaker. */
  function robotCommandFor(text: string, deviceId: string) {
    const knownGrownUp = whoByLine.get(text.trim())?.who.speakerEvidence.level === "confirmed";
    if (isOpenPhrase(text, robotNames())) {
      if (knownGrownUp) openToEveryone(deviceId);
      return { messages: [], say: knownGrownUp ? "Okay. For the next three hours I'll chat with anyone." : "Only a grown-up I know by voice can do that." };
    }
    // While the robot is open to everyone, someone it does not recognize cannot work its controls.
    if (isOpenToEveryone(deviceId) && !knownGrownUp) return null;
    const demo = parseDemoCommand(text, robotNames());
    if (demo) return runDemoCommand(demo, { deviceId, mayTurnOn: speakerAgeBand(actor, new Date()) === "adult" && robotControlsOf(deviceId) === "adult" });
    const parsed = parseRobotCommand(text, robotNames());
    if (!parsed) return null;
    return runRobotCommand(parsed, {
      currentVolume: () => {
        const value = getDeviceSettingValue(deviceId, "robot.volume");
        return typeof value === "number" && Number.isFinite(value) ? value : 70;
      },
      setVolume: (level) => setValue(actor, `device:${deviceId}`, "robot.volume", Math.max(VOLUME_FLOOR, level)).ok,
      mute: () => tellRobot(deviceId, ROBOT_MUTED_KEY, true),
      setQuiet: (minutes) => tellRobot(deviceId, ROBOT_QUIET_UNTIL_KEY, minutes > 0 ? new Date(Date.now() + minutes * 60_000).toISOString() : ""),
    });
  }

  /** Primes the prompt cache while the person is still speaking. Fire and
   * forget: never awaited, errors swallowed, at most once per 20 seconds.
   * This only warms the cache; it does not start a reply. */
  function warm(): void {
    const nowMs = Date.now();
    if (nowMs - lastWarmAt < WARM_MIN_GAP_MS) return;
    lastWarmAt = nowMs;
    void prewarmPrefix(actor.id, "spoken").catch(() => undefined);
    void warmHolding();
  }
  async function gate(input: { clip: Float32Array; text: string; sustainedMs: number }): Promise<"take" | "ignore"> {
    const woken = addressed?.wokePending() === true;
    const print = voicePrintAllowed(actor) ? await embedClip(input.clip) : null;
    const verdict = decide(partners, { text: input.text, sustainedMs: input.sustainedMs, print }, name());
    partners = verdict.state;
    // The first line after a wake, over an opening notice or offer, is the person who woke the robot.
    return woken ? "take" : verdict.action;
  }

  /** True when this line is a demo mode command. A sleep request also ends demo mode for this robot. */
  const demoLine = (text: string): boolean => {
    if (!robotDeviceId) return false;
    if (isSleepRequest(text, robotNames())) setDemoMode(robotDeviceId, false);
    return parseDemoCommand(text, robotNames()) !== null;
  };

  /** "Go to sleep" is one of four fixed phrasings. Said on a live line of an open conversation it reaches the bot without the judge,
   * unless the line's own source is a screen or the bot's own voice: a room full of unexplained talk must not leave a bot that cannot be
   * sent to sleep. True when the line was let through here. */
  const sleepAsked = (input: { text: string; overheard?: unknown; traceId?: string | null }, source: SourceLabel & { apply?: () => void }): boolean => {
    if (input.overheard || !robotDeviceId || getDeviceSettingValue(robotDeviceId, "robot.sleep.on_request") === false) return false;
    if (source.source === "screen" || source.source === "own_voice" || !isSleepRequest(input.text, robotNames())) return false;
    source.apply?.();
    noteDecision(input.traceId, { verdict: "answer", reason: "sleep_request", source });
    return true;
  };

  // Rule 6a's turn record exception: words only for an adult's robot, only for a line whose speaker check ran (it fails closed), and never
  // again in this call once a child, teen or unknown-age person's voice has been recognized.
  let minorHeard = false;
  const cleared = new Set<string>();
  const adultRobot = (): boolean => !!robotDeviceId && speakerAgeBand(actor, new Date()) === "adult" && robotControlsOf(robotDeviceId) === "adult";
  const keepWords = (traceId: string): boolean => !minorHeard && cleared.has(traceId) && adultRobot();
  const isAdultVoice = (personId: string): boolean => audienceBand(db.select().from(people).where(eq(people.id, personId)).get() ?? null) === "adult";

  /** Decides whether this line may be kept, and keeps it. It changes no gate result. */
  async function noteHeardWords(traceId: string, text: string, clip: Float32Array): Promise<void> {
    // A second line on the same trace is judged afresh.
    cleared.delete(traceId);
    if (!robotDeviceId) return;
    // Why a line has no words, as a machine token that names no one, so the record can be read back without guessing.
    const off = (reason: "words_off_controls" | "words_off_no_voice_id" | "words_off_voice_rule"): void => noteTurnStage(traceId, "transcribed", { reason });
    if (!adultRobot()) return off("words_off_controls");
    try {
      const heard = await embedClip(clip);
      if (!heard) return off("words_off_no_voice_id");
      const learning = getHouseholdSettingValue(LEARN_AT_HOME_KEY) === true;
      const speaker = (learning ? metSpeakerFor(heard, actor, robotCompanionOf(robotDeviceId)?.id ?? null)?.id : undefined) ?? nameVoice(heard)?.personId;
      if (speaker && !isAdultVoice(speaker)) minorHeard = true;
      if (minorHeard) return off("words_off_voice_rule");
      cleared.add(traceId);
      noteTurnWords(traceId, "heard", text);
    } catch { off("words_off_no_voice_id"); /* a failed check keeps no words */ }
  }

  /** ROBOT-TRACE-01: why the line was or was not taken as meant for this robot, as the gate's own reason word. */
  function noteDecision(traceId: string | null | undefined, verdict: { verdict: string; reason: string; source?: SourceLabel } | null, text?: string): void {
    if (!verdict) return;
    const stage = verdict.verdict === "answer" ? "addressed" as const : "not_addressed" as const;
    noteTurnStage(traceId, stage, { reason: verdict.reason });
    // How the robot's name was read in a line it did not answer (address, about, unsure or none): one fixed token, never a word. It tells a
    // wake phrase the transcriber spelled in a way the name check does not know from a line with no name at all.
    if (stage === "not_addressed" && text !== undefined) noteTurnStage(traceId, stage, { reason: `name:${nameUse(text, robotNames())}` });
    if (verdict.source) noteSource(traceId, verdict.source, stage);
    if (verdict.source && robotDeviceId) afterSourceLine(robotDeviceId, verdict.source, verdict.verdict === "answer");
  }

  /** The turn record's source tokens: the label and each cue behind it. Tokens only: no bearing, no screen kind, no words (rules A1, I2, P2). */
  function noteSource(traceId: string | null | undefined, source: SourceLabel, stage: "addressed" | "not_addressed" = "not_addressed"): void {
    noteTurnStage(traceId, stage, { reason: `src:${source.source}` });
    for (const cue of source.evidence) noteTurnStage(traceId, stage, { reason: `cue:${cue}` });
  }

  /** OVERHEARD-01: who said a kept clip, as far as the hub's own voice matching knows. Nobody matched is strict, like a child. */
  const overheardFor = (turn: { secondsBeforeLook: number; woke?: "soft_word" }, speakerId: string | null): { secondsBeforeLook: number; speakerKnown: boolean; speakerAdult: boolean; speakerId: string | null; woke?: "soft_word" } =>
    ({ secondsBeforeLook: turn.secondsBeforeLook, ...(turn.woke ? { woke: turn.woke } : {}), speakerKnown: speakerId !== null, speakerAdult: speakerId !== null && isAdultVoice(speakerId), speakerId });

  function utteranceGate(input: { text: string; directionRad?: number; evidence?: unknown[]; traceId?: string | null; overheard?: { secondsBeforeLook: number; woke?: "soft_word" }; saidAgoMs?: number }): GateResult {
    if (!robotDeviceId) return input.overheard ? "drop" : "allow";
    if (input.overheard) return "drop"; // a kept clip is judged only by the async gate, which changes nothing before the outcome stands
    setDeviceTurnTrace(robotDeviceId, input.traceId);
    // What the line came from, read without changing anything: a line that stops here is applied here, a line that goes on is labeled by the gate.
    const faces = input.evidence?.length ? summarizeEvidence(input.evidence) : undefined;
    const source = sourceLabelerFor(robotDeviceId).label({ directionRad: input.directionRad, ...(faces ? { evidence: faces } : {}), wakeOpen: addressed?.wokePending() === true, readOnly: true });
    const decision = tvDirectionDropForTurn({ source, deviceId: robotDeviceId, sourceDirectionRad: input.directionRad, text: input.text, actor, robotTalking: true, conversationId, addressedByName: calledByName(input.text, robotNames()) });
    if (decision.calibration) {
      if (input.directionRad !== undefined) updateRobotTvDirection(actor, robotDeviceId, input.directionRad, decision.calibration);
      return "calibrated";
    }
    const seen = addressed?.on() ? faces : undefined;
    if (decision.drop) { source.apply?.(); noteDecision(input.traceId, { verdict: "ignore", reason: "source_screen", source }, input.text); return { action: "drop", reason: "source_screen" }; }
    if (!decision.learn || !addressed) source.apply?.();
    // The safety pass sets `learn`; a line it took over is never judged for address.
    if (input.overheard && (!decision.learn || !addressed)) return "drop"; // a kept clip is answered only after the addressed judgement
    if (!decision.learn || !addressed) return "allow";
    if (!input.overheard && demoLine(input.text)) return "allow";
    if (sleepAsked(input, source)) return "allow";
    const verdict = addressed.decideSync({ text: input.text, ...(input.overheard ? { overheard: overheardFor(input.overheard, null) } : {}), ...(input.directionRad === undefined ? {} : { directionRad: input.directionRad }), ...(seen ? { evidence: seen } : {}), ...(input.saidAgoMs === undefined ? {} : { saidAgoMs: input.saidAgoMs }) });
    noteDecision(input.traceId, verdict, input.text);
    return gateOutcome(verdict);
  }

  /** ONE-WIRE-02: what Home worked out about each utterance's speaker, by the line's own words. The gate RETURNS its evidence and the wrapper
   *  stores that return value, so two gates in flight never share a variable. An entry is consumed once by the reply, is dropped with any
   *  line the gate did not allow, expires, and is replaced by "unknown" when two lines with the same words overlap. */
  type Who = ReturnType<typeof homeSpeakerEvidence>;
  const WHO_HOLD_MS = 30_000;
  /** Lets an answered person line into the waker sample when it is one voice. Runs after the answer is under way: the turn never waits. */
  async function joinSample(clip: Float32Array, voice: Promise<number[] | null>): Promise<void> {
    const print = await voice;
    if (!print || !robotDeviceId || !maySeparate()) return;
    const sample = wakerSampleFor(robotDeviceId);
    const held = sample.vectors().length;
    if (held > 0 && !sample.matches(print)) return; // another voice
    if (held >= BUSY_ROOM.SAMPLE_ENOUGH) { sample.touch(); return; }
    // A household member's enrolled or met voice is known: a minor's or a guest's never joins, whoever's bot this is.
    const known = nameVoice(print) ?? metSpeakerFor(print, actor, robotCompanionOf(robotDeviceId)?.id ?? null);
    const knownId = known ? ("personId" in known ? known.personId : known.id) : null;
    const speaker = knownId ? db.select().from(people).where(eq(people.id, knownId)).get() : null;
    if (speaker && (isGuestRole(speaker.role) || speakerAgeBand(speaker, new Date()) !== "adult")) return;
    if (!(await separationInstalled())) return;
    // The print is of the microphone's own audio: with a second voice in it, it would teach the sample the wrong one.
    // Listening may have been turned off, or the bot removed, while the Stack was asked.
    if ((await isOneVoice(clip)) && getDeviceById(robotDeviceId) && maySeparate()) wakerSampleFor(robotDeviceId).add(print);
  }
  /** A wake (wake word, antenna or a held look) whose first accepted line has not come yet: only that line may teach the waker sample. */
  let wakeUnused = false;
  const whoByLine = new Map<string, { who: Who; memory: HeardMemoryDecision; at: number; /** The line's audio and voice print, for the waker sample, used only once the line is answered. */ waker?: { clip: Float32Array; voice: Promise<number[] | null> } }>();
  const UNKNOWN_WHO: Who = { speakerEvidence: { person: null, basis: "unknown", level: "unknown" }, present: [] };
  async function safetyFirstGate(heard: Parameters<typeof safetyFirstGateInner>[0]): Promise<GateResult> {
    // SOFT-WORD-NAME: the robot's own detector heard its name in this clip; a near hearing of the name where a call puts it is the name.
    const renamed = heard.overheard?.woke === "soft_word" ? softWordName(heard.text, robotNames()) : heard.text;
    const input = renamed === heard.text ? heard : { ...heard, text: renamed };
    const out = await safetyFirstGateAsHeard(input);
    if (input === heard) return out;
    // The line goes on with the name written as the name, so every later step reads it the same way.
    if (out === "allow") return { action: "allow", text: renamed };
    return typeof out === "object" && out.action === "allow" && out.text === undefined ? { ...out, text: renamed } : out;
  }
  async function safetyFirstGateAsHeard(input: Parameters<typeof safetyFirstGateInner>[0]): Promise<GateResult> {
    const key = input.text.trim();
    const mine: { who: Who | null; memory: HeardMemoryDecision; source?: string; voice?: Awaited<ReturnType<typeof computeVoiceVerdict>>; inFloor?: boolean; sleep?: boolean } = { who: null, memory: NO_EVIDENCE };
    // A kept clip touches this table only when it is answered: a dropped clip leaves a live line's entry (even one with the same words) alone.
    if (!input.overheard) whoByLine.delete(key); // nothing from an earlier line with the same words survives into this one, whatever happens next
    // Read before the gate, which ends the wake when it decides the line; taken at once, so a line beside this one cannot take it too.
    const wakeLine = !input.overheard && wakeUnused && addressed?.wokePending() === true;
    if (wakeLine) wakeUnused = false;
    let out: GateResult;
    try {
      out = await safetyFirstGateInner(input, mine);
    } catch (error) {
      if (!input.overheard) whoByLine.delete(key); // a gate that throws leaves unknown evidence behind
      // A kept clip whose gate throws is dropped with no other sign: say so, with the error and no words.
      if (input.overheard) console.warn(`[robot-clip] result=error chars=${input.text.length} named=${calledByName(input.text, robotNames())} error=${error instanceof Error ? error.message.slice(0, 120) : "unknown"}`);
      throw error;
    } finally {
      // The clip's speaker embedding lives only as long as the clip does (rule A2a): released here on every path.
      if (input.overheard) embeddings.delete(input.clip);
    }
    const allowed = out === "allow" || (typeof out === "object" && out.action === "allow");
    // Every kept clip leaves one line with its outcome (tokens only, no words): a clip dropped before the addressed decision left none.
    if (input.overheard) console.info(`[robot-clip] result=${allowed ? "allow" : "drop"} reason=${typeof out === "object" && typeof out.reason === "string" ? out.reason : "none"} chars=${input.text.length} named=${calledByName(input.text, robotNames())} woke=${input.overheard.woke ?? "look"}`);
    const now = Date.now();
    if (wakeLine && !allowed) wakeUnused = true; // a line not accepted leaves the wake for the next
    else if (allowed) wakeUnused = false;
    if (robotDeviceId) {
      const floor = floorFor(robotDeviceId);
      // A line that calls the robot opens the floor (a kept clip too, once it is answered); a line taken inside it keeps it open until its answer ends.
      // A request to sleep closes it: the goodbye is the last thing said.
      if (mine.sleep === true) floor.close("sleep");
      else if (allowed && [input.text, input.heardText ?? input.text].some((line) => calledByName(line, robotNames()))) floor.wake();
      if (allowed) floor.lineTaken();
      // Inside the floor nothing but the robot's own voice may be set aside. This counter must stay 0 (hub-diag shows it).
      else if (mine.inFloor === true && out !== "calibrated" && !(typeof out === "object" && (out.reason === "source_own_voice" || out.reason === "wake_only"))) {
        const why = typeof out === "object" && typeof out.reason === "string" ? out.reason : "drop";
        floor.noteSetAside(why);
        if (input.traceId) noteTurnStage(input.traceId, "not_addressed", { reason: `floor:set_aside:${why}` });
      }
    }
    if (!input.overheard) for (const [line, entry] of whoByLine) if (now - entry.at > WHO_HOLD_MS) whoByLine.delete(line);
    if (!allowed || !mine.who) { if (!input.overheard) whoByLine.delete(key); return out; }
    const overlap = whoByLine.has(key); // two lines with the same words: neither the speaker nor the memory verdict of one may pass to the other
    // The waker sample comes from a live person's accepted line only (never a screen, the bot's own voice or an unknown source); joinSample
    // takes it only when it is one voice and matches the sample already held.
    const wakers = wakeLine && !overlap && mine.source === "person" && !mixedClips.has(input.clip) && mine.voice !== "disagree" && maySeparate();
    whoByLine.set(key, { who: overlap ? UNKNOWN_WHO : mine.who, memory: overlap ? NO_EVIDENCE : mine.memory, at: now, ...(wakers ? { waker: { clip: input.clip, voice: embedClip(input.clip) } } : {}) });
    return out;
  }
  async function safetyFirstGateInner(input: { evidenceAgeS?: number[];  text: string; clip: Float32Array; directionRad?: number; evidence?: unknown[]; traceId?: string | null; overheard?: { secondsBeforeLook: number; woke?: "soft_word" }; saidAgoMs?: number; heardText?: string; backgroundOnly?: boolean }, out: { who: Who | null; memory: HeardMemoryDecision; source?: string; voice?: Awaited<ReturnType<typeof computeVoiceVerdict>>; inFloor?: boolean; sleep?: boolean }): Promise<GateResult> {
    // With voice separation, `text` is what the turn uses and `heardText` what the microphone's own audio was heard to say.
    const heardText = input.heardText ?? input.text;
    const named = !input.overheard && [input.text, heardText].some((line) => nameUse(line, robotNames()) === "address");
    let heardSpeakerId: string | null = null;
    const heardIn = languageHeardDetail(input.text);
    const spokenBefore = spoken;
    // The spoken-language floor learns from a line that stands; a kept clip waits for its outcome like everything else it could change.
    const noteLanguage = (): void => { spoken = nextSpokenLanguage(languageFloor, { text: input.text, ...(heardIn ?? {}) }, String(getHouseholdSettingValue("household.locale") ?? "en")); };
    if (!input.overheard) noteLanguage();
    if (!robotDeviceId) return input.overheard ? "drop" : "allow";
    // The floor (lib/robotFloor.ts), checked first: while it is open, a live line is answered whoever seems to be speaking. A dismissal
    // ("never mind", "thanks") closes it and is then judged by the usual rules. A kept clip is speech from before the wake: never in the floor.
    const floor = floorFor(robotDeviceId);
    if (!input.overheard && floor.isOpen() && isDismissal(input.text, robotNames())) floor.close("dismissed");
    const inFloor = !input.overheard && floor.takes(input.saidAgoMs);
    out.inFloor = inFloor;
    // Inside the floor every line is answered whoever said it, with one exception: a line that held only the speech of a television that
    // never stops, with no voice above it. Answering those turned one wake into two minutes of talk with the television, and the robot's own
    // answers kept it from hearing the person (spoken replay, 2027-01-02). It is set aside and does not renew the floor.
    // A line that was already being said when the robot reported a wake, and ended within a moment of it, is the call itself ("Hey Rivet") and whatever
    // sound came before it, never the request: the request is what the person says next. It gets no answer and the floor stays open
    // (spoken replay, 2027-01-02: such a line was a cut television sentence, its answer played over the request).
    const sinceWake = floor.sinceRobotWakeMs();
    if (inFloor && sinceWake !== null && sinceWake < CALL_LINE_MS && typeof input.saidAgoMs === "number" && input.saidAgoMs > sinceWake) {
      noteDecision(input.traceId, { verdict: "ignore", reason: "wake_only" });
      return { action: "drop", reason: "wake_only" };
    }
    if (inFloor && input.backgroundOnly === true) {
      noteDecision(input.traceId, { verdict: "ignore", reason: "floor_background" });
      return { action: "drop", reason: "floor_background" };
    }
    if (!input.overheard) setDeviceTurnTrace(robotDeviceId, input.traceId);
    if (input.traceId && !input.overheard) await noteHeardWords(input.traceId, input.text, input.clip);
    // The verdict reads the same embedding as the turn record and the gate; whether it asks for one at all is still its own rule.
    const voice = await computeVoiceVerdict({ person: actor, clip: input.clip, sampleRate: DUPLEX_SAMPLE_RATE }, {
      embed: async () => { const data = await embeddingData(input.clip); if (!data) throw new Error("no speaker embedding"); return data; },
    });
    out.voice = voice;
    const seen = addressed?.on() && input.evidence?.length ? summarizeEvidence(input.evidence) : undefined;
    const faces = input.evidence?.length ? summarizeEvidence(input.evidence) : undefined;
    out.who = homeSpeakerEvidence({ voice, faces, lookedRecently: lookedRecently(input.evidence, input.evidenceAgeS), actorId: actor.id, actorRole: actor.role });
    // What the line came from, read without changing anything: a line that stops here is applied here, a line that goes on is labeled by the gate.
    const source = sourceLabelerFor(robotDeviceId).label({ directionRad: input.directionRad, ...(faces ? { evidence: faces } : {}), wakeOpen: addressed?.wokePending() === true, readOnly: true });
    out.source = source.source;
    // Sound from a mapped screen is one strong sign of a busy room: separation is on from the next line.
    if (source.source === "screen") busyRoomFor(robotDeviceId).note({ talkShare: null, talkThroughWake: null, directions: null, screenSound: true, backgroundDbfs: null }, Date.now());
    // HP1 on the two-way socket: with the robot's people gate on, a line is answered only when a live face sat at the voice. No evidence is not a person.
    if (!inFloor && peopleGateOn(robotDeviceId) && !isOpenToEveryone(robotDeviceId) && faces?.faceAtVoice !== true) { console.info("[robot-people-gate] dropped=1"); return "drop"; }
    // The wake phrase alone: the person called and has not asked yet. The floor opens (the robot shows it is listening) and nothing is said.
    if (!input.overheard && onlyWakePhrase(input.text, robotNames())) {
      floor.wake();
      noteDecision(input.traceId, { verdict: "ignore", reason: "wake_only" });
      return { action: "drop", reason: "wake_only" };
    }
    const tvArgs = { source, speakerEvidence: voice === "agree" ? { basis: "voice", level: "confirmed" } : undefined, deviceId: robotDeviceId, sourceDirectionRad: input.directionRad, text: safetyRank(input.text) > safetyRank(heardText) ? input.text : heardText, actor, robotTalking: true, conversationId, addressedByName: inFloor || [input.text, heardText].some((line) => calledByName(line, robotNames())), ...(seen ? { faceAtVoice: seen.faceAtVoice, knownEmpty: seen.noFaceAtVoice } : {}) } as const;
    // The addressed judge (its own engine slot) starts now, beside the TV judge and the speaker embedding, on a live line the checks above have
    // not dropped. It only reads: nothing is decided, recorded or stored until the decision below, and a TV drop cancels the call.
    let cancelJudge: (() => void) | undefined;
    if (!input.overheard && addressed && parseDemoCommand(input.text, robotNames()) === null) {
      const early = tvDirectionDropForTurn(tvArgs);
      if (early.learn && !early.drop) cancelJudge = addressed.prefetch(input.text, input.directionRad); // the early call carries no speech start of its own
    }
    // A kept clip is judged on direction alone, read only: calibration and learning from its words wait for an answered outcome.
    const decision = input.overheard ? tvDirectionDropForTurn(tvArgs) : await automaticTvDirectionDropForTurn(tvArgs);
    if (decision.calibration) {
      if (input.overheard) return "drop";
      if (input.directionRad !== undefined) updateRobotTvDirection(actor, robotDeviceId, input.directionRad, decision.calibration);
      return "calibrated";
    }
    if (decision.drop) { cancelJudge?.(); if (!input.overheard) { source.apply?.(); noteDecision(input.traceId, { verdict: "ignore", reason: "reason" in decision && decision.reason === "content" ? "tv_content" : "source_screen", source }, input.text); } return "reason" in decision && decision.reason === "content" ? "drop" : { action: "drop", reason: "source_screen" }; }
    if (!input.overheard && (!decision.learn || !addressed)) source.apply?.();
    // Everything the line may change (a started task, voice and speaker learning, memory, heard facts) is in `effects`. A live line runs it here.
    // A kept clip (OVERHEARD-01, soft wake word) runs it only after the addressed decision answers it (rule: overheard speech not addressed to
    // the robot is dropped and nothing is stored); until then only the speaker is looked up, with no side effect.
    // Where the voice came from against where the robot saw faces: it weighs the voice-face link (rules I12 and I13).
    const faceBearing = faces?.faceAtVoice === true ? "agrees" as const : faces?.noFaceAtVoice === true ? "disagrees" as const : undefined;
    const voicePlace = voiceFacePlace(input.evidence) ?? undefined;
    // The memory rule for heard speech (heardMemoryGate): one verdict for this line, from evidence other than its words. The steps below that
    // would save something this line said, and the turn that answers it, all follow this verdict. The line is still answered either way.
    const memory = await heardMemoryFor({ source: source.source, faceAtVoice: faces?.faceAtVoice === true, nameAddressed: named || (!!input.overheard && nameUse(input.text, robotNames()) === "address"), knownVoice: voice === "agree", wakeDirection: source.evidence.includes("wake_direction") }, robotDeviceId);
    out.memory = memory;
    traceHeardMemory(input.traceId, memory);
    const effects = async (): Promise<void> => {
      // CL-FOUNDATION (fast loop): what this live person said is checked at the source and written as evidence in the same step, behind
      // `learning.enabled`. The gate already dropped playback and a TV direction before this point; a missed learning never blocks the turn.
      if (robotDeviceId) {
        const identity = voice === "agree" && faces?.faceAtVoice === true ? "two_signal" : voice === "agree" || faces?.faceAtVoice === true ? "single" : "tentative";
        hearLine({
          personId: actor.id, text: input.text, ...(heardIn ? { language: heardIn.language, ...(heardIn.confidence !== undefined ? { languageScore: heardIn.confidence } : {}) } : {}),
          seconds: input.clip.length / DUPLEX_SAMPLE_RATE, live: memory.allow, identity, deviceId: robotDeviceId, encounterId: `${robotDeviceId}:${actor.id}:${new Date().toISOString().slice(0, 13)}`,
          turnId: input.traceId ?? `turn-${Date.now()}`, now: new Date().toISOString(), ...(spokenBefore ? { repliedIn: spokenBefore } : {}),
        });
      }
      // PERCEPT-34: during a live task, hearing "stop" ends it and nothing else is needed; otherwise a "watch me <task>" line starts a
      // task on this robot. startTask refuses children itself. The reply never changes and nothing here blocks.
      if (robotDeviceId && !heardDuringTask(robotDeviceId, input.text)) {
        const what = parseWatchRequest(input.text);
        if (what) startTask({ deviceId: robotDeviceId, personId: actor.id, what });
      }
      // PERCEPT-29 attribution: whose voice is this, among the people met at home? Held for the turn (addressing) and used for memory below.
      // It decides nothing else: the turn still runs as this robot's person, and a guest keeps the child-safe band.
      // PERCEPT-48: a household member who enrolled their voice and opted in is named by it too, with or without the learning switch. The name is
      // for addressing only; a person met at home is tried first, and nothing here changes who the turn runs as or what they may do.
      if (parseNaming(input.text) === null) {
        try {
          const learning = getHouseholdSettingValue(LEARN_AT_HOME_KEY) === true;
          const heard = await embedClip(input.clip);
          let who = learning && heard ? metSpeakerFor(heard, actor, robotCompanionOf(robotDeviceId)?.id ?? null) : null;
          const enrolled = !who && heard ? nameVoice(heard) : null;
          if (enrolled) who = { id: enrolled.personId, name: enrolled.displayName } as typeof who;
          noteSpeaker(robotDeviceId, who);
          heardSpeakerId = who?.id ?? null;
          lastSpeakerId = heardSpeakerId ?? lastSpeakerId;
          // Rule I12: a voice from a television is never linked to a person. Inside the floor a line labeled as a screen is answered, and learns no link.
          if (who && learning && !enrolled && source.source !== "screen") applyLink(noteVoice(robotDeviceId, who.id, faceBearing, voicePlace));
          if (memory.allow && who && learning && !enrolled && saysSomethingLasting(input.text)) rememberForSpeaker({ personId: who.id, confidence: MET_MATCH_CONFIDENCE }, robotCompanionOf(robotDeviceId)?.id ?? null, { text: input.text.trim(), at: new Date().toISOString() });
        } catch { noteSpeaker(robotDeviceId, null); }
      }
      // PERCEPT-29 (rule I12): a naming line heard in this speaker's own voice is learned here, behind one household switch. Errors are swallowed
      // and the gate result never changes.
      if (memory.allow && parseNaming(input.text) !== null) {
        try {
          const metEmbedding = await embedClip(input.clip);
          if (metEmbedding) {
            hearForMeeting({ text: input.text, embedding: metEmbedding, actor, companion: robotCompanionOf(robotDeviceId)?.id ?? null });
            // PERCEPT-50: the voice that just gave its name is also evidence for whose mouth was moving.
            const met = metSpeakerFor(metEmbedding, actor, robotCompanionOf(robotDeviceId)?.id ?? null);
            if (met) applyLink(noteVoice(robotDeviceId, met.id, faceBearing, voicePlace));
          }
        } catch { /* learning a name never blocks a turn */ }
        // PM-R2: the same line names the one face in front of this robot, when remembering is on for it.
        if (robotDeviceId) {
          try {
            hearIntroduction({ deviceId: robotDeviceId, text: input.text, actor, companion: robotCompanionOf(robotDeviceId)?.id ?? null, now: Date.now() });
          } catch { /* naming a face never blocks a turn */ }
        }
      }
      // PERCEPT-52: something lasting said by another household member whose voice is known goes into their own memory, not the robot's person's.
      if (memory.allow && saysSomethingLasting(input.text)) {
        void embedClip(input.clip).then((heard) => { if (heard) noteHeardFact({ text: input.text, embedding: heard, actorId: actor.id, companion: robotCompanionOf(robotDeviceId)?.id ?? null }); }).catch(() => undefined);
      }
    };
    if (!input.overheard) await effects();
    else {
      try {
        const heard = await embedClip(input.clip);
        const learning = getHouseholdSettingValue(LEARN_AT_HOME_KEY) === true;
        const who = learning && heard ? metSpeakerFor(heard, actor, robotCompanionOf(robotDeviceId)?.id ?? null) : null;
        const enrolled = !who && heard ? nameVoice(heard) : null;
        heardSpeakerId = who?.id ?? enrolled?.personId ?? null;
        lastSpeakerId = heardSpeakerId ?? lastSpeakerId;
      } catch { heardSpeakerId = null; }
    }
    // The safety pass sets `learn`; a line it took over is never judged for address.
    if (input.overheard && (!decision.learn || !addressed)) return "drop"; // a kept clip is answered only after the addressed judgement
    if (!decision.learn || !addressed) return "allow";
    if (!input.overheard && demoLine(input.text)) return "allow";
    if (sleepAsked(input, source)) { out.sleep = true; return "allow"; }
    // Rule A6: the turn's speaker embedding is a cue for the addressed gate only (a voice heard before), held in memory, never a name.
    const voicePrint = addressed?.on() ? await embedClip(input.clip) : null;
    const verdict = await addressed.decide({ text: input.text, ...(input.overheard ? { overheard: overheardFor(input.overheard, heardSpeakerId) } : {}), ...(input.directionRad === undefined ? {} : { directionRad: input.directionRad }), ...(seen ? { evidence: seen } : {}), ...(voicePrint ? { voicePrint } : {}), ...(input.saidAgoMs === undefined ? {} : { saidAgoMs: input.saidAgoMs }), ...(input.overheard ? {} : { floorOpen: inFloor }) });
    if (input.overheard) {
      // Judging a kept clip changed nothing (round 4). No judgement at all is never an answer. An answer still faces the check on its words a live
      // line gets before its verdict; a television is dropped and nothing is committed. Only an outcome that stands applies what the clip would change.
      if (verdict === null) return "drop";
      // The check runs read only, for an offer as for an answer; what it would teach the learner is applied inside the commit, never before.
      let learnLater: (() => void) | undefined;
      if (verdict.verdict !== "ignore") {
        // An offer sends no words to a model and teaches nothing: that waits for the person to accept (the joined words are checked then).
        const content = await automaticTvDirectionDropForTurn({ ...tvArgs, readOnly: true, ...(verdict.verdict === "answer" ? {} : { noContentJudge: true }) });
        if (content.drop) return "drop";
        if (verdict.verdict === "answer") learnLater = content.apply;
      }
      // The reply model may decline a line that does not call the robot by name. Nothing is committed, said or kept when it does.
      if (verdict.verdict === "answer" && ![input.text, heardText].some((line) => calledByName(line, robotNames())) && !carriesCrisisSignal(evaluateSafety(input.text, speakerAgeBand(actor, new Date())))) {
        const declined = await (opts.decline ?? modelDeclinesOverheard)({ text: input.text, names: robotNames() }).catch(() => false);
        if (declined) return "drop";
      }
      const final = verdict.commit ? verdict.commit() : verdict;
      if (final.verdict !== "ignore") learnLater?.();
      noteDecision(input.traceId, final, input.text);
      if (final.verdict === "answer") {
        // Answered, so now it is a line like any other: its words (adults only), the spoken language and what it teaches are kept as before.
        noteLanguage();
        if (input.traceId) await noteHeardWords(input.traceId, input.text, input.clip);
        await effects();
      }
      return gateOutcome(final);
    }
    // An accepted offer joined words from a kept clip to this line. They were never judged for this speaker, so they are answered only when this
    // voice is a confirmed one and the joined words pass the same safety and direction check any line gets; otherwise the robot stays quiet.
    if (verdict?.heldClip === true && verdict.answerText !== undefined) {
      const joined = tvDirectionDropForTurn({ ...tvArgs, text: verdict.answerText });
      if (voice !== "agree" || joined.drop || joined.learn !== true) return "drop";
    }
    noteDecision(input.traceId, verdict, input.text);
    return gateOutcome(verdict);
  }

  // Speculative start (owner-approved 2026-12-20, RULES.md rule 9): the turn begins on the edge partial and is held. Its model runs and its
  // tokens are kept here; nothing is spoken, stored or executed until the final words match exactly and every gate has passed, because
  // reply() is only called then. A different final, a crisis, repair or hub-target turn, a failed start, or 20 s of waiting discards it.
  type TurnResult = Awaited<ReturnType<RunTurn>>;
  type HeldRun = { text: string; turnId: string; speakerId: string | null; who: Promise<Who | null>; standing: string; hold: SpeculationHold; controller: AbortController; chunks: string[]; done: boolean; outcome: StreamOutcome | undefined; error: unknown; wake: (() => void) | null; timer: ReturnType<typeof setTimeout>; result: Promise<TurnResult | null>; iterator: AsyncIterator<string> | null };
  let held: HeldRun | null = null;
  const same = (a: string, b: string): boolean => a.trim() === b.trim();
  function discardHeld(kind: "discarded" | "aborted" = "discarded"): void {
    const run = held;
    held = null;
    if (!run) return;
    clearTimeout(run.timer);
    run.hold.resolve(false);
    run.controller.abort();
    void run.iterator?.return?.(undefined as never)?.catch?.(() => undefined);
    noteSpeculation(kind);
  }
  /** The speaker the edge clip proves, by the same check the final line gets; null when it proves nobody, and then the held run carries no evidence. */
  async function edgeWho(heard: EdgeHeard): Promise<Who | null> {
    try {
      const voice = await computeVoiceVerdict({ person: actor, clip: heard.clip, sampleRate: DUPLEX_SAMPLE_RATE }, {
        embed: async () => { const data = await embeddingData(heard.clip); if (!data) throw new Error("no speaker embedding"); return data; },
      });
      const faces = heard.evidence.length ? summarizeEvidence(heard.evidence) : undefined;
      const who = homeSpeakerEvidence({ voice, faces, lookedRecently: lookedRecently(heard.evidence, heard.evidenceAgeS), actorId: actor.id, actorRole: actor.role });
      return who.speakerEvidence.level === "confirmed" ? who : null;
    } catch { return null; } finally { embeddings.delete(heard.clip); } // the print lives only as long as the check (rule A2a)
  }
  /** Everything about the speaker and the room a prompt is built from: a held run is reused only when the final check gives the same. */
  const standingOf = (who: Who | null): string => JSON.stringify([
    who?.speakerEvidence.person ?? null, who?.speakerEvidence.level ?? "unknown", who?.speakerEvidence.basis ?? "unknown", who?.present ?? [],
    robotDeviceId ? turnAgeBand("robot", actor, (who ?? UNKNOWN_WHO).speakerEvidence, new Date(), robotDeviceId) : null,
    robotDeviceId ? isOpenToEveryone(robotDeviceId) : null,
  ]);
  function startHeld(text: string, heard?: EdgeHeard): void {
    if (getHouseholdSettingValue(SPECULATIVE_START_KEY) !== true) return;
    if (text.trim() === "" || wordCount(text) > SPECULATION_MAX_WORDS) return;
    if (held && same(held.text, text)) return;
    discardHeld();
    // A waiting yes or no is answered only by the final words; a held run must not read or clear it.
    if (conversationId && getPendingAsk(conversationId)) return;
    const hold = newSpeculationHold();
    const controller = new AbortController();
    const checking = robotDeviceId && heard && speakerAgeBand(actor, new Date()) === "adult" ? edgeWho(heard) : null;
    const run: HeldRun = { text, turnId: newConversationTurnId(), speakerId: robotDeviceId ? speakerNow(robotDeviceId)?.id ?? null : null, who: checking ?? Promise.resolve(null), standing: standingOf(null), hold, controller, chunks: [], done: false, outcome: undefined, error: undefined, wake: null, iterator: null, result: Promise.resolve(null),
      timer: setTimeout(() => { if (held === run) discardHeld("aborted"); }, SPECULATION_HOLD_MS) };
    (run.timer as { unref?: () => void }).unref?.();
    held = run;
    noteSpeculation("started");
    run.result = (async () => {
      // With no clip to check there is nothing to wait for, and the run starts at once.
      const early = checking ? await checking : null;
      if (held !== run) return null;
      run.standing = standingOf(early);
      const result: any = await runTurn(actor, "robot", text, { spoken: true, conversationId, turnId: run.turnId, signal: controller.signal, speculation: { confirmed: hold.promise }, ...(robotDeviceId ? { deviceId: robotDeviceId, robotName: robot!.name } : {}), ...(early ? { speakerEvidence: early.speakerEvidence, present: early.present } : {}) });
      if (!result?.ok || result.kind !== "stream") { if (held === run) discardHeld("aborted"); return null; }
      if (conversationInCrisis(result.conversationId) || result.cueSuppressed || result.signal?.repair !== "none" || result.signal?.target === "hub") {
        noteSpeculation("refused", "crisis, repair or hub-target turn");
        if (held === run) discardHeld("aborted");
        return null;
      }
      const iterator = result.tokens[Symbol.asyncIterator]() as AsyncIterator<string>;
      run.iterator = iterator;
      void (async () => {
        try {
          for (;;) {
            const step = await iterator.next();
            if (step.done) { run.outcome = step.value as unknown as StreamOutcome; break; }
            run.chunks.push(step.value);
            run.wake?.();
          }
        } catch (error) { run.error = error; }
        run.done = true;
        run.wake?.();
      })();
      async function* replay(): AsyncGenerator<string, StreamOutcome | undefined> {
        let at = 0;
        for (;;) {
          if (at < run.chunks.length) { yield run.chunks[at++]!; continue; }
          if (run.error !== undefined) throw run.error;
          if (run.done) return run.outcome;
          await new Promise<void>((resolve) => { run.wake = resolve; });
        }
      }
      result.tokens = replay();
      return result as TurnResult;
    })().catch(() => { if (held === run) discardHeld("aborted"); return null; });
  }
  /** The held run's result when the final words are exactly its words and it was built for the same speaker and room; otherwise it is
   *  discarded and null comes back. `finalWho` is the final line's confirmed speaker, or null. */
  async function takeHeld(text: string, offerId: string | undefined, visualSeek: boolean, finalWho: Who | null, memory: HeardMemoryDecision): Promise<TurnResult | null> {
    const run = held;
    if (!run) return null;
    const finalSpeakerId = robotDeviceId ? speakerNow(robotDeviceId)?.id ?? null : null;
    if (offerId !== undefined || visualSeek || !same(run.text, text) || (robotDeviceId && run.speakerId !== finalSpeakerId)) { discardHeld(); return null; }
    // A speculative answer is reusable only when its prompt was built with the same speaker evidence, presence, age band and
    // open-to-everyone state: an unknown early speaker never inherits a later identity, and a confirmed one never outlives it.
    await run.who;
    if (held !== run) return null;
    if (run.standing !== standingOf(finalWho)) { discardHeld(); return null; }
    const result = await run.result;
    if (result === null || held !== run) return null;
    held = null;
    clearTimeout(run.timer);
    // The answer was prepared before the final line was judged: it gets the final line's memory verdict before anything it holds back is released.
    noteHeardMemory(run.turnId, memory);
    run.hold.resolve(true);
    noteSpeculation("confirmed");
    return result;
  }

  async function* reply(
    text: string,
    _history: { role: "user" | "assistant"; text: string }[] = [],
    options?: DuplexReplyOptions,
  ): AsyncIterable<string> {
    if (addressed) addressed.robotReplying();
    let spoken = "";
    // ROBOT-LOOK-NOW-01: while look_now waits on the camera the person hears one short line. It is not part of the logged reply.
    let filler: string | null = null;
    let wake: () => void = () => {};
    const slow = new Promise<void>((resolve) => { wake = resolve; });
    const stopListening = robotDeviceId ? onSlowLook(robotDeviceId, (line) => { filler = line; wake(); }) : () => {};
    // HOLDING-LINE-01: the big model is slow with its first words; the small one says a short holding line so the person knows they were heard.
    let started = false;
    const stopHolding = robotDeviceId && process.env.MAIPAI_ROBOT_HOLDING_LINE !== "off"
      ? armHoldingLine({ text, deviceId: robotDeviceId, voice: ((p) => ({ ...p, name: p.display_name }))(resolvePersona(robotCompanionOf(robotDeviceId)?.id)), allow: (line) => speakerAgeBand(actor, new Date()) === "adult" ? !isMinorContentCandidate(line) /* a filler with no time to ask the judge: a fixed line is said instead */ : evaluateReply({ text: line }, speakerAgeBand(actor, new Date())).effective.action === "allow", silent: () => !started, onLine: (line) => { if (filler === null) { filler = line; wake(); } } })
      : () => {};
    // COMPANION-PROMPT-01: the quick reaction, off by default per robot (robot.quick_reaction). The small model writes at most one short reaction; it is spoken only while
    // the main reply has not started, and a first sentence of the reply that repeats it is dropped (cueEcho), so the robot never says the same thing twice.
    const cueEcho = createCueEchoFilter();
    if (robotDeviceId && getDeviceSettingValue(robotDeviceId, QUICK_REACTION_KEY) === true) {
      void quickReaction(actor.id, text).then((cue) => {
        if (cue && cue.immediate && !started && filler === null) { cueEcho.cue(cue.text); filler = cue.text; wake(); }
      }, () => {});
    }
    async function* orFiller<T>(pending: Promise<T>): AsyncGenerator<string, T> {
      await Promise.race([pending.then(() => {}, () => {}), slow]);
      if (filler !== null) {
        const line = filler;
        filler = null;
        started = true;
        yield line;
      }
      return pending;
    }
    let answered: { clip: Float32Array; voice: Promise<number[] | null> } | undefined;
    try {
      const entry = whoByLine.get(text.trim());
      whoByLine.delete(text.trim());
      const who = entry && Date.now() - entry.at <= WHO_HOLD_MS ? entry.who : undefined;
      answered = entry?.waker;
      // No verdict for this line (the gate did not run, or its entry is gone) is no evidence: the turn saves nothing.
      const heardMemory = entry && Date.now() - entry.at <= WHO_HOLD_MS ? entry.memory : NO_EVIDENCE;
      const visualSeek = !!robotDeviceId && isVisualSeekRequest(text);
      if (visualSeek && robotDeviceId) {
        markRobotSeek(robotDeviceId);
        const seeking = runLookNow(robotDeviceId, VISUAL_SEEK_WAIT_MS);
        await Promise.race([seeking.then(() => {}, () => {}), slow]);
        if (filler !== null) {
          const line = filler;
          filler = null;
          started = true;
          yield line;
        }
        await seeking;
      }
      // The turn's id is Home's to give, so what the turn did with the screen can be read back as its answer starts.
      const heldTurnId = held?.turnId;
      const freshTurnId = newConversationTurnId();
      const heldResult = await takeHeld(text, options?.offerId, visualSeek, who?.speakerEvidence.level === "confirmed" ? who : null, heardMemory);
      const result = yield* orFiller(heldResult ? Promise.resolve(heldResult) : runTurn(actor, "robot", text, { spoken: true, conversationId, heardMemory, ...(robotDeviceId ? { deviceId: robotDeviceId, robotName: robot!.name, turnId: freshTurnId } : {}), ...(who ? { speakerEvidence: who.speakerEvidence, present: who.present } : {}), ...(options?.offerId ? { ask_answer: { offer_id: options.offerId, approved: true } } : {}) }));
      const glance = (): void => { if (robotDeviceId) glanceAtTelevision(robotDeviceId, heldResult && heldTurnId ? heldTurnId : freshTurnId); };
      if (!result.ok) {
        spoken = "I could not answer that. Please try again.";
        started = true;
        yield spoken;
        return;
      }
      if (result.kind === "immediate") {
        conversationId = result.value.conversation_id;
        spoken = result.value.reply.text;
        // An answer with no words is not an answer: say nothing here so the session logs it as empty and says its sorry line.
        if (spoken.trim() === "") return;
        started = true;
        glance();
        yield spoken;
        return;
      }
      conversationId = result.conversationId;
      // The mood of the reply, from the turn's own signal, before its first sentence (a robot that declared `reply_mood` shows it; others never see it).
      const mood = replyMoodFor(result.signal?.expressed_emotion);
      if (mood) options?.onMood?.(mood);
      // FEEL-9: the turn raises its cue on the side channel; hand it to the call so the body performs it.
      const passCues = (): void => {
        for (const event of result.status?.drain() ?? []) {
          if (event.type === "cue" && event.cue !== "thinking") options?.onCue?.(robotCue(event.cue, options.directionRad));
        }
      };
      passCues();
      // finalize() logs the turn, so it runs exactly once on every path below.
      let finalized = false;
      let finalValue: ReturnType<typeof result.finalize> | undefined;
      const finalizeOnce = (replyText: string, outcome?: StreamOutcome): typeof finalValue => {
        if (finalized) return finalValue;
        finalized = true;
        finalValue = result.finalize(replyText, outcome);
        return finalValue;
      };
      const iterator = splitSentences(result.tokens)[Symbol.asyncIterator]();
      let fullText = "";
      // REPLY-FILLER-01: praise openers, closing offers and stacked reassurance are cut from what the robot speaks (lib/replyFiller.ts). Never on a turn where the
      // person's words carry a crisis signal, and a household setting turns it off. A held sentence waits at most until its own end.
      const trimFiller = getHouseholdSettingValue(REPLY_FILLER_KEY) !== false && !carriesCrisisSignal(evaluateSafety(text, speakerAgeBand(actor, new Date())));
      const fillerGuard = trimFiller ? createFillerFilter({ onTrim: noteReplyTrim }) : null;
      try {
        for (;;) {
          const step = yield* orFiller(iterator.next());
          if (step.done) {
            const rest = fillerGuard ? fillerGuard.feed(cueEcho.flush()) + fillerGuard.flush() : cueEcho.flush();
            if (rest !== "") { fullText += rest; started = true; glance(); yield rest; }
            const value = finalizeOnce(fullText.trim(), step.value);
            // A package or command answer (what time, a joke, a timer) never streams: the turn holds it as its finished reply. Say it.
            if (fullText.trim() === "") {
              const held = (value?.reply?.speech ?? value?.reply?.text ?? "").trim();
              if (held !== "") { fullText = held; started = true; glance(); yield held; }
              else if (isClosingTurn(result.signal)) { const line = closingLineFor(robotDeviceId ?? actor.id, resolvePersona(robotDeviceId ? robotCompanionOf(robotDeviceId)?.id : undefined)?.speech_flavor); fullText = line; started = true; yield line; } // CLOSING-LINE-01
            }
            break;
          }
          passCues();
          const said = fillerGuard ? fillerGuard.feed(cueEcho.feed(step.value)) : cueEcho.feed(step.value);
          if (said === "") continue;
          fullText += said;
          started = true;
          glance();
          yield said;
        }
      } catch (err) {
        if (err instanceof StreamSafetyRefusal) {
          finalizeOnce(fullText.trim(), err.safety);
          started = true;
          yield safetyRefusalLine(speakerAgeBand(actor, new Date()), err.safety.categories);
        } else {
          const released = fullText.trim();
          if (released !== "") finalizeOnce(released);
          started = true;
          yield "I could not finish that answer. Please try again.";
        }
      } finally {
        spoken = fullText;
        // The consumer stopped early (the person talked over): log what was said.
        finalizeOnce(fullText.trim());
      }
    } finally {
      stopListening();
      stopHolding();
      if (addressed) addressed.robotReplied(spoken);
      if (answered) void joinSample(answered.clip, answered.voice).catch(() => undefined);
    }
  }

  /** PERCEPT-61: the offer Home sent this robot for this person and has not yet had answered; said once, then left to the answer or the expiry. */
  const openingOffer = robotDeviceId ? () => {
    const row = db.select().from(robotOffers)
      .where(and(eq(robotOffers.deviceId, robotDeviceId), eq(robotOffers.personId, actor.id), eq(robotOffers.state, "sent")))
      .orderBy(desc(robotOffers.sentAt)).get();
    if (!row || Date.parse(row.expiresAt) <= Date.now() || spokenOffers.has(row.id)) return null;
    spokenOffers.add(row.id);
    // The line the robot opens with is the robot speaking: the person's next words are a follow-up to it, not a stranger's, so the addressed gate must know.
    if (addressed) { addressed.robotReplying(); addressed.robotReplied(row.nonPersonalLine); }
    return { offerId: row.id, line: row.nonPersonalLine };
  } : undefined;
  /** A notice Home sent this robot as plain text: said once, first, when the notify command woke it. */
  const openingNotice = robotDeviceId ? () => {
    const notice = takeRobotNotice(robotDeviceId, Date.now(), robotQuiet(robotDeviceId));
    // Like the offer: the notice is the robot speaking, so what the person says next is an answer to it and the addressed gate must know.
    if (notice && addressed) { addressed.robotReplying(); addressed.robotReplied(notice.text); }
    return notice;
  } : undefined;
  const ambient = robotDeviceId ? makeAmbientListener({ deviceId: robotDeviceId, person: actor, ...(opts.classify ? { classify: opts.classify } : {}) }) : undefined;
  return {
    ...(robotDeviceId ? { trace: { begin: beginTurnTrace, note: noteTurnStage, keepWords, reply: (id: string, sentence: string) => { if (keepWords(id)) noteTurnWords(id, "reply", sentence); } } } : {}),
    unheardLine: () => unheardLineFor(actor, robotDeviceId ?? null),
    ...(robotDeviceId ? { onPresence: (listener: (present: boolean) => void) => onPresence(robotDeviceId, listener), keepSaying: () => !!conversationId && conversationInCrisis(conversationId) } : {}),
    ...(ambient ? { ambient } : {}),
    ...(openingOffer ? { openingOffer } : {}),
    ...(openingNotice ? { openingNotice } : {}),
    ...(addressed ? { replyPlayed: () => addressed.robotPlayed() } : {}),
    ...(robotDeviceId ? { robotFloor: floorFor(robotDeviceId) } : {}),
    // The line is already said when the robot reports it, so the window after it starts now.
    ...(addressed ? { robotSaid: (text: string) => { addressed.robotReplying(); addressed.robotReplied(text); addressed.robotPlayed(); } } : {}),
    transcribe: speech,
    reply,
    synthesize,
    speechPace,
    now: () => Date.now() / 1000,
    warm,
    warmHolding,
    utteranceGate,
    safetyFirstGate,
    separate,
    snapshot: () => ({ gate: addressed?.snapshot() ?? null, spoken, floor: JSON.stringify(languageFloor) }),
    onSpeech: noteVoiceActivity,
    ...(addressed ? { woke: (directionRad?: number) => { addressed.woke(directionRad); wakeUnused = true; } } : {}),
    // OVERHEARD-01: a clip the robot kept before a look starts a turn only with the switch on, inside the window, and an addressed judgement to read it.
    ...(robotDeviceId && addressed ? { overheard: { accept: (clip: { startedMsAgo: number; endedMsAgo: number }, woke?: "soft_word") => {
      // SOFT-WORD-01: a clip that woke the robot for its name needs robot.wake.soft_word on, not the look-wake switch.
      if (woke === "soft_word" ? !softWordOn(robotDeviceId) || !addressed.on() : getDeviceSettingValue(robotDeviceId, OVERHEARD_ENABLED_KEY) === false || !addressed.on()) return false;
      const window = Number(getDeviceSettingValue(robotDeviceId, OVERHEARD_WINDOW_KEY));
      return clip.endedMsAgo <= (Number.isFinite(window) ? Math.min(10, Math.max(1, window)) : OVERHEARD_DEFAULT_WINDOW_S) * 1000;
    } } } : {}),
    // Look to wake: a held look is a wake only while an admin has it on and the camera is allowed.
    ...(addressed && robotDeviceId ? { stareWoke: () => {
      if (robotLookToWake(robotDeviceId) && robotVisionMode(robotDeviceId) !== "none") { addressed.woke(); wakeUnused = true; }
    } } : {}),
    edge: (text: string, directionRad?: number, heard?: EdgeHeard) => { addressed?.prefetch(text, directionRad); startHeld(text, heard); },
    // Every robot session is asked for its source evidence (a face at the voice, the direction, its own voice). The heard-memory rule
    // reads it for every line, so asking only while "answer when addressed" was on meant a robot with that switch off could never
    // learn a name, a voice or a fact it heard: every line came back "no_evidence".
    wantEvidence: () => robotDeviceId !== undefined,
    ...(robotDeviceId ? { wantsRoom: maySeparate, roomReading: (sample: unknown) => noteRoomReading(robotDeviceId, actor, sample) } : {}),
    ...(robotDeviceId ? { turnOnRequest: true, askForPicture: () => askForPicture(robotDeviceId) } : {}),
    ...(searchTarget ? { searchTarget, isPersonSearch: (text: string) => robotDeviceId !== undefined && parsePersonSearch(text, searchablePeople(robotDeviceId)) !== null, setGeometry: (value: Geometry) => { geometry = value; if (robotDeviceId) rememberGeometry(robotDeviceId, value); } } : {}),
    ...(robotDeviceId ? { robotCommand: (text: string) => robotCommandFor(text, robotDeviceId), muted: () => robotMuted(robotDeviceId) } : {}),
    ...(robotDeviceId && getDeviceSettingValue(robotDeviceId, "robot.sleep.on_request") !== false
      ? { sleepAfterGoodbye: true, sleepNames: robotNames }
      : {}),
    ...(getHouseholdSettingValue("voice.duplex_partner_gate") === true ? { gate } : {}),
    // ONE-WIRE-03: `voice.duplex` off is take-turns on this same socket, never a missing route.
    takeTurns: () => getHouseholdSettingValue("voice.duplex") !== true,
  };
}
