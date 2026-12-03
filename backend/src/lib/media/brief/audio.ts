import { field, type MediaBrief } from "./schema";
import type { ParseResult } from "./parse";
import type { DefaultPrefs } from "./defaults";

type Lane = "child" | "teen" | "adult" | "general";
type Genre = { genre: string; bpm: number; instruments: string[] };
const GENRES: readonly { words: readonly string[]; value: Genre }[] = [
  { words: ["pop"], value: { genre: "pop", bpm: 120, instruments: ["vocals", "guitar", "bass", "drums"] } },
  { words: ["folk"], value: { genre: "folk", bpm: 100, instruments: ["acoustic guitar", "upright bass", "light percussion"] } },
  { words: ["rock"], value: { genre: "rock", bpm: 130, instruments: ["electric guitar", "bass", "drums"] } },
  { words: ["jazz"], value: { genre: "jazz", bpm: 110, instruments: ["piano", "upright bass", "brushed drums"] } },
  { words: ["classical"], value: { genre: "classical", bpm: 80, instruments: ["piano", "strings"] } },
  { words: ["lofi", "lo-fi"], value: { genre: "lofi", bpm: 75, instruments: ["soft keys", "warm bass", "soft drums"] } },
  { words: ["electronic"], value: { genre: "electronic", bpm: 124, instruments: ["synthesizer", "electronic bass", "electronic drums"] } },
  { words: ["hip hop", "hip-hop"], value: { genre: "hip hop", bpm: 90, instruments: ["drum machine", "bass", "keys"] } },
  { words: ["country"], value: { genre: "country", bpm: 105, instruments: ["acoustic guitar", "bass", "light drums"] } },
  { words: ["ambient"], value: { genre: "ambient", bpm: 60, instruments: ["soft synthesizer", "piano"] } },
  { words: ["piano"], value: { genre: "solo piano", bpm: 70, instruments: ["piano"] } },
  { words: ["birthday"], value: { genre: "pop", bpm: 120, instruments: ["ukulele", "guitar", "hand claps"] } },
];

function cleanArticle(words: string): string { return words.replace(/^\s*(?:a|an|the)\s+/i, "").trim(); }
function addInferred(brief: MediaBrief, aspect: string, value: string, reason: string): void {
  brief.inferred.push({ aspect, value, source: "default", reason });
}
function line(value: string, words: string): ReturnType<typeof field> {
  const source = new RegExp(`\\b${value.replace(/[.*+?^${}()|[\\]\\]/g, "\\$&")}\\b`, "i").test(words) ? "typed" : "default";
  return field(value, source);
}
function genreFor(words: string): Genre {
  const match = GENRES.find(row => row.words.some(word => new RegExp(`\\b${word.replace(/[.*+?^${}()|[\\]\\]/g, "\\$&")}\\b`, "i").test(words)));
  return match?.value ?? GENRES[0]!.value;
}
function styleOnly(words: string): { words: string; found: boolean } {
  const match = /\b(?:sound(?:s)?\s+like|in\s+the\s+style\s+of|like\s+a\s+famous)\s+(.+)$/i.exec(words);
  return match ? { words: match[1]!, found: true } : { words, found: false };
}

export function applyAudioDefaults(brief: MediaBrief, ctx: { seconds: number | null; parse: Pick<ParseResult, "script" | "deliveryHint"> & { verbatim?: ParseResult["verbatim"] }; lane: Lane; prefs?: DefaultPrefs }): MediaBrief {
  const out = structuredClone(brief);
  if (out.surface === "song" && out.music) {
    const words = out.verbatim.words;
    const style = styleOnly(words);
    const quoted = ctx.parse.verbatim?.quotes[0] ?? out.verbatim.quotes[0];
    const genre = genreFor(style.words);
    const bpmMatch = /\b(\d{1,3})\s*bpm\b/i.exec(words);
    const givenBpm = bpmMatch ? Number(bpmMatch[1]) : NaN;
    const bpm = Number.isFinite(givenBpm) && givenBpm >= 30 && givenBpm <= 300 ? givenBpm : genre.bpm;
    const lower = words.toLowerCase();
    const mood = /\b(happy|upbeat|birthday|party)\b/.test(lower) ? "upbeat and joyful" : /\b(calm|relax|study|sleep)\b/.test(lower) ? "calm and gentle" : /\bsad\b/.test(lower) ? "slow and wistful" : /\bepic\b/.test(lower) ? "big and dramatic" : "warm";
    const instrumental = !quoted && /\b(instrumental|no lyrics|without lyrics|study|background)\b/i.test(words);
    const vocals = quoted || style.found || /\b(song|sing|sung|lyrics|vocal)\b/i.test(words) ? "sung" : instrumental ? "instrumental" : null;
    const seconds = ctx.seconds;
    const structureSeconds = seconds ?? 90;
    const structure = vocals === "instrumental" ? (structureSeconds >= 45 ? ["intro", "theme", "outro"] : ["theme"])
      : structureSeconds >= 75 ? ["intro", "verse", "chorus", "verse", "chorus", "outro"]
        : structureSeconds >= 45 ? ["intro", "verse", "chorus", "outro"] : structureSeconds >= 20 ? ["verse", "chorus"] : ["verse"];
    out.music.genre = line(genre.genre, words);
    out.music.mood = line(mood, words);
    out.music.tempo_bpm = bpm;
    out.music.instruments = genre.instruments.slice(0, 4).map(item => line(item, words));
    out.music.structure = structure.map(item => line(item, words));
    out.music.vocals = vocals;
    out.music.language = out.verbatim.language;
    out.music.lyrics = quoted ? { text: quoted, source: "typed" } : null;
    out.music.length_seconds = seconds;
    out.sound.music = "none";
    if (style.found) addInferred(out, "style", genre.genre, "Described as plain style words; an artist's name is never used.");
    const inferredRows: [string, string][] = [["genre", genre.genre], ["mood", mood], ["tempo", String(bpm)], ["instruments", genre.instruments.join(", ")], ["structure", structure.join(", ")], ["vocals", vocals ?? "unspecified"]];
    for (const [aspect, value] of inferredRows) addInferred(out, aspect, value, "Chosen from the person's words and the requested song length.");
    const list = (items: string[]) => items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
    out.readable.text = out.verbatim.language === "en" ? `A ${mood} ${genre.genre} ${vocals === "instrumental" ? "instrumental" : "song"} of about ${seconds ?? 90} seconds at ${bpm} beats per minute, with ${list(genre.instruments)}. Structure: ${list(structure)}.${quoted ? ` Lyrics: "${quoted}".` : ""}` : words;
  } else if (out.surface === "sound") {
    const phrase = cleanArticle(out.verbatim.words);
    const lower = phrase.toLowerCase();
    const ambience = /\bold house\b/.test(lower) ? "an empty house's room tone" : /\bhouse\b/.test(lower) ? "an empty house's room tone" : /\b(outdoors|outside|forest|field|beach|park)\b/.test(lower) ? "a light breeze" : "quiet room tone";
    out.sound.events = [field(phrase, "typed")];
    out.sound.ambience = field(ambience, "default"); out.sound.music = "none"; out.sound.speech = "none";
    addInferred(out, "ambience", ambience, "Set from the place words.");
    out.readable.text = `${phrase ? phrase[0]!.toLocaleUpperCase("en-US") + phrase.slice(1) : phrase}, with ${ambience}.`;
  } else if (out.surface === "voiceover" && out.voiceover) {
    const script = ctx.parse.script ?? "";
    const documentary = /\b(?:nature\s+)?documentary\b/i.test(out.verbatim.words);
    const delivery = ctx.parse.deliveryHint ?? (ctx.lane === "child" ? "gentle" : documentary ? "calm, low" : "clear and steady");
    const pace = ctx.lane === "child" || documentary ? "slow" : "normal";
    out.voiceover.script = script; out.voiceover.voice = null;
    out.voiceover.delivery = field(delivery, ctx.parse.deliveryHint ? "typed" : "default"); out.voiceover.pace = pace;
    if (!script) addInferred(out, "script", "", "The words are written only if you choose Write it.");
    addInferred(out, "delivery", delivery, "Chosen from the direction and lane.");
    addInferred(out, "pace", pace, "Chosen from the direction and lane.");
    out.readable.text = script || out.verbatim.words;
  }
  return out;
}
