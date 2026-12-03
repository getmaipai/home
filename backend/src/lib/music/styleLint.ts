// Advisory style tips for the Create page's style tags. Home's own rules and copy; a tip is a plain sentence, never an error, and
// nothing here can block a song. Blank text has no tips (leaving the style empty is allowed). The ids are stable: the page maps them to its own copy.
import { languageName } from "./lyricsWriter";

export type StyleTipId = "language" | "tempo" | "length" | "artist" | "instruction" | "negative" | "instruments" | "voice";
export interface StyleTip { id: StyleTipId; text: string }

const LANGUAGES = /\b(english|spanish|french|german|italian|portuguese|dutch|swedish|danish|norwegian|finnish|polish|czech|greek|turkish|russian|ukrainian|hebrew|arabic|persian|hindi|bengali|tamil|thai|vietnamese|indonesian|malay|tagalog|japanese|korean|chinese|mandarin|cantonese|catalan|latin|irish|welsh|swahili)\b/i;
const TEMPO = /\b\d{2,3}\s*bpm\b/i;
const ARTIST = /\b(?:in the style of|sounds? like|similar to|inspired by|reminiscent of|feat\.?|ft\.?)\s+\S|\b(?:like|by)\s+[A-Z][\p{L}']+/u;
const INSTRUCTION = /(?:^|[,.;]\s*)(?:please|make|write|create|generate|compose|give me|i want|i need|can you|could you|would you)\b/i;
const NEGATIVE = /\b(?:no|not|without|never|don'?t|avoid|except)\s+\p{L}+/iu;
const INSTRUMENTS = /\b(?:guitar|piano|keys|keyboard|synth|synthesizer|organ|bass|drums?|percussion|strings?|violin|cello|viola|harp|flute|clarinet|saxophone|sax|trumpet|trombone|horns?|brass|banjo|mandolin|ukulele|accordion|harmonica|fiddle|marimba|xylophone|bells|pads?|beat|808|orchestra|band)\b/i;
const VOICE = /\b(?:vocals?|voice|vocalist|singer|sung|sing|female|male|choir|choral|duet|harmonies|harmony|rap|rapper|spoken|a cappella|acapella|instrumental)\b/i;

/** Descriptors in a style list: pieces split by commas or line breaks. */
const descriptors = (text: string): string[] => text.split(/[,\n]/).map((piece) => piece.trim()).filter(Boolean);

export function styleLint(text: string, language: string): StyleTip[] {
  const clean = text.trim();
  if (!clean) return [];
  const tips: StyleTip[] = [];
  const named = language && language !== "unknown" ? languageName(language) : "";
  const spoken = named && !named.startsWith("the same") ? named : "";
  if (!LANGUAGES.test(clean) && !(spoken && clean.toLowerCase().includes(spoken.toLowerCase()))) tips.push({ id: "language", text: `Start with the language, such as ${spoken || "Spanish"}.` });
  if (!TEMPO.test(clean)) tips.push({ id: "tempo", text: "Add a tempo, such as 90 BPM." });
  const count = descriptors(clean).length;
  if (count < 3) tips.push({ id: "length", text: "Add a few more descriptors, such as the mood or the genre." });
  else if (count > 12) tips.push({ id: "length", text: "Trim the list to about 8 descriptors." });
  if (ARTIST.test(clean)) tips.push({ id: "artist", text: "Describe the sound instead of naming an artist." });
  if (INSTRUCTION.test(clean)) tips.push({ id: "instruction", text: "Write a list of sound words, not a request." });
  if (NEGATIVE.test(clean)) tips.push({ id: "negative", text: "Say what you want to hear, not what to leave out." });
  if (!INSTRUMENTS.test(clean)) tips.push({ id: "instruments", text: "Name one or two instruments, such as piano or acoustic guitar." });
  if (!VOICE.test(clean)) tips.push({ id: "voice", text: "Say who sings, such as female vocal or male vocal." });
  return tips;
}
