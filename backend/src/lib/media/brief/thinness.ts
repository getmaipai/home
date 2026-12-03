import { countWords } from "./schema";

export const ASPECTS = ["subject", "action", "setting", "light", "camera", "mood", "sound", "style"] as const;
export type Aspect = (typeof ASPECTS)[number];
export type ChipKey = "subject" | "action" | "framing" | "camera" | "lens" | "light" | "film_stock" | "look" | "grade" | "atmosphere" | "pace";
export interface ThinnessInput { words: string; chips?: Partial<Record<ChipKey, string>>; hasCast?: boolean }
export interface Thinness { filled: Aspect[]; missing: Aspect[]; score: number; wordCount: number; level: "thin" | "middle" | "rich" }

const LEXICONS: Record<Aspect, readonly string[]> = {
  subject: [],
  action: ["run", "walk", "push", "step", "sit", "stand", "jump", "mend", "pour", "open", "look", "turn", "dance", "argue", "talk", "laugh", "cook", "swim", "fly", "climb", "carry", "hold", "read", "write", "wave", "smile", "say", "says", "speak", "shout", "yell", "whisper", "sing", "play", "work", "make", "build", "break", "fix", "cut", "draw", "paint", "run", "ride", "drive", "walk", "enter", "leave", "come", "go", "move", "reach", "grab", "drop", "throw", "catch", "kick", "clap", "nod", "shake", "lean", "bend", "kneel", "lie", "wake", "sleep", "dream", "breathe", "cry", "weep", "cheer", "smell", "taste", "touch", "feel", "watch", "hear", "listen", "find", "search", "pick", "choose", "wear", "remove", "take", "give", "bring", "send", "wait", "follow", "lead", "meet", "hug", "kiss", "fight", "argue", "discuss", "count", "point", "trace", "stir", "pour", "wash", "clean", "serve", "eat", "drink", "stir", "open", "close", "unlock", "lock", "climb", "fall", "rise", "spin", "swing", "slide", "crawl", "march", "sprint", "jog", "sail", "row", "fish", "mow", "plant", "water", "type", "tap", "press", "fold", "sew", "mend", "polish", "arrange", "stack", "carry", "hold", "says", "says", "duerme", "corre", "camina", "abre", "mira", "baila", "habla"],
  setting: ["kitchen", "bakery", "street", "road", "beach", "forest", "park", "garden", "field", "room", "bedroom", "office", "cafe", "pier", "lake", "mountain", "city", "house", "shed", "barn", "hotel", "skate park", "sofa", "couch", "table", "door", "window", "calle", "playa", "sofá", "casa"],
  light: ["light", "sun", "sunlight", "sunrise", "sunset", "dawn", "dusk", "golden hour", "lamp", "candle", "neon", "moon", "moonlit", "shadow", "glow", "bright", "dark", "window light", "backlit", "soft light", "morning light", "evening light", "night light", "night sun"],
  camera: ["close-up", "closeup", "wide shot", "medium shot", "overhead", "low angle", "high angle", "dolly", "pan", "tilt", "tracking", "handheld", "zoom", "push in", "pull back", "drone", "static", "depth of field", "lens", "camera", "35mm", "50mm"],
  mood: ["calm", "tense", "moody", "happy", "sad", "cozy", "eerie", "joyful", "quiet", "lonely", "peaceful", "warm", "playful", "dramatic", "gentle", "mood", "nostalgic", "hopeful", "angry", "spooky"],
  sound: ["sound", "hum", "hums", "rain", "bells", "creak", "creaking", "music", "silence", "whisper", "noise", "echo", "ambient", "birds", "waves", "wind", "engine", "jingle", "buzz", "murmur"],
  style: ["cinematic", "watercolor", "cartoon", "anime", "photograph", "photo", "photorealistic", "painting", "film grain", "vintage", "black and white", "documentary", "sketch", "3d", "pixel", "oil painting", "35mm photograph"],
};

const STOPWORDS = new Set("the a an and or but with without in on at to of for from is are was were be this that it you he she they we as by their her his its into through front slowly as she takes off out under over a la el los las un una y o pero con sin en de del al para por es son está están que se su from pale pink green heavy wooden warm low soft camera left east shallow a for up as not tonight kid".split(" "));
const SPANISH = new Set("gato perro duerme corre camina cocina calle playa sofá casa noche lluvia abre mira baila habla".split(" "));
const WORD_RE = /[\p{L}\p{N}]+(?:[-'][\p{L}\p{N}]+)*/gu;
const NUMBER_RE = /^(?:\p{N}+|\p{N}+(?:st|nd|rd|th))$/iu;

function outsideQuotes(text: string): { text: string; hasQuote: boolean } {
  let result = "";
  let quote: string | null = null;
  let hasQuote = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index]!;
    if (quote) {
      if (char === quote || (quote === "“" && char === "”") || (quote === "‘" && char === "’") || (quote === "«" && char === "»")) quote = null;
      result += " ";
      continue;
    }
    if (["\"", "“", "‘", "«", "「", "『"].includes(char)) {
      quote = char; hasQuote = true; result += " "; continue;
    }
    if (char === "'") {
      const before = text[index - 1] ?? "";
      if (!/[\p{L}\p{N}]/u.test(before)) { quote = char; hasQuote = true; result += " "; continue; }
    }
    result += char;
  }
  return { text: result, hasQuote };
}

function phraseMatch(text: string, phrase: string): boolean {
  const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/gu, "\\s+");
  return new RegExp(`(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])`, "iu").test(text);
}

function hasLexicon(text: string, words: readonly string[]): boolean {
  return words.some(word => phraseMatch(text, word));
}

function hasAction(text: string): boolean {
  const stems = new Set(LEXICONS.action.filter(word => /^[a-z]+$/u.test(word)));
  for (const match of text.toLocaleLowerCase("und").matchAll(WORD_RE)) {
    const word = match[0];
    if (stems.has(word)) return true;
    for (const suffix of ["ing", "ed", "s"]) {
      const base = word.slice(0, -suffix.length);
      if (word.endsWith(suffix) && (stems.has(base) || (suffix === "ing" && stems.has(`${base}e`)))) return true;
    }
  }
  return false;
}

function hasSetting(text: string): boolean {
  return hasLexicon(text, LEXICONS.setting) || /\b(?:in|on|at|inside|outside)\s+(?:a|an|the)\s+[\p{L}]+/iu.test(text);
}

function hasLight(text: string): boolean {
  if (hasLexicon(text, LEXICONS.light)) return true;
  return /\b(?:morning|evening|night)\b/iu.test(text) && /\b(?:light|sun)\b/iu.test(text);
}

function hasSubject(text: string, hasCast: boolean): boolean {
  if (hasCast) return true;
  const lexiconWords = Object.values(LEXICONS).flat();
  for (const match of text.matchAll(WORD_RE)) {
    const word = match[0].toLocaleLowerCase("und");
    if ([...word].length < 3 || NUMBER_RE.test(word) || STOPWORDS.has(word)) continue;
    if (lexiconWords.some(entry => phraseMatch(word, entry))) continue;
    return true;
  }
  return false;
}

export function scoreThinness(input: ThinnessInput): Thinness {
  const { text, hasQuote } = outsideQuotes(input.words);
  const found: Record<Aspect, boolean> = {
    subject: hasSubject(text, input.hasCast === true),
    action: hasAction(text) || hasQuote,
    setting: hasSetting(text),
    light: hasLight(text),
    camera: hasLexicon(text, LEXICONS.camera),
    mood: hasLexicon(text, LEXICONS.mood),
    sound: hasLexicon(text, LEXICONS.sound) || hasQuote,
    style: hasLexicon(text, LEXICONS.style),
  };
  const chipMap: Record<ChipKey, Aspect> = {
    subject: "subject", action: "action", pace: "action", framing: "camera", camera: "camera", lens: "camera",
    light: "light", film_stock: "style", look: "style", grade: "style", atmosphere: "mood",
  };
  for (const [key, value] of Object.entries(input.chips ?? {}) as [ChipKey, string | undefined][]) {
    if (typeof value === "string" && value.trim()) found[chipMap[key]] = true;
  }
  const filled = ASPECTS.filter(aspect => found[aspect]);
  const missing = ASPECTS.filter(aspect => !found[aspect]);
  const score = filled.length;
  const wordCount = countWords(input.words);
  const level = score >= 5 && wordCount >= 25 ? "rich" : score <= 2 ? "thin" : "middle";
  return { filled, missing, score, wordCount, level };
}
