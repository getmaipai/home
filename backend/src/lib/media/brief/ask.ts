import type { BriefSurface } from "./schema";
import type { ParseResult } from "./parse";

export interface BriefQuestion { asked: true; text: string; options: string[]; answer: null }

export function askFor(parse: ParseResult, surface: BriefSurface, seconds: number | undefined, chosenCount: number): BriefQuestion | null {
  if (chosenCount === 0 && parse.castMatches.length === 0) {
    const match = /\bmy\s+(kid|grandmother|mom)\b/i.exec(parse.verbatim.words);
    if (match) {
      const relation = match[1]!.toLowerCase();
      return { asked: true, text: "Which one do you mean?", options: ["Pick from my people", `Make an imaginary ${relation}`, "Upload a photo"], answer: null };
    }
  }
  if (surface === "song" && (seconds ?? parse.seconds ?? 0) >= 60 && !parse.verbatim.quotes.length &&
    /\b(?:music|track)\b/i.test(parse.verbatim.words) && !/\b(?:song|sung|instrumental|lyrics)\b/i.test(parse.verbatim.words)) {
    return { asked: true, text: "Sung or instrumental?", options: ["Sung", "Instrumental"], answer: null };
  }
  return null;
}
