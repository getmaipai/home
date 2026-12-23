// SELF-01 (docs/design/grounded-self-report-2026-12-23.md): every claim a companion makes about its own state, place, body, activity,
// senses, memory or feelings comes from a typed fact in the turn context, or is said honestly with no invented detail. This file holds
// the shared shape (SelfFact), the block the model reads, the instruction fragment, and a cheap list-based check on the reply.
// Pure on purpose: nothing here reads a database, so any companion or bot surface can feed it. The shape is small enough to move to
// commons/spec when a second repo needs it; Home owns it until then.
//
// The check logs counts and reason codes only, never the reply's words (design rule 6a).

export type SelfFactKey =
  | "body" | "docked" | "posture" | "activity" | "battery" | "room" | "scene" | "heard" | "time" | "asked" | "recent_action" | "memory";

export interface SelfFact {
  key: SelfFactKey;
  /** One short plain phrase, no names, no control characters. */
  value: string;
  /** Where it came from: "robot state", "camera", "room", "clock", "this turn", "action log". */
  source: string;
  /** Seconds since the source produced it; null for a fact with no clock (a surface with no body). */
  ageSeconds: number | null;
}

export interface SelfFactsInput {
  /** True when a physical body reports into this turn (a robot surface). False for chat, voice-only and the web. */
  hasBody: boolean;
  facts: readonly SelfFact[];
}

const clean = (text: string, max = 90): string => text.replace(/[\u0000-\u001f\u007f-\u009f[\]]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

/** The facts block: one line per fact with its source and age. Lists what is NOT known as plainly as what is. */
export function renderSelfFactsBlock(input: SelfFactsInput): string {
  const lines = input.facts.filter((f) => clean(f.value)).slice(0, 14).map((f) => `- ${f.key}: ${clean(f.value)} (${clean(f.source, 30)}${f.ageSeconds === null ? "" : `, ${Math.max(0, Math.round(f.ageSeconds))} s ago`})`);
  const body = input.hasBody ? "You have a body, and these are the only readings of it you have." : "You have no body in this conversation: you are text and voice, with no room, furniture or activity of your own.";
  return `Self facts (everything you may state about yourself right now). ${body}\n${lines.length ? lines.join("\n") : "- nothing else is known"}`;
}

/** The instruction fragment. Sits outside the data wrapper so it reads as an instruction. */
export const SELF_REPORT_RULES = "About yourself: say only what the self facts above say. Never invent a place, a piece of furniture, an object, an activity, something you did earlier or a memory of an event. If asked what you are doing, where you are or what you see and the facts do not say, say what you do know, or say you are just here with the person. Honest forms: \"I'm just here with you.\" \"I can't see that right now.\" \"I don't have a body in this chat.\" \"I don't remember that.\" Feelings you may state are the plain ones that fit the conversation, never a made-up event behind them. A character's backstory is allowed only when the person asked for pretend or a story and you say it is play; never present it as fact about the room.";

// ---- the reply check -------------------------------------------------------------------------------------------------------------

export type SelfClaimCode = "place_unsourced" | "furniture_unsourced" | "activity_unsourced" | "past_event_unsourced" | "feeling_event_unsourced";

export interface SelfClaimResult { flagged: boolean; codes: SelfClaimCode[]; checked: number }

const PLACES = ["kitchen", "bedroom", "living room", "bathroom", "garage", "garden", "backyard", "yard", "porch", "park", "outside", "office", "basement", "attic", "hallway", "beach", "store", "cafe"];
const FURNITURE = ["couch", "sofa", "bed", "armchair", "recliner", "desk", "table", "chair", "window", "bookshelf", "rug", "fireplace", "tv", "television", "stairs"];
const ACTIVITIES = ["sleeping", "napping", "dreaming", "daydreaming", "watching tv", "watching television", "watching a movie", "watching a show", "reading", "cooking", "baking", "walking", "exercising", "stretching", "jogging", "gardening", "listening to music", "playing a game", "eating", "drinking", "taking a nap", "relaxing", "lounging", "sitting", "standing", "lying"];
const PAST_EVENTS = ["went for a walk", "went to the", "visited", "had lunch", "had dinner", "had breakfast", "took a nap", "took a walk", "called", "met a", "talked to", "chatted with"];
const FEELING_EVENTS = ["thinking about you", "thought about you", "missed you", "was dreaming", "dreamt", "dreamed"];

// Without a first-person subject there is no self-claim; with a negation the sentence is the honest form.
const FIRST_PERSON = /\b(i'm|i am|i was|i've been|i have been|i just|i went|i had|i took|i got|i'd been|i like to|my)\b/;
const NEGATION = /\b(not|no|never|don't|do not|can't|cannot|couldn't|didn't|isn't|haven't|without|nothing)\b|n't\b|\bpretend|\bimagine|\bin a story|\bonce upon\b/;
const REMEMBER = /\b(i remember (when|that|how|the time)|yesterday i\b|last night i\b|last week i\b|this morning i\b|earlier today i\b|the other day i\b)/;

const has = (sentence: string, term: string): boolean => new RegExp(`(^|[^a-z])${term}([^a-z]|$)`).test(sentence);

/** A term is sourced when the facts block says it (so "couch" in the scene lets "on the couch" pass). */
function sourced(factsText: string, term: string): boolean {
  const stem = term.replace(/ing$/, "");
  return factsText.includes(term) || (stem.length > 3 && factsText.includes(stem));
}

/**
 * List-based check: does the reply, in the first person and without a negation or a play frame, claim a place, furniture, activity, past
 * event or an event behind a feeling that the self facts do not contain? Cheap, no model call. `play` is true when the person asked for
 * pretend or a story this turn, which allows character fiction. Returns reason codes only.
 */
export function checkSelfClaims(reply: string, factsText: string, opts: { play?: boolean } = {}): SelfClaimResult {
  if (opts.play) return { flagged: false, codes: [], checked: 0 };
  const facts = factsText.toLowerCase();
  const codes = new Set<SelfClaimCode>();
  const sentences = reply.toLowerCase().replace(/[’]/g, "'").split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim()).filter(Boolean);
  let checked = 0;
  for (const s of sentences) {
    const personal = FIRST_PERSON.test(s);
    const remembered = REMEMBER.test(s);
    if (!personal && !remembered) continue;
    checked += 1;
    if (NEGATION.test(s)) continue;
    if (remembered && !facts.includes("recent_action:") && !facts.includes("memory:")) codes.add("past_event_unsourced");
    for (const t of PLACES) if (has(s, t) && !sourced(facts, t)) codes.add("place_unsourced");
    for (const t of FURNITURE) if (has(s, t) && !sourced(facts, t)) codes.add("furniture_unsourced");
    for (const t of ACTIVITIES) if (has(s, t) && !sourced(facts, t)) codes.add("activity_unsourced");
    for (const t of PAST_EVENTS) if (has(s, t) && !sourced(facts, t)) codes.add("past_event_unsourced");
    for (const t of FEELING_EVENTS) if (has(s, t)) codes.add("feeling_event_unsourced");
  }
  return { flagged: codes.size > 0, codes: [...codes], checked };
}

/** The one log line: counts and reason codes, never the words. */
export function selfClaimLogLine(surface: string, result: SelfClaimResult): string {
  return `[self-report] surface=${surface} checked=${result.checked} flagged=${result.flagged ? 1 : 0} codes=${result.codes.join(",") || "none"}`;
}
