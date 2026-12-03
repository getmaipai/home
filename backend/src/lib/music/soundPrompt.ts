// SOUND-PROMPT-01: a thin sound request ("dog barking") is expanded deterministically into subject, count, environment, distance,
// texture and "no music, no voice" before it reaches the engine. The card keeps the person's own words (`asked`).
export type SoundKind = "event" | "ambience";
export interface SoundPromptOptions {
  maxChars: number; seconds?: number; loop?: boolean;
  /** Optional model rewrite of the expanded prompt. Not used by default; a null or thrown result keeps the deterministic prompt. */
  rewrite?: (prompt: string) => Promise<string | null>;
}
export interface SoundPromptResult { prompt: string; asked: string | undefined; expanded: boolean; seconds: number; kind: SoundKind }

export const SOUND_CLOSING = "No music, no voice.";
const HARD_CAP = 600;
const LOOP_SECONDS = 15;
const UNCHANGED_SECONDS = 5;

interface Row {
  keys: RegExp; kind: SoundKind; seconds: number;
  /** The default count; null for a steady ambience that has none. */
  count: number | null;
  /** Singular noun for a counted event; footsteps and the like keep the person's words instead. */
  noun?: string; keepWords?: boolean; subject?: string;
  environment: string; distance: string; texture: string;
}
const ROWS: Row[] = [
  { keys: /\bbark/, kind: "event", seconds: 4, count: 1, noun: "dog bark", environment: "in a quiet backyard", distance: "medium", texture: "clear, dry, natural recording" },
  { keys: /\bknock/, kind: "event", seconds: 3, count: 3, noun: "knock", environment: "on a solid wooden door indoors", distance: "close", texture: "dry, woody, natural recording" },
  { keys: /\bdoor|\bslam/, kind: "event", seconds: 3, count: 1, noun: "door slam", environment: "in a quiet house", distance: "medium", texture: "solid, woody, natural recording with a short room tail" },
  { keys: /\bglass|\bshatter/, kind: "event", seconds: 4, count: 1, noun: "glass break", environment: "in a quiet kitchen", distance: "close", texture: "sharp, bright, natural recording with small falling shards" },
  { keys: /\bfootstep|\bwalking\b|\bsteps\b/, kind: "event", seconds: 5, count: 4, keepWords: true, noun: "steps", environment: "outdoors", distance: "medium", texture: "crisp, natural recording" },
  { keys: /\bthunder/, kind: "event", seconds: 5, count: 1, noun: "thunder clap", environment: "outdoors under a stormy sky", distance: "far", texture: "deep, rolling, natural recording" },
  { keys: /\bclick|\bbeep|\bswitch\b/, kind: "event", seconds: 3, count: 1, noun: "click", environment: "in a quiet room", distance: "close", texture: "crisp, dry, clean recording" },
  { keys: /\brain|\bdrizzle|\bstorm/, kind: "ambience", seconds: 20, count: null, subject: "steady rain falling", environment: "outdoors on a roof and the ground", distance: "medium", texture: "soft, continuous, natural recording" },
  { keys: /\bwind|\bbreeze|\bgust/, kind: "ambience", seconds: 20, count: null, subject: "wind blowing", environment: "outdoors in an open field", distance: "medium", texture: "soft, continuous, natural recording" },
  { keys: /\bocean|\bwave|\bsea\b|\bbeach|\bsurf/, kind: "ambience", seconds: 25, count: null, subject: "ocean waves rolling in", environment: "on a sandy beach", distance: "medium", texture: "soft, washing, continuous natural recording" },
  { keys: /\bcrowd|\bpeople\b|\bchatter|\bmurmur|\bcafe\b/, kind: "ambience", seconds: 15, count: null, subject: "a crowd murmuring with no words made out", environment: "in a large indoor space", distance: "medium", texture: "warm, continuous, natural recording" },
  { keys: /\bbirds?\b|\bwoods\b|\bjungle|\bcricket/, kind: "ambience", seconds: 20, count: null, subject: "birds and insects calling", environment: "in a forest", distance: "medium", texture: "airy, continuous, natural recording" },
  { keys: /\bfire\b|\bcrackl|\bflame|\bcampfire|\bfireplace/, kind: "ambience", seconds: 15, count: null, subject: "a fire crackling", environment: "in a quiet room", distance: "close", texture: "warm, soft, continuous natural recording" },
];
const FALLBACK: Row = { keys: /$^/, kind: "event", seconds: 4, count: 1, keepWords: true, environment: "in a quiet room", distance: "medium", texture: "clean, natural recording" };

const DISTANCE_WORDS = /\b(close|far|distant|near)\b/;
const ENVIRONMENT_WORDS = /\b(room|street|forest|kitchen|outdoors|indoors)\b/;
const NUMBER_WORDS: Record<string, number> = { one: 1, a: 1, an: 1, single: 1, two: 2, couple: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const SPOKEN = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];

const fold = (text: string) => text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const wordsOf = (text: string) => text.split(/\s+/).filter(Boolean);
const numeral = (n: number) => (n >= 0 && n < SPOKEN.length ? SPOKEN[n]! : String(n));

function countIn(folded: string): number | null {
  const digit = folded.match(/\b(\d{1,2})\b/);
  if (digit) { const n = Number(digit[1]); if (n >= 1) return n; }
  for (const word of wordsOf(folded)) if (word in NUMBER_WORDS && !["a", "an"].includes(word)) return NUMBER_WORDS[word]!;
  return null;
}
function subjectOf(row: Row, text: string, count: number | null): string {
  if (row.subject) return row.subject;
  const n = count ?? row.count ?? 1;
  if (row.keepWords) return row === FALLBACK ? `${text}, ${n === 1 ? "a single sound" : `${numeral(n)} sounds`}` : `${text}, about ${numeral(n)} ${row.noun ?? "steps"}`;
  const noun = row.noun ?? text;
  return `${numeral(n)} ${noun}${n === 1 ? "" : "s"}`;
}
/** Keep the closing line, cut the rest at a word boundary so the whole fits `limit`. */
function fit(body: string, limit: number): string {
  const closing = SOUND_CLOSING;
  const trimmed = body.trim().replace(/[\s,;:.]+$/, "");
  const whole = `${trimmed}. ${closing}`;
  if (whole.length <= limit) return trimmed ? whole : closing;
  const room = limit - closing.length - 2;
  if (room <= 0) return closing;
  let cut = trimmed.slice(0, room);
  if (trimmed.length > room && !/[\s,;:]/.test(trimmed[room]!)) { const at = cut.search(/[\s,;:][^\s,;:]*$/); if (at > 0) cut = cut.slice(0, at); }
  cut = cut.replace(/[\s,;:.]+$/, "");
  return cut ? `${cut}. ${closing}` : closing;
}

export async function expandSoundPrompt(text: string, options: SoundPromptOptions): Promise<SoundPromptResult> {
  const original = text.trim();
  const folded = fold(original);
  const limit = Math.max(SOUND_CLOSING.length, Math.min(options.maxChars, HARD_CAP));
  const row = ROWS.find((candidate) => candidate.keys.test(folded));
  const thin = wordsOf(original).length < 8 && !DISTANCE_WORDS.test(folded) && !ENVIRONMENT_WORDS.test(folded);
  const pick = (fallback: number) => options.seconds ?? (options.loop ? LOOP_SECONDS : fallback);
  if (!thin) return { prompt: original, asked: undefined, expanded: false, seconds: pick(row?.seconds ?? UNCHANGED_SECONDS), kind: row?.kind ?? (options.loop ? "ambience" : "event") };
  const used = row ?? FALLBACK;
  const count = used.count === null ? null : countIn(folded) ?? used.count;
  const body = [subjectOf(used, original.toLowerCase(), count), used.environment, `${used.distance} distance`, used.texture].join(", ");
  let prompt = fit(body, limit);
  if (options.rewrite) {
    try {
      const rewritten = await options.rewrite(prompt);
      if (typeof rewritten === "string" && rewritten.trim()) prompt = fit(rewritten.replace(new RegExp(`\\s*${SOUND_CLOSING.replace(/[.]/g, "\\.")}\\s*$`), ""), limit);
    } catch { /* keep the deterministic prompt */ }
  }
  return { prompt, asked: original, expanded: true, seconds: pick(used.seconds), kind: used.kind };
}
