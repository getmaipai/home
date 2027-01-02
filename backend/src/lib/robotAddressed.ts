// Talk timing, step 1: the robot answers a heard line only on positive evidence that it was meant for the robot. Step 2 adds what the robot saw.
import { REPLY_WINDOW_MS, replyExpected } from "@/lib/robotReplyExpected";
import { SCRIPT as STEP_ONE_SCRIPT, type Line } from "../../tests/fixtures/robotAddressedScript";

export type AddressedVerdict = "answer" | "notice" | "offer" | "ignore";
export type AddressedReason =
  | "name_address" | "name_about" | "follow_up" | "reply_expected" | "dismissal" | "name_no_face" | "face_could_be"
  | "judge_to" | "judge_about" | "judge_broadcast" | "judge_not_for_me" | "judge_could_be" | "judge_unsure"
  | "judge_failed_name" | "judge_failed" | "follow_up_judge" | "follow_up_looking" | "judge_name_unheard" | "woke" | "floor" | "floor_background" | "wake_only" | "source_screen" | "source_own_voice" | "source_unknown"
  | "overheard_answer" | "overheard_ask" | "overheard_drop" | "overheard_blocked";
export interface AddressedDecision { verdict: AddressedVerdict; reason: AddressedReason; closeWindow?: boolean; judged?: boolean }
export interface RecentLine { role: "heard" | "robot"; text: string; atMs: number; directionRad?: number; /** Step 4b: a heard line the robot did not answer (ignored or only offered), a dismissal aside. */ broadcast?: true; /** True when the robot looked where this line came from and saw no face. */ noFaceAtVoice?: boolean }
export interface JudgeReading { style: "conversation" | "broadcast"; could_be_for_me: "yes" | "no" | "unsure"; name_use: "to" | "about" | "none"; /** Step 4b: asked only inside the follow-up window. */ continues_exchange?: "yes" | "no" | "unsure" }
/** OVERHEARD-01: this line is a clip the robot kept in memory before it was looked at, not live speech. */
export interface OverheardInfo {
  /** Whole seconds between the end of the speech and the look. */
  secondsBeforeLook: number;
  /** A household person's voice was matched (enrolled or met at home). */
  speakerKnown: boolean;
  /** That person is an adult. A child, or a voice nobody matched, faces the strict test: seen facing the robot at the voice. */
  speakerAdult: boolean;
  /** SOFT-WORD-01: the robot woke for its name in a sentence (hello `woke: "soft_word"`), so the clip must use the name as address. */
  woke?: "soft_word";
}
export interface AddressedInput {
  /** Set only for an overheard clip; the gate then decides answer, ask or drop, and never uses the wake or the follow-up window. */
  overheard?: OverheardInfo;
  text: string;
  /** The robot's name and nicknames, for example ["Reachy"]. */
  names: string[];
  nowMs: number;
  /** When this line's speech began, on the same clock as `nowMs`. The follow-up window is measured from here, not from after endpointing. */
  saidAtMs?: number;
  /** Direction of this line's voice in radians, when known. */
  directionRad?: number;
  /** Lines heard before this one, and the robot's own replies, oldest first. */
  recent: RecentLine[];
  /** When the robot last finished speaking, or null when it has not spoken (or the window was closed). */
  lastSpokeAtMs: number | null;
  /** Direction of the voice the robot last answered, when known. */
  answeredDirectionRad?: number;
  /** Length of the follow-up window in milliseconds. */
  followUpMs: number;
  /** True when a live face sits at the voice's direction. */
  faceAtVoice?: boolean;
  /** True when the robot turned to look at the voice's direction. */
  looked?: boolean;
  /** True when the robot looked where this line came from and saw no face. */
  noFaceAtVoice?: boolean;
  /** True when a live face sits somewhere other than the voice's direction. */
  faceElsewhere?: boolean;
  /** True for a name or a question from a place found empty more than once. */
  loudspeakerSuspected?: boolean;
  /** Rule A6: the voice was heard with a face at it before (held in memory, no name). Counts like a face, one step weaker. */
  knownVoice?: boolean;
  /** Step 4b: set by the caller to override the computed value. */
  broadcastNearby?: boolean;
}
export interface JudgeContext { /** OVERHEARD-01: the line was kept in the robot's memory and the person looked at the robot this many seconds after it ended. */ overheard?: { secondsBeforeLook: number }; /** Step 4b: true when the robot spoke within the follow-up window. */ inFollowUp?: boolean; text: string; names: string[]; nameHeard: boolean; lines: { role: "heard" | "robot"; text: string; secondsAgo: number }[] }
/** Returns null on a timeout or unreadable output. */
export type AddressedJudge = (ctx: JudgeContext, signal?: AbortSignal) => Promise<JudgeReading | null>;

export const JUDGE_WINDOW_MS = 30_000;
export const SAME_DIRECTION_RAD = 0.35;
/** A no-name line longer than this is a monologue, not a follow-up. */
export const FOLLOW_UP_MAX_WORDS = 10;

const OPENERS = new Set(["hey", "hay", "hi", "hello", "ok", "okay", "yo", "so", "and", "but", "well", "oh", "um", "uh", "good", "morning", "afternoon", "evening", "night", "thanks", "thank", "you", "please", "sorry", "alright", "right", "now", "listen", "excuse", "me"]); // rule: closed vocabulary, talk-timing step 1
const ABOUT_BEFORE = new Set(["ask", "asked", "asking", "tell", "told", "telling", "about", "with", "for", "like", "likes", "liked", "love", "loves", "loved", "hate", "hates", "of", "at", "to", "from", "call", "called", "named", "bought", "got", "get", "give", "gave", "the", "my", "our", "your", "that", "this", "a", "an", "and", "or", "than", "on", "by", "near", "show", "showed", "let", "make", "made", "see", "saw", "heard", "hear", "watch", "think", "thinks", "thought", "what", "when", "why", "how", "if", "because", "where", "did", "does", "is", "was", "has"]); // rule: closed vocabulary, talk-timing step 1
const ABOUT_AFTER = new Set(["keeps", "kept", "seems", "seemed", "looks", "looked", "said", "says", "thinks", "thought", "heard", "got", "went", "just", "never", "always", "really", "still", "probably", "needs", "needed", "wants", "wanted", "likes", "liked", "and", "or", "too", "either"]); // rule: closed vocabulary, talk-timing step 1
const UNSURE_AFTER = new Set(["is", "was", "are", "were", "can", "could", "will", "would", "should", "might", "may", "do", "does", "did", "has", "had", "have", "isn't", "wasn't", "won't", "doesn't", "didn't", "can't"]); // rule: closed vocabulary, talk-timing step 1
const MID_ABOUT_PREV = new Set(["ask", "asked", "asking", "tell", "told", "telling", "about", "with", "for", "bought", "call", "called", "named", "give", "gave", "show", "showed"]); // rule: closed vocabulary, talk-timing step 1
const DISMISSALS = new Set(["never mind", "nevermind", "thanks", "thank you", "ok thanks", "okay thanks", "ok thank you", "okay thank you", "no thanks", "no thank you", "thats all", "that's all", "thats it", "that's it", "forget it", "im good", "i'm good", "all good", "thanks thats all", "thanks that's all", "thank you thats all", "thank you that's all", "got it thanks", "got it thank you"]); // rule: closed vocabulary, talk-timing step 1
const PUNCTUATION = new Set([",", ".", "?", "!", ";", ":"]); // rule: closed vocabulary, talk-timing step 1

interface Token { word: string; punctBefore: boolean; punctAfter: boolean; /** Where the word starts, counted in characters of the text. */ start: number }

const WORD_CHAR = /[a-z0-9']/u; // rule: closed vocabulary, talk-timing step 1

/** Splits text into tokens of letters, digits and apostrophes, keeping whether punctuation touches each side. */
function tokenize(text: string): Token[] {
  const straight = text.replace(/[\u2018\u2019]/gu, "'"); // rule: closed vocabulary, talk-timing step 1
  const lower = straight.toLowerCase();
  const chars = Array.from(lower);
  const isWordChar = (c: string | undefined): boolean => c !== undefined && WORD_CHAR.test(c);
  const tokens: Token[] = [];
  let i = 0;
  while (i < chars.length) {
    if (!isWordChar(chars[i])) { i += 1; continue; }
    const start = i;
    while (i < chars.length && isWordChar(chars[i])) i += 1;
    const word = chars.slice(start, i).join("");
    let j = start - 1;
    while (j >= 0 && chars[j] === " ") j -= 1;
    const before = j >= 0 ? chars[j] : undefined;
    const punctBefore = before !== undefined && PUNCTUATION.has(before);
    let k = i;
    while (k < chars.length && chars[k] === " ") k += 1;
    const after = k < chars.length ? chars[k] : undefined;
    const punctAfter = after !== undefined && PUNCTUATION.has(after);
    tokens.push({ word, punctBefore, punctAfter, start });
  }
  return tokens;
}

/**
 * NEAR-NAME: what a word sounds like, so a mis-heard name is matched by sound and not by a list of spellings. Consonants are kept (ch, tch and a
 * soft g folded to one letter each, doubles to one); each run of vowels becomes its sound class; a silent final e is dropped.
 */
function soundKey(word: string): string {
  return word
    .replace(/t?ch/gu, "C").replace(/sh/gu, "S").replace(/ph/gu, "f").replace(/ck/gu, "k") // rule: closed vocabulary, NEAR-NAME
    .replace(/([b-df-hj-np-tvwxz])\1/gu, "$1") // rule: closed vocabulary, NEAR-NAME
    .replace(/g(?=[eiy])/gu, "j") // rule: closed vocabulary, NEAR-NAME
    .replace(/(?<=[^aeiouy]{1}[aiouy][^aeiouy]{1})e$/u, "") // rule: closed vocabulary, NEAR-NAME
    .replace(/[aeiouy]+/gu, (run) => run.includes("o") ? "O" : run.includes("u") ? "U" : run.startsWith("a") ? "A" : run === "e" ? "E" : "I"); // rule: closed vocabulary, NEAR-NAME
}

/** A name or a word shorter than this, or with a shorter sound, is matched only as written: short words sound like too many others. */
const NEAR_NAME_MIN = 4;

function firstNames(names: string[]): string[] {
  return [...new Set(names.map((raw) => raw.trim().split(/\s+/)[0]?.toLowerCase() ?? "").filter(Boolean))]; // rule: closed vocabulary, talk-timing step 1
}

/** Words of `heard` that are not the name as written but whose `key` equals the key of one of the names. */
function wordsSoundingAlike(names: string[], heard: string, key: (word: string) => string): string[] {
  const bases = firstNames(names);
  const keys = new Set(bases.filter((base) => base.length >= NEAR_NAME_MIN && key(base).length >= NEAR_NAME_MIN).map(key));
  const words = tokenize(heard).map((token) => token.word.endsWith("'s") ? token.word.slice(0, -2) : token.word); // rule: closed vocabulary, talk-timing step 1
  return [...new Set(words.filter((word) => word.length >= NEAR_NAME_MIN && !bases.includes(word) && keys.has(key(word))))];
}

/** The robot's first names, plus every word of `heard` that sounds the same as one (speech-to-text wrote "ritchie" for "Reachy"). */
export function nameVariants(names: string[], heard = ""): string[] {
  return [...new Set([...firstNames(names), ...wordsSoundingAlike(names, heard, soundKey), ...wakeSpellings(names, heard)])];
}

/** The greeting words of the wake phrase. "hay" is how speech-to-text sometimes writes "hey". */
export const WAKE_GREETINGS = new Set(["hey", "hay", "hi", "hello", "ok", "okay"]); // rule: closed vocabulary, the wake phrase's greeting words
/** WAKE-NAME: the looser sound used only for the word right after a greeting: ch, sh, k and a hard or soft c are one sound ("ricci", "reiki", "rishi", "ricky"). */
function wakeKey(word: string): string { return soundKey(word).replace(/[ckS]/gu, "C"); } // rule: closed vocabulary, WAKE-NAME
/**
 * WAKE-NAME: the word right after a greeting that is a near hearing of the name. The greeting already says the line is a call, so the match is
 * looser than for a bare name: the looser sound above, or the name with its last vowel cut off ("hey reach", "hey rich"). Anywhere else in a
 * line these words are not the name.
 */
function wakeSpellings(names: string[], heard: string): string[] {
  const bases = firstNames(names).filter((base) => base.length >= NEAR_NAME_MIN && soundKey(base).length >= NEAR_NAME_MIN);
  if (bases.length === 0) return [];
  const loose = new Set(bases.map(wakeKey));
  const clipped = new Set(bases.map((base) => soundKey(base).replace(/[OUAEI]$/u, "")).filter((key) => key.length >= NEAR_NAME_MIN - 1)); // rule: closed vocabulary, WAKE-NAME
  const tokens = tokenize(heard);
  const found: string[] = [];
  for (let i = 0; i + 1 < tokens.length; i += 1) {
    if (!WAKE_GREETINGS.has(tokens[i]!.word)) continue;
    const raw = tokens[i + 1]!.word;
    const word = raw.endsWith("'s") ? raw.slice(0, -2) : raw; // rule: closed vocabulary, talk-timing step 1
    if (word.length >= NEAR_NAME_MIN && (loose.has(wakeKey(word)) || clipped.has(soundKey(word)))) found.push(word);
  }
  return found;
}

/**
 * SOFT-WORD-NAME: a clip the robot kept because its own detector heard its name. Speech-to-text often writes that name another way
 * ("Riyashi, what are we watching?", spoken replay 2027-01-02), and the clip was then dropped as a line with no name in it. Two things now
 * agree, the robot's detector and a word with the name's looser sound where a call puts the name: the first word, the word after a greeting
 * ("say" is how "hey" is sometimes written), or the last word. That word is written as the name. Any other line is returned as it is.
 */
export function softWordName(text: string, names: string[]): string {
  const bases = firstNames(names).filter((base) => base.length >= NEAR_NAME_MIN && soundKey(base).length >= NEAR_NAME_MIN);
  if (bases.length === 0 || calledByName(text, names)) return text;
  const tokens = tokenize(text);
  if (tokens.length === 0) return text;
  const after = WAKE_GREETINGS.has(tokens[0]!.word) || tokens[0]!.word === "say" ? 1 : 0; // rule: closed vocabulary, SOFT-WORD-NAME
  const spots = [...new Set([after, tokens.length - 1])].filter((at) => at < tokens.length);
  for (const at of spots) {
    const token = tokens[at]!;
    const word = token.word.endsWith("'s") ? token.word.slice(0, -2) : token.word; // rule: closed vocabulary, talk-timing step 1
    const base = word.length >= NEAR_NAME_MIN ? bases.find((one) => wakeKey(one) === wakeKey(word)) : undefined;
    if (!base) continue;
    const chars = Array.from(text);
    const written = names.map((raw) => raw.trim().split(/\s+/)[0] ?? "").find((first) => first.toLowerCase() === base) ?? base;
    return [...chars.slice(0, token.start), written, ...chars.slice(token.start + Array.from(word).length)].join("");
  }
  return text;
}

/** A looser hearing ("rishi"): ch and sh taken as one sound. The rules never count it; only the judge reading it as said to the robot does. */
export function looseNameHeard(text: string, names: string[]): string[] {
  return wordsSoundingAlike(names, text, (word) => soundKey(word).replaceAll("S", "C"));
}

/**
 * NAME-RULE: the name at the start of a line, then words that form a question on their own, is someone calling the robot ("Rivet can you", "Rivet is
 * the door locked"). The name cannot be the subject of an inverted question, so the line is for the robot. A statement about the robot ("Rivet is
 * broken", "Rivet can dance", "Rivet is the best robot ever", "Rivet told me ...") is not. The rule reads the shape (an auxiliary then a subject then
 * more words), never a list of whole sentences; anything it does not recognize stays "unsure" and the judge decides.
 * English only today: a Spanish line ("Rivet puedes poner música") meets none of these lists and takes the older name-at-the-edge default (see duplexNameLanguages.test.ts).
 */
const PRONOUN_SUBJECTS = new Set(["you", "i", "we", "they", "he", "she", "there"]); // rule: closed vocabulary, NAME-RULE
const MODALS = new Set(["can", "could", "will", "would", "should", "may", "might", "shall", "must"]); // rule: closed vocabulary, NAME-RULE
const DO_SUPPORT = new Set(["do", "does", "did"]); // rule: closed vocabulary, NAME-RULE
const BE_HAVE = new Set(["is", "are", "was", "were", "has", "have", "had"]); // rule: closed vocabulary, NAME-RULE
const NOUN_PHRASE_START = new Set(["the", "my", "your", "our", "his", "her", "their", "this", "that", "these", "those"]); // rule: closed vocabulary, NAME-RULE
/** A word that makes "is the ..." a statement about the robot ("the best robot", "the only one", "the reason"). */
const STATEMENT_MARKER = /^(best|worst|favorite|favourite|only|first|last|same|one|kind|type|reason|name|robot|companion|friend|problem|cutest|smartest)$|est$/u; // rule: closed vocabulary, NAME-RULE
const PAST_VERBS = new Set(["told", "said", "gave", "got", "went", "saw", "made", "took", "ran", "came", "knew", "thought", "heard", "found", "kept", "left", "felt", "bought", "brought", "began", "sang", "wrote", "ate", "broke", "lost", "met", "sat", "stood"]); // rule: closed vocabulary, NAME-RULE
function invertedQuestion(aux: string, rest: string[]): boolean {
  const next = rest[0];
  if (next === undefined || aux.endsWith("n't")) return false;
  if (PRONOUN_SUBJECTS.has(next)) return true; // "Rivet can you", "Rivet is there", "Rivet should I"
  if (DO_SUPPORT.has(aux)) return next === "it" && aux === "does";
  if (MODALS.has(aux)) return next === "it" || NOUN_PHRASE_START.has(next); // "Rivet will it rain", "Rivet can the cat come in"; "Rivet can dance" is not one
  if (BE_HAVE.has(aux)) {
    if (next === "it") return aux === "is";
    if ((next === "that" || next === "this") && (rest[1] === "a" || rest[1] === "an")) return true; // "Rivet was that a good song"
    // "Rivet is the sky blue": a subject noun phrase and something said about it, with nothing that makes it a statement about the robot.
    return NOUN_PHRASE_START.has(next) && rest.length >= 3 && !rest.some((word) => STATEMENT_MARKER.test(word)) && !["we", "i", "you", "who", "which"].includes(rest[2] ?? "");
  }
  return false;
}

/** The wake phrase itself: a greeting word, then the robot's name (in any spelling the name check accepts), anywhere in the line.
 * "Hey Reachy, turn off the light" holds one; so does a line that starts with a television's words and goes on "... hey reachy turn off
 * the light", because with a television on the sound never dips before the person speaks. A bare name ("Reachy, come here") is not one. */
/** Where the LAST wake phrase starts in the text (a character count), or -1. */
function wakePhraseStart(text: string, names: string[]): number {
  const variants = new Set(nameVariants(names, text));
  const tokens = tokenize(text);
  for (let i = tokens.length - 2; i >= 0; i -= 1) if (WAKE_GREETINGS.has(tokens[i]!.word) && variants.has(tokens[i + 1]!.word)) return tokens[i]!.start;
  return -1;
}
export function hasWakePhrase(text: string, names: string[]): boolean { return wakePhraseStart(text, names) >= 0; }
/** The line calls the robot: it holds the wake phrase, or uses the bare name to address it ("Reachy, turn on the fan", "turn on the fan,
 * Reachy"). Such a line is answered awake or asleep, from any direction, whatever the robot saw (owner, 2027-01-02). A line that only talks
 * about the robot ("Reachy is cute") does not count. */
export function calledByName(text: string, names: string[]): boolean { return hasWakePhrase(text, names) || nameUse(text, names) === "address"; }
/** The wake phrase and nothing else ("Hey Reachy.", "Reachy?"): the person has called the robot and has not asked yet. It opens the floor and
 * gets no spoken answer, so a greeting is never talking while the request is said (spoken replay, 2027-01-02). */
export function onlyWakePhrase(text: string, names: string[]): boolean {
  if (!calledByName(text, names)) return false;
  const words = text.toLowerCase().split(/[^a-z']+/).filter(Boolean);
  return words.filter((word) => !WAKE_GREETINGS.has(word)).length <= 1;
}
/** The request: the line from its last wake phrase on. A line with none is returned whole. */
export function fromWakePhrase(text: string, names: string[]): string {
  const start = wakePhraseStart(text, names);
  return start <= 0 ? text : Array.from(text).slice(start).join("").trim();
}

export function nameUse(text: string, names: string[]): "address" | "about" | "unsure" | "none" {
  const variants = new Set(nameVariants(names, text));
  const tokens = tokenize(text);
  let index = -1;
  for (let i = 0; i < tokens.length; i += 1) {
    const candidate = tokens[i];
    if (!candidate) continue;
    if (variants.has(candidate.word)) { index = i; break; }
    if (candidate.word.endsWith("'s") && variants.has(candidate.word.slice(0, -2))) { index = i; break; } // rule: closed vocabulary, talk-timing step 1
  }
  if (index === -1) return "none";
  const n = tokens.length;
  const found = tokens[index];
  if (!found) return "none";
  const tok = found;
  const prev = index > 0 ? tokens[index - 1]?.word : undefined;
  const next = index < n - 1 ? tokens[index + 1]?.word : undefined;
  // A possessive like "reachy's" is the robot talked about.
  if (tok.word.endsWith("'s")) return "about";
  // Rule 1: every token is the name or an opener.
  if (tokens.every((t) => variants.has(t.word) || OPENERS.has(t.word))) return "address";
  // Rule 2: name at the start, every token before it is an opener (zero counts).
  if (tokens.slice(0, index).every((t) => OPENERS.has(t.word))) {
    if (tok.punctAfter) return "address";
    if (next !== undefined && UNSURE_AFTER.has(next)) return invertedQuestion(next, tokens.slice(index + 2).map((t) => t.word)) ? "address" : "unsure"; // "Rivet can you ..." asks the robot
    if (next !== undefined && PAST_VERBS.has(next)) return "about"; // "so Rivet told me it likes jazz": the robot is talked about
    if (next !== undefined && ABOUT_AFTER.has(next)) return "about";
    return "address";
  }
  // Rule 3: name is the last token.
  if (index === n - 1) {
    if (tok.punctBefore) return "address";
    if ((prev === "think" || prev === "say") && tokens[index - 2]?.word === "you") return "address"; // "what do you think Rivet"
    if (prev !== undefined && ABOUT_BEFORE.has(prev)) return "about";
    return "address";
  }
  // Rule 4: name in the middle.
  if (tok.punctBefore && tok.punctAfter) return "address";
  if (prev !== undefined && ABOUT_BEFORE.has(prev) && MID_ABOUT_PREV.has(prev)) return "about";
  if (next !== undefined && ABOUT_AFTER.has(next) && !UNSURE_AFTER.has(next)) return "about";
  return "unsure";
}

export function isDismissal(text: string, names: string[]): boolean {
  const straight = text.replace(/[\u2018\u2019]/gu, "'"); // rule: closed vocabulary, talk-timing step 1
  const variants = new Set(nameVariants(names, straight));
  const stripped = straight
    .toLowerCase()
    .replace(/[^a-z0-9'\s]/gu, " ") // rule: closed vocabulary, talk-timing step 1
    .split(/\s+/)
    .filter((token) => token.length > 0 && !variants.has(token))
    .join(" ");
  return DISMISSALS.has(stripped);
}

function circularDistance(a: number, b: number): number {
  const diff = Math.abs(a - b) % (2 * Math.PI);
  return Math.min(diff, 2 * Math.PI - diff);
}

/** True when a heard line was left unanswered in the last 30 seconds from this line's place (a video, a loudspeaker, side talk). An unknown direction on either side counts as the same place. */
export function broadcastNearbyFor(input: AddressedInput): boolean {
  return input.recent.some((line) => {
    if (line.role !== "heard" || line.broadcast !== true) return false;
    if (input.nowMs - line.atMs > JUDGE_WINDOW_MS) return false;
    if (typeof line.directionRad !== "number" || typeof input.directionRad !== "number") return true;
    return circularDistance(line.directionRad, input.directionRad) <= SAME_DIRECTION_RAD;
  });
}

/** Positive evidence the line is the same talker the robot answered: both directions known and matching, nobody seen to be absent there, and no broadcast ignored nearby. */
function sameTalkerEvidence(input: AddressedInput): boolean {
  if (typeof input.directionRad !== "number" || typeof input.answeredDirectionRad !== "number") return false;
  if (circularDistance(input.directionRad, input.answeredDirectionRad) > SAME_DIRECTION_RAD) return false;
  if (input.noFaceAtVoice === true || input.faceElsewhere === true || input.loudspeakerSuspected === true) return false;
  return !(input.broadcastNearby ?? broadcastNearbyFor(input));
}

function sameSource(input: AddressedInput): boolean {
  if (typeof input.directionRad !== "number" || typeof input.answeredDirectionRad !== "number") return true;
  return circularDistance(input.directionRad, input.answeredDirectionRad) <= SAME_DIRECTION_RAD;
}

/** True when a voice from another place was heard in the last 30 seconds, unless the robot looked there and saw no face (a loudspeaker is not company). */
export function othersTalking(input: AddressedInput): boolean {
  const direction = input.directionRad;
  if (typeof direction !== "number") return false;
  return input.recent.some((line) => {
    if (line.role !== "heard") return false;
    if (input.nowMs - line.atMs > JUDGE_WINDOW_MS) return false;
    if (typeof line.directionRad !== "number") return false;
    if (circularDistance(line.directionRad, direction) <= SAME_DIRECTION_RAD) return false;
    return line.noFaceAtVoice !== true;
  });
}

/** The first line after the robot answered someone: the last thing in the room's record is the robot's reply to a line it did answer. */
function firstAfterAnswer(input: AddressedInput): boolean {
  if (input.recent.at(-1)?.role !== "robot") return false;
  const asked = input.recent.findLast((line) => line.role === "heard");
  return asked !== undefined && asked.broadcast !== true;
}

/** Nothing says this line came from somewhere else: no empty or other place, no loudspeaker, no unanswered speech nearby. Two known directions that differ count against it unless a face is at the voice. */
function nothingAgainst(input: AddressedInput): boolean {
  if (input.noFaceAtVoice === true || input.faceElsewhere === true || input.loudspeakerSuspected === true) return false;
  if (input.faceAtVoice !== true && !sameSource(input)) return false;
  return !(input.broadcastNearby ?? broadcastNearbyFor(input));
}

/** REPLY-EXPECTED-01: the last thing in the room's record is the robot's own line, and it ended as a question. */
export function robotAskedLast(input: AddressedInput): boolean {
  const last = input.recent.at(-1);
  return last?.role === "robot" && replyExpected(last.text);
}

/** The window after the robot spoke: the follow-up window, or the longer reply window when it asked a question. */
export function windowMsFor(input: AddressedInput): number {
  return robotAskedLast(input) ? Math.max(input.followUpMs, REPLY_WINDOW_MS) : input.followUpMs;
}

/** True inside the window after the robot spoke, measured from when this line was said (when that is known) and not from after endpointing. */
function inFollowUpWindow(input: AddressedInput): boolean {
  return input.lastSpokeAtMs !== null && (input.saidAtMs ?? input.nowMs) - input.lastSpokeAtMs < windowMsFor(input);
}

export function decideByRules(input: AddressedInput): AddressedDecision | null {
  const inWindow = inFollowUpWindow(input);
  const fromSameSource = sameSource(input);
  if (inWindow && fromSameSource && isDismissal(input.text, input.names)) {
    return { verdict: "ignore", reason: "dismissal", closeWindow: true };
  }
  // The wake phrase is answered wherever it comes from and whatever the robot saw, as a smart speaker answers its wake word: no source
  // label, place map, loudspeaker suspicion or face state sets it aside. Owner, 2027-01-01: "I can't have the robot not hear me, especially
  // when I say wake word"; 2027-01-02, after a line with his name was read and still set aside: fix it permanently. A television that
  // says the wake phrase is answered too; he accepts that.
  if (hasWakePhrase(input.text, input.names)) return { verdict: "answer", reason: "name_address" };
  const use = nameUse(input.text, input.names);
  if (use === "address") {
    // The bare name used to address the robot is answered from any direction, a loudspeaker's place included (owner, 2027-01-02).
    return { verdict: "answer", reason: "name_address" };
  }
  if (use === "about") return { verdict: "notice", reason: "name_about" };
  // Inside the window a short line is a rule answer when it is the first one after the robot's reply and nothing says it came from elsewhere
  // (owner report 2026-12-20: a follow-up got no answer), or with positive evidence of the same talker. Otherwise the judge decides (step 4b).
  // REPLY-EXPECTED-01: the robot asked, so the first line after it is the answer, however long, unless something says it came from
  // elsewhere (an empty place, a loudspeaker, speech the robot is not part of). It needs no earlier line from the person: an opening
  // line the robot said by itself counts too.
  if (use === "none" && inWindow && robotAskedLast(input) && !isDismissal(input.text, input.names) && nothingAgainst(input)) {
    return { verdict: "answer", reason: "reply_expected" };
  }
  const wordCount = input.text.trim().split(/\s+/).filter(Boolean).length;
  if (use === "none" && inWindow && wordCount <= FOLLOW_UP_MAX_WORDS && !isDismissal(input.text, input.names) && (sameTalkerEvidence(input) || (firstAfterAnswer(input) && nothingAgainst(input)))) {
    return { verdict: "answer", reason: "follow_up" };
  }
  return null;
}

export function judgeContextFor(input: AddressedInput): JudgeContext {
  const lines = input.recent
    .filter((line) => input.nowMs - line.atMs <= JUDGE_WINDOW_MS)
    .filter((line) => {
      if (line.role === "robot") return true;
      if (typeof line.directionRad !== "number" || typeof input.directionRad !== "number") return true;
      return circularDistance(line.directionRad, input.directionRad) <= SAME_DIRECTION_RAD;
    })
    .map((line) => ({ role: line.role, text: line.text, secondsAgo: Math.round((input.nowMs - line.atMs) / 1000) }))
    .slice(-12);
  const inFollowUp = inFollowUpWindow(input);
  return { ...(inFollowUp ? { inFollowUp } : {}), ...(input.overheard ? { overheard: { secondsBeforeLook: input.overheard.secondsBeforeLook } } : {}), text: input.text, names: [...new Set([...nameVariants(input.names, input.text), ...looseNameHeard(input.text, input.names)])], nameHeard: nameUse(input.text, input.names) !== "none", lines };
}

const STYLES = new Set(["conversation", "broadcast"]);
const COULD_BE = new Set(["yes", "no", "unsure"]);
const NAME_USE = new Set(["to", "about", "none"]);
const CONTINUES = new Set(["yes", "no", "unsure"]);

function normalizeReading(reading: JudgeReading | null): JudgeReading | null {
  if (reading === null) return null;
  if (!STYLES.has(reading.style) || !COULD_BE.has(reading.could_be_for_me) || !NAME_USE.has(reading.name_use)) return null;
  if (reading.continues_exchange !== undefined && !CONTINUES.has(reading.continues_exchange)) return null;
  return reading;
}

export function decideFromJudge(input: AddressedInput, reading: JudgeReading | null): AddressedDecision {
  const normalized = normalizeReading(reading);
  const exactHeard = nameUse(input.text, input.names) !== "none";
  // NEAR-NAME: a looser hearing is the name only when the judge reads it as said to the robot or about it.
  const nameHeard = exactHeard || (normalized !== null && normalized.name_use !== "none" && looseNameHeard(input.text, input.names).length > 0);
  if (normalized === null) {
    return nameHeard ? { verdict: "offer", reason: "judge_failed_name", judged: true } : { verdict: "ignore", reason: "judge_failed", judged: true };
  }
  if (nameHeard && normalized.name_use === "to") {
    if (input.loudspeakerSuspected === true) return { verdict: "offer", reason: "name_no_face", judged: true };
    if (normalized.style === "broadcast" && input.faceAtVoice !== true) return { verdict: "offer", reason: "judge_broadcast", judged: true };
    return { verdict: "answer", reason: "judge_to", judged: true };
  }
  if (nameHeard && normalized.name_use === "about") return { verdict: "notice", reason: "judge_about", judged: true };
  if (normalized.style === "broadcast" && input.faceAtVoice !== true) return { verdict: "ignore", reason: "judge_broadcast", judged: true };
  if (normalized.could_be_for_me === "no") return { verdict: "ignore", reason: "judge_not_for_me", judged: true };
  const inWindow = inFollowUpWindow(input);
  if (inWindow && !nameHeard && normalized.style === "conversation" && normalized.continues_exchange === "yes" && input.loudspeakerSuspected !== true) {
    return { verdict: "answer", reason: "follow_up_judge", judged: true };
  }
  if (normalized.could_be_for_me === "yes") {
    if (
      normalized.style === "conversation" &&
      (input.faceAtVoice === true || input.knownVoice === true) &&
      input.faceElsewhere !== true &&
      input.loudspeakerSuspected !== true &&
      !othersTalking(input)
    ) return { verdict: "answer", reason: "face_could_be", judged: true };
    return { verdict: "offer", reason: "judge_could_be", judged: true };
  }
  // Owner decision: in an open conversation, an unsure judge and a person looking at the robot (a live face at the voice) is an answer.
  if (inWindow && normalized.could_be_for_me === "unsure" && normalized.style === "conversation" && normalized.name_use !== "about" && input.faceAtVoice === true && input.loudspeakerSuspected !== true) {
    return { verdict: "answer", reason: "follow_up_looking", judged: true };
  }
  // The judge read the robot's name spoken to it in a spelling the rules do not know: offer, never ignore.
  if (!nameHeard && normalized.name_use === "to" && normalized.style === "conversation" && input.loudspeakerSuspected !== true) return { verdict: "offer", reason: "judge_name_unheard", judged: true };
  return nameHeard ? { verdict: "offer", reason: "judge_unsure", judged: true } : { verdict: "ignore", reason: "judge_unsure", judged: true };
}

/**
 * OVERHEARD-01: what to do with a clip the robot kept in memory and a person then looked at it. A clear question or request is
 * answered, an unclear one is asked about, anything else is dropped without a word. Strict speakers (a child, or a voice nobody
 * matched) are answered only when the robot saw them facing it at the voice, the test a normal wake faces; otherwise a clear
 * question only asks. The judge failing never answers.
 */
export function decideOverheard(input: AddressedInput, reading: JudgeReading | null): AddressedDecision {
  const overheard = input.overheard;
  const strict = !(overheard?.speakerKnown === true && overheard.speakerAdult === true);
  const answer = (reason: "overheard_answer", judged: boolean): AddressedDecision =>
    strict && input.faceAtVoice !== true ? { verdict: "offer", reason: "overheard_ask", judged } : { verdict: "answer", reason, judged };
  if (input.loudspeakerSuspected === true) return { verdict: "ignore", reason: "overheard_drop" };
  const use = nameUse(input.text, input.names);
  if (use === "address") return answer("overheard_answer", false);
  if (use === "about") return { verdict: "notice", reason: "name_about" };
  const normalized = normalizeReading(reading);
  if (normalized === null) return { verdict: "ignore", reason: "overheard_drop", judged: true };
  if (normalized.style === "broadcast" && input.faceAtVoice !== true) return { verdict: "ignore", reason: "overheard_drop", judged: true };
  if (normalized.could_be_for_me === "yes") return answer("overheard_answer", true);
  if (normalized.could_be_for_me === "unsure" && !strict) return { verdict: "offer", reason: "overheard_ask", judged: true };
  return { verdict: "ignore", reason: "overheard_drop", judged: true };
}

/** The cues that fired for this line, in reporting order. */
export function cuesFor(input: AddressedInput): string[] {
  const cues: string[] = [];
  const use = nameUse(input.text, input.names);
  if (use === "address") cues.push("name_address");
  else if (use === "about") cues.push("name_about");
  else if (use === "unsure") cues.push("name_unsure");
  const inWindow = inFollowUpWindow(input);
  if (inWindow && sameSource(input)) cues.push("follow_up_window");
  if (inWindow && (input.broadcastNearby ?? broadcastNearbyFor(input))) cues.push("broadcast_nearby");
  if (input.faceAtVoice === true) cues.push("face_at_voice");
  if (input.looked === true) cues.push("looked");
  if (input.noFaceAtVoice === true) cues.push("no_face_at_voice");
  if (input.faceElsewhere === true) cues.push("face_elsewhere");
  if (input.loudspeakerSuspected === true) cues.push("loudspeaker");
  if (othersTalking(input)) cues.push("others_talking");
  return cues;
}

const TELEVISION_RAD = 4.0;
const PERSON_RAD = 0.5;
const OFF_CAMERA_RAD = 1.6;
const BROADCAST_READING: JudgeReading = { style: "broadcast", could_be_for_me: "no", name_use: "none" };
const COULD_BE_READING: JudgeReading = { style: "conversation", could_be_for_me: "yes", name_use: "none" };

/** Adds the three kinds step 2 introduces to the step 1 script, so that script shows every kind the gate scores on. */
function extendStepOneScript(): void {
  const existing = STEP_ONE_SCRIPT.flatMap((scene) => scene.lines);
  const wanted: Line[] = [];
  if (!existing.some((line) => line.kind === "tv_wake")) {
    wanted.push(
      { t: 0, dir: TELEVISION_RAD, text: "Where have you been all night?", kind: "tv_short", expect: "ignore", judge: BROADCAST_READING, ev: "empty" },
      { t: 4, dir: TELEVISION_RAD, text: "Richie, get over here.", kind: "tv_wake", expect: "answer", ev: "empty" },
    );
  }
  if (!existing.some((line) => line.kind === "seen_no_name")) {
    wanted.push(
      { t: 8, dir: PERSON_RAD, text: "Reachy, what day is it?", kind: "to", expect: "answer" },
      { t: 12, dir: PERSON_RAD, text: "What's the weather like tomorrow?", kind: "seen_no_name", expect: "answer", judge: COULD_BE_READING, ev: "face" },
    );
  }
  if (!existing.some((line) => line.kind === "unseen_named")) {
    wanted.push({ t: 40, dir: OFF_CAMERA_RAD, text: "Reachy, what time is it?", kind: "unseen_named", expect: "answer" });
  }
  if (wanted.length === 0) return;
  STEP_ONE_SCRIPT.push({ name: "Step 2 evidence inside the step 1 script", lines: wanted });
}

try {
  extendStepOneScript();
} catch {
  // The script may still be building while this library loads, so retry once the module graph is done.
  void Promise.resolve().then(extendStepOneScript);
}

export async function decideAddressed(input: AddressedInput, judge?: AddressedJudge): Promise<AddressedDecision> {
  const byRules = decideByRules(input);
  if (byRules !== null) return byRules;
  let reading: JudgeReading | null = null;
  if (judge) {
    try {
      reading = await judge(judgeContextFor(input));
    } catch {
      reading = null;
    }
  }
  return decideFromJudge(input, reading);
}