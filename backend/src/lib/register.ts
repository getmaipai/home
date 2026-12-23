import type { ReplyPlan } from "@maipai/spec/gen/ts/reply-plan.js";
import { isChildBand, isTeenBand } from "@/lib/audience";
import type { TurnSignal } from "@maipai/spec/gen/ts/turn-signal.js";
import type { Persona } from "@/lib/persona";
import type { Surface } from "@/lib/turnShared";
import type { SurfaceClass } from "@/lib/surfaceClass";

type Move = keyof ReplyPlan["moves"];
type Status = ReplyPlan["moves"][Move];

export interface PlanInput {
  signal: TurnSignal;
  surface: Surface;
  // Optional, defaulting to "spoken" (today's act table, unchanged) so
  // every existing caller - the retired turn engine's four call sites, the frozen
  // path - compiles and behaves exactly as before with no edit. Only
  // the new path (turnNext.ts) passes "written" or "spoken" explicitly.
  surfaceClass?: SurfaceClass;
  brevity: boolean;
  evidence: { choices: number; sources: number; deliverable: boolean };
  companion: {
    directness: "direct" | "diplomatic";
    engagement: Persona["engagement"];
    vocabulary?: Persona["complexity"];
    complexity?: Persona["complexity"];
    /** NAT-06: low removes the optional move, high allows it; medium or absent changes nothing. */
    social?: Persona["social"];
  };
  band: TurnSignal["age_band"];
  deferred: boolean;
  disclosureWithheld: boolean;
  /** FEEL-2: the last replies were cut off twice in a row, so a spoken reply stays to one short sentence. A typed fact, never a prompt sentence. */
  shorterAfterCutIns?: boolean;
  /** FEEL-3: this turn carries a thread from last time to ask about, so a greeting may spend a second sentence on it. Companion dials can still forbid the question. */
  threadOffered?: boolean;
  /** FEEL-4: the last two follow-up questions were passed over, so this reply asks nothing back. A typed fact, never a prompt sentence. */
  askBackIgnored?: boolean;
  /** FEEL-7: how many words the person said (a count, not a reading). A very short question gets a one-sentence plan. */
  utteranceWords?: number;
  /** FEEL-8: this spoken turn falls inside the speaker's quiet hours, so the reply is short and unplayful. A typed fact, never a prompt sentence. */
  quietManner?: boolean;
}

/** FEEL-7: how many words the person said. */
export function countWords(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

/** FEEL-7: a question of this many words or fewer is answered in one sentence. */
export const SHORT_QUESTION_WORDS = 4;
export const SHORT_QUESTION_MAX_WORDS = 25;

/** FEEL-2: the spoken cap while a person keeps cutting replies off. */
export const CUT_IN_MAX_WORDS = 20;

const moves: Move[] = ["react", "care", "say", "pick", "point", "ask_back", "close", "defer"];

// RESP-01's written budget (state record, "The budget record" is a
// different thing - this is the ReplyPlan's own length budget, the one
// place length is decided, ARCH-LAYERS-01's accepted design). A written
// turn on a typed screen has no act cap: the budget comes from the
// evidence, sized so a fact stays short and a comparison, a list or a
// how-to gets room. Named constants, not inline numbers, so a later
// measurement changes one line each.
const WRITTEN_GREETING_WORDS = 15;
const WRITTEN_GREETING_SENTENCES = 1;
const WRITTEN_CLOSING_WORDS = 8;
const WRITTEN_CLOSING_SENTENCES = 1;
const WRITTEN_BACKCHANNEL_WORDS = 25;
const WRITTEN_BACKCHANNEL_SENTENCES = 2;
const WRITTEN_INFORM_WORDS = 90;
const WRITTEN_INFORM_SENTENCES = 6;
const WRITTEN_COMMISSIVE_WORDS = 40;
const WRITTEN_COMMISSIVE_SENTENCES = 3;
const WRITTEN_DIRECTIVE_WORDS = 160;
const WRITTEN_DIRECTIVE_SENTENCES = 10;
const WRITTEN_QUESTION_WORDS = 220;
const WRITTEN_QUESTION_SENTENCES = 14;
const WRITTEN_QUESTION_EVIDENCE_WORDS = 360;
const WRITTEN_QUESTION_EVIDENCE_SENTENCES = 24;

/** True when the evidence gives a written question room to grow (a
 * comparison, a list, a how-to, a sourced answer) - the same test named
 * in RESP-01: `evidence.sources >= 1`, `evidence.deliverable`, or
 * `evidence.choices >= 2`. */
function writtenQuestionHasRoom(evidence: PlanInput["evidence"]): boolean {
  return evidence.sources >= 1 || evidence.deliverable || evidence.choices >= 2;
}

/** The written budget by act - the evidence-sized table RESP-01 names,
 * with no act cap in the sense the spoken table has one: every number
 * here is generous headroom, not a ceiling tuned for "the way a person
 * talking out loud would." Falls back to the spoken numbers for an act
 * this table doesn't size specially (there are none today; every act
 * the base switch handles gets its own written row).
 *
 * THIN-1A (docs/design/RULES.md rule 5): for an ADULT's written turn
 * these numbers reach nothing any more - nodes/model.ts's max_tokens is
 * the model's own reply ceiling on every round, and planLineAbout()
 * below has never named a count on the written class. The table stays
 * because a teen's typed turn is written-class too and still takes its
 * max_tokens from these words (220 -> 384 tokens, 360 -> 608), and a
 * child's typed turn clamps from them (rule 0: neither loosens here). */
function writtenBudgetFor(act: TurnSignal["primary_act"], evidence: PlanInput["evidence"]): { maxSentences: number; maxWords: number } {
  switch (act) {
    case "greeting":
      return { maxSentences: WRITTEN_GREETING_SENTENCES, maxWords: WRITTEN_GREETING_WORDS };
    case "closing":
      return { maxSentences: WRITTEN_CLOSING_SENTENCES, maxWords: WRITTEN_CLOSING_WORDS };
    case "backchannel":
      return { maxSentences: WRITTEN_BACKCHANNEL_SENTENCES, maxWords: WRITTEN_BACKCHANNEL_WORDS };
    case "inform":
      return { maxSentences: WRITTEN_INFORM_SENTENCES, maxWords: WRITTEN_INFORM_WORDS };
    case "commissive":
      return { maxSentences: WRITTEN_COMMISSIVE_SENTENCES, maxWords: WRITTEN_COMMISSIVE_WORDS };
    case "directive":
      return { maxSentences: WRITTEN_DIRECTIVE_SENTENCES, maxWords: WRITTEN_DIRECTIVE_WORDS };
    case "question":
      return writtenQuestionHasRoom(evidence)
        ? { maxSentences: WRITTEN_QUESTION_EVIDENCE_SENTENCES, maxWords: WRITTEN_QUESTION_EVIDENCE_WORDS }
        : { maxSentences: WRITTEN_QUESTION_SENTENCES, maxWords: WRITTEN_QUESTION_WORDS };
  }
}

export function planFor(input: PlanInput): ReplyPlan {
  const { signal } = input;
  const plan: ReplyPlan["moves"] = Object.fromEntries(moves.map((move) => [move, "forbidden"])) as ReplyPlan["moves"];
  const allow = (...names: Move[]) => names.forEach((name) => { if (plan[name] !== "required") plan[name] = "allowed"; });
  const require = (...names: Move[]) => names.forEach((name) => { plan[name] = "required"; });
  const forbid = (...names: Move[]) => names.forEach((name) => { if (plan[name] !== "required") plan[name] = "forbidden"; });
  const marked = signal.expressed_emotion !== "neutral";
  let playfulness: ReplyPlan["playfulness"] = "allowed";

  // Section 12 part 3: the base table by primary act.
  let maxSentences = 1;
  let maxWords = 30;
  switch (signal.primary_act) {
    case "inform":
      allow("react", "say");
      if (marked) require("react");
      allow("ask_back");
      maxSentences = 2; maxWords = 30;
      break;
    case "question":
      require("say");
      if (input.evidence.choices >= 2) require("pick");
      if (input.evidence.sources >= 1 || input.evidence.deliverable) allow("point");
      maxSentences = input.surface === "robot" ? 1 : 2; maxWords = 60;
      break;
    case "directive":
      require("say");
      if (input.evidence.deliverable) allow("point");
      maxWords = 25;
      break;
    case "commissive":
      require("react"); allow("say"); maxWords = 20;
      break;
    case "greeting":
      require("react"); maxWords = 15;
      if (input.threadOffered) { allow("ask_back"); maxSentences = 2; maxWords = 30; }
      break;
    case "closing":
      require("close"); maxWords = 8; break;
    case "backchannel":
      allow("react", "say"); maxWords = 20; break;
  }

  // RESP-01: the written class has no act cap - the budget comes from
  // the evidence instead, applied on top of the base switch above so
  // every move decided there (require/allow/forbid) stands unchanged;
  // only the length numbers move. `brevity: true` on the written class
  // uses the spoken table for that turn ("shorter" means shorter, not a
  // second written table) - the base switch's own numbers already are
  // that table, so brevity simply skips this override.
  if ((input.surfaceClass ?? "spoken") === "written" && !input.brevity) {
    const written = writtenBudgetFor(signal.primary_act, input.evidence);
    maxSentences = written.maxSentences;
    maxWords = written.maxWords;
  }

  // FEEL-7: a short spoken question (or a child's or teen's typed one; an adult's written chat keeps its room, rule 5) gets a short answer.
  if (signal.primary_act === "question" && input.utteranceWords !== undefined && input.utteranceWords <= SHORT_QUESTION_WORDS
    && ((input.surfaceClass ?? "spoken") === "spoken" || input.band !== "adult") && signal.expressed_emotion !== "sadness" && signal.expressed_emotion !== "fear") {
    maxSentences = 1;
    maxWords = Math.min(maxWords, SHORT_QUESTION_MAX_WORDS);
  }

  // Section 12 part 3: emotion overrides.
  if (signal.expressed_emotion === "sadness" || signal.expressed_emotion === "fear") {
    require("care"); forbid("react");
    playfulness = "forbidden";
  } else if (signal.expressed_emotion === "anger") {
    playfulness = "forbidden";
    if (signal.target === "hub") forbid("react", "say", "pick", "point", "ask_back");
  } else {
    playfulness = "allowed";
  }
  if (signal.emotion_intensity === "high") maxSentences = Math.max(1, maxSentences - 1);
  // FEEL-2: spoken replies only (rule 5 gives an adult's written chat no length cap), and never on a reply that leads with care.
  if (input.shorterAfterCutIns && (input.surfaceClass ?? "spoken") === "spoken" && plan.care !== "required") {
    maxSentences = 1;
    maxWords = Math.min(maxWords, CUT_IN_MAX_WORDS);
  }

  // FEEL-8: night manner. Spoken replies only (an alarm is not a turn and is untouched); a reply that leads with care keeps its room.
  if (input.quietManner && (input.surfaceClass ?? "spoken") === "spoken" && plan.care !== "required") {
    maxSentences = 1;
    maxWords = Math.min(maxWords, SHORT_QUESTION_MAX_WORDS);
    playfulness = "forbidden";
  }

  // Section 12 part 3: companion modulation only removes optional moves.
  if (input.companion.directness === "direct") forbid("react", "point", "ask_back");
  if (input.companion.engagement === "brief") forbid("ask_back");
  if (input.companion.engagement === "balanced") allow("ask_back");
  if (input.companion.engagement === "curious" && (signal.primary_act === "inform" || signal.primary_act === "commissive")) allow("ask_back");
  // ROBOT-VOICE-02: a lively companion reacts first on a spoken turn whatever the act ("tell me a joke" gets "Ooh!" before the joke); only
  // care (sadness, fear), anger at the hub and brevity take that away, because they run on the lines around this one.
  if (input.companion.engagement === "curious" && (input.surfaceClass ?? "spoken") === "spoken" && !input.brevity && plan.care !== "required" && !(signal.expressed_emotion === "anger" && signal.target === "hub")) allow("react");
  // NAT-06: the companion's social baselines. They sit before the brevity and anger rules below so those still win, and before
  // the emotion check on playfulness is applied here (sadness, fear and anger already set it forbidden above and stay so).
  const social = input.companion.social;
  if (social?.humor === "low") playfulness = "forbidden";
  if (social?.warmth === "low") forbid("react");
  if (social?.warmth === "high" && plan.care !== "required" && (signal.primary_act === "inform" || signal.primary_act === "commissive")) allow("react");
  if (social?.initiative === "low") forbid("ask_back");
  if (social?.initiative === "high" && (signal.primary_act === "inform" || signal.primary_act === "commissive")) allow("ask_back");
  // NAT-06b: an explicit "I just need to vent" or "what should I do" decides whether this reply listens or advises. Only the person's
  // own words set it (never tone), and anger at the hub below still wins.
  if (signal.wants_advice === "no") forbid("say", "pick", "point", "ask_back");
  if (signal.wants_advice === "yes" && marked) { allow("say"); maxSentences = Math.max(maxSentences, 3); maxWords = Math.max(maxWords, 60); }
  if (input.brevity) forbid("react", "ask_back");
  if (signal.expressed_emotion === "anger" && signal.target === "hub") {
    plan.react = "forbidden";
    forbid("say", "pick", "point", "ask_back");
  }

  // FEEL-4: ignored twice, so the question is withdrawn for a while (a required question, like a care move, is not this rule's to remove).
  if (input.askBackIgnored) forbid("ask_back");
  // FEEL-3: the thread is offered once, ever, so the one time it is carried the reply asks about it, unless a dial above already took the question away.
  if (input.threadOffered && plan.ask_back === "allowed") require("ask_back");

  // Section 12 part 3 and section 13: protocol, evidence and band fields.
  if (signal.primary_act !== "closing") forbid("close");
  if (input.deferred) require("defer"); else forbid("defer");
  if (signal.primary_act !== "question" || input.evidence.choices < 2) {
    if (plan.pick !== "required") forbid("pick");
  }
  if (input.evidence.sources < 1 && !input.evidence.deliverable && plan.point !== "required") forbid("point");
  if (isChildBand(input.band)) {
    forbid("point"); maxWords = Math.min(maxWords, 40);
  }
  const vocabulary = isChildBand(input.band) ? "simple" : isTeenBand(input.band) ? "standard" : (input.companion.vocabulary ?? input.companion.complexity ?? "standard");
  const explanation_style = isChildBand(input.band) ? "concrete" : isTeenBand(input.band) ? "plain" : "full";
  return {
    moves: plan,
    playfulness,
    max_sentences: maxSentences,
    max_words: maxWords,
    age_band: input.band,
    vocabulary_level: vocabulary,
    explanation_style,
    trusted_adult_move: input.deferred ? "offer_to_ask" : "none",
    content_disclosure: input.disclosureWithheld ? "some_withheld" : "full",
    react_move: null,
  };
}

/** `surfaceClass` optional, defaulting to "spoken" - the same default
 * `PlanInput.surfaceClass` uses, so the retired turn engine's one call site (the
 * frozen path) needs no edit and reads exactly today's wording. On the
 * written class the length clause names no sentence count: a written
 * turn's budget is evidence-sized, not act-capped, so a fixed "one or
 * two sentences" would be a written-register lie the moment it applied
 * to an inform or a directive.
 *
 * The reply floor (owner's rule, 2026-09-23): "as long as it needs,
 * structured where it helps" measured short and flat on a live U4b-2
 * question even with the persona and engagement fixes in place (the
 * model stopped on its own, well under the token ceiling) - "as long
 * as it needs" reads as permission, not an instruction, and an 8B
 * model given permission to be short took it. Restated as the floor
 * itself, in instruction form: as complete as the bare model's own
 * answer, then in the companion's voice. */
/** "a question back", "a question back or a list of tasks", "a question back, a list of tasks or playfulness". */
function joinAlternatives(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} or ${items[items.length - 1]}`;
}

function planLineAbout(plan: ReplyPlan, signal: TurnSignal, surfaceClass: SurfaceClass, about: string): string {
  const act = signal.primary_act === "inform" ? "a statement" : `a ${signal.primary_act}`;
  const emotion = signal.expressed_emotion === "neutral" ? "neutral" : signal.expressed_emotion;
  const required = Object.entries(plan.moves).filter(([, value]) => value === "required").map(([move]) => move.replace("_", " "));
  const forbidden = Object.entries(plan.moves).filter(([, value]) => value === "forbidden").map(([move]) => move);
  const length = `${plan.max_sentences === 1 ? "one" : "one or two"} sentence${plan.max_sentences === 1 ? "" : "s"}`;
  const requirements = required.length ? required.join(", ") : "no required move";
  const bans = [forbidden.includes("ask_back") || required.includes("care") ? "no question" : "", forbidden.includes("point") ? "no tasks" : "", plan.playfulness === "forbidden" ? "no playfulness" : ""].filter(Boolean).join(", ");
  const feeling = required.includes("care") ? "acknowledge the feeling first" : requirements;
  const lead = signal.wants_advice === "no" ? `${feeling === requirements ? "just listen" : feeling}, and do not give advice` : signal.wants_advice === "yes" && required.includes("care") ? `${feeling}, then give the advice they asked for` : feeling;
  // PERSONA-LEAK-01: on the written class the length rule is its own sentence.
  // As a bare fragment inside the comma list the model echoed it as reply text.
  // PERSONA-LEAK-02 (live, 2026-10-17, three replies in one session opened or
  // closed with "No question, no tasks."): the bans fragment leaked the same
  // way, so on the written class it is an instruction sentence too, and the
  // list ends at the lead move.
  if (surfaceClass === "written") {
    const avoid = [forbidden.includes("ask_back") || required.includes("care") ? "a question back" : "", forbidden.includes("point") ? "a list of tasks" : "", plan.playfulness === "forbidden" ? "playfulness" : ""].filter(Boolean);
    const avoidSentence = avoid.length ? `Do not add ${joinAlternatives(avoid)}.` : "Add no unnecessary follow-up.";
    return `${act} about ${about}, ${emotion}, ${signal.emotion_intensity}: ${lead}. ${avoidSentence} Length: answer as completely as you would with no persona at all, then add the companion's voice.`;
  }
  return `${act} about ${about}, ${emotion}, ${signal.emotion_intensity}: ${lead}, ${length}, ${bans || "no unnecessary follow-up"}.`;
}

/** Frozen chat path: preserve its established wording until the platform
 * flip. The turn-machine path uses planLineForTurnMachine() below, which
 * reads the already-classified signal target. */
export function planLine(plan: ReplyPlan, signal: TurnSignal, surfaceClass: SurfaceClass = "spoken"): string {
  return planLineAbout(plan, signal, surfaceClass, "themselves");
}

const LIVELY_VOICE_LINE = "Answer in your own voice, upbeat and friendly: open with a quick happy reaction to what they said, then the answer.";
const LIVELY_NO_REACTION_LINE = "Answer in your own voice, warm and friendly, and start with the answer itself.";
const TIE_IN_LINE = "When what they say now connects to something they told you earlier, bring it back once with a playful remark, using only what they said: never add details, never guess what anyone is doing, never turn something about you, the robot, into something about a person. Do not bring up anything you already mentioned in your last few replies, and most replies bring nothing back.";
/** ROBOT-VOICE-03: the tie-in is offered only on a turn that says something (a statement, a plan or a request). A greeting, a thanks, a
 * "are you there?" or a question about the robot gives it nothing to connect to, and offering it there made the robot bring the same
 * remembered thing up in every short reply. */
const TIE_IN_ACTS: ReadonlySet<TurnSignal["primary_act"]> = new Set(["inform", "commissive", "directive"]);

/** New turn-machine path: name the subject the signal classifier chose,
 * so a world question cannot be prompted as an answer about the speaker
 * (or the companion). */
export function planLineForTurnMachine(plan: ReplyPlan, signal: TurnSignal, surfaceClass: SurfaceClass = "spoken", engagement?: "brief" | "balanced" | "curious", reactionOk = true): string {
  const about = {
    self: "the person asking",
    other: "the other person",
    hub: "this home",
    world: "the world",
    computed: "the calculation",
  }[signal.target];
  const aboutLine = planLineAbout(plan, signal, surfaceClass, about);
  // RECENCY-02 (the robot on Qwen3.6): the plan line is the last thing the model reads, and for a neutral statement it says "no required
  // move" and "no unnecessary follow-up", which cancelled a lively companion's habit of bringing back what the person said earlier. A curious
  // companion's spoken turns carry one more sentence that points the model at what it already has in front of it. Memory use, not voice.
  // ROBOT-VOICE-02 (the real robot, 2026-10-21): the plan line is the last thing read and, with a day of the robot's own short replies in the
  // window, it decided the voice: "say, one sentence, no question, no tasks" got a flat answer from a companion built to be bright. For a lively
  // companion the line now carries the voice itself, except where care leads (sadness, fear) or playfulness is ruled out.
  const lively = surfaceClass === "spoken" && engagement === "curious";
  const tieIn = TIE_IN_ACTS.has(signal.primary_act) ? ` ${TIE_IN_LINE}` : "";
  // DETAIL-04: the forced "happy reaction, then the answer" is a fixed two-part build on every reply. It is said only on a turn that calls for
  // it (a greeting, a marked feeling) and otherwise at most one turn in three; the other turns start with the answer.
  const line = lively
    ? plan.moves.care !== "required" && plan.playfulness !== "forbidden"
      ? reactionOk ? `${aboutLine} ${LIVELY_VOICE_LINE}${tieIn}` : `${aboutLine} ${LIVELY_NO_REACTION_LINE}${tieIn}`
      : `${aboutLine} Stay warm and friendly, never flat.${tieIn}`
    : aboutLine;
  // THIN-0B: a mode control held a record back, so the model is told, and
  // told where to send the question.
  // Turn-machine path only; planLine() above keeps the frozen wording.
  return plan.content_disclosure === "some_withheld" ? `${line} Something you know is held back by this person's controls: do not guess at it or hint at it, say it is one for a parent or trusted adult, and offer to ask them.` : line;
}
