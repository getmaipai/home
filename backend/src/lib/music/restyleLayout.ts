import type { TimedLine } from "@/lib/media/lyricsLookup";
import { syllables } from "@/lib/music/lyricProfile";

type Options = { durationS?: number; style?: "phrase" | "bar"; maxSyllables?: number; breakAfterChorus?: boolean };
type Phrase = { text: string; t: number; syllables: number };
type Block = { phrases: Phrase[]; kind: "chorus" | "verse" | "bridge" | "outro"; inst: boolean };
const countSyllables = (s: string) => (s.match(/[a-z]+(?:'[a-z]+)?/gi) ?? []).reduce((n, w) => n + syllables(w), 0);
const norm = (s: string) => s.toLowerCase().replace(/[^a-z]/g, "");

function barParts(line: TimedLine, max: number): Phrase[] {
  const make = (text: string): Phrase => ({ text, t: line.t, syllables: countSyllables(text) });
  const raw = line.line.trim(); const comma = raw.indexOf(",");
  if (comma >= 0 && raw.slice(0, comma).trim() && raw.slice(comma + 1).trim()) return [make(raw.slice(0, comma + 1).trim()), make(raw.slice(comma + 1).trim())];
  if (countSyllables(raw) <= max) return [make(raw)];
  const words = raw.split(/\s+/); let total = 0; let cut = 0;
  for (let i = 0; i < words.length - 1; i++) { total += countSyllables(words[i]!); if (total >= max / 2) { cut = i + 1; break; } }
  return cut ? [make(words.slice(0, cut).join(" ")), make(words.slice(cut).join(" "))] : [make(raw)];
}
function makePhrases(lines: TimedLine[], style: "phrase" | "bar", max: number): Phrase[] {
  const source = lines.filter(x => x.line.trim()).map(x => ({ ...x, line: x.line.trim() })); const result: Phrase[] = [];
  for (let i = 0; i < source.length; i++) {
    const line = source[i]!; const syll = countSyllables(line.line); const next = source[i + 1];
    const isRepeatedHookLine = source.some((candidate, index) => index !== i && norm(candidate.line) === norm(line.line));
    if (style === "phrase" && syll < 6 && !isRepeatedHookLine && next && next.t - (line.t + syll * 0.25) < 0.9 && syll + countSyllables(next.line) <= max) {
      result.push({ text: `${line.line} ${next.line}`, t: line.t, syllables: syll + countSyllables(next.line) }); i++; continue;
    }
    result.push(...(style === "bar" ? barParts(line, max) : [{ text: line.line, t: line.t, syllables: syll }]));
  }
  return result;
}
function blocksFrom(phrases: Phrase[]): Block[] {
  const result: Block[] = []; const signatures = phrases.map(p => norm(p.text));
  const chosen: Array<{ start: number; end: number }> = [];
  for (let len = Math.min(phrases.length, 20); len >= 2; len--) {
    const found: number[] = [];
    for (let start = 0; start + len <= phrases.length; start++) {
      const seq = signatures.slice(start, start + len).join("|");
      if (signatures.some((_, other) => other !== start && other + len <= phrases.length && signatures.slice(other, other + len).join("|") === seq)) found.push(start);
    }
    const nonOverlapping = found.filter((start, i) => i === 0 || start - found[i - 1]! >= len);
    if (nonOverlapping.length >= 2) for (const start of nonOverlapping) if (!chosen.some(r => start >= r.start && start + len <= r.end)) {
      for (let j = chosen.length - 1; j >= 0; j--) if (chosen[j]!.start >= start && chosen[j]!.end <= start + len) chosen.splice(j, 1);
      if (!chosen.some(r => start < r.end && start + len > r.start)) chosen.push({ start, end: start + len });
    }
  }
  chosen.sort((a, b) => a.start - b.start); let cursor = 0;
  for (const r of chosen) {
    if (r.start < cursor) continue;
    if (r.start > cursor) result.push({ phrases: phrases.slice(cursor, r.start), kind: "verse", inst: false });
    result.push({ phrases: phrases.slice(r.start, r.end), kind: "chorus", inst: false }); cursor = r.end;
  }
  if (cursor < phrases.length) result.push({ phrases: phrases.slice(cursor), kind: "verse", inst: false });
  const lastChorus = result.reduce((n, b, i) => b.kind === "chorus" ? i : n, -1);
  if (lastChorus >= 0) for (let i = lastChorus + 1; i < result.length - 1; i++) result[i]!.kind = "bridge";
  if (result.length && result[result.length - 1]!.kind !== "chorus") result[result.length - 1]!.kind = "outro";
  return result;
}
export function layoutRestyleLines(lines: TimedLine[], opts: Options = {}): { lyrics: string; sections: number; lines: number; instBreaks: number } {
  if (!lines.some(x => x.line.trim())) return { lyrics: "", sections: 0, lines: 0, instBreaks: 0 };
  const phrases = makePhrases(lines, opts.style ?? "phrase", opts.maxSyllables ?? 10); const blocks = blocksFrom(phrases);
  if (opts.breakAfterChorus !== false) for (let i = 0; i + 1 < blocks.length; i++) {
    const b = blocks[i]!; const next = blocks[i + 1]!; const last = b.phrases[b.phrases.length - 1]!;
    if (b.kind === "chorus" && next.kind !== "chorus" && next.phrases[0]!.t - last.t >= 2 && (next.phrases[0]!.t - last.t >= 4 || !blocks.slice(0, i).some(previous => previous.kind === "chorus"))) b.inst = true;
  }
  const rendered = blocks.map(b => `[${b.kind}]\n${b.phrases.map(p => p.text).join("\n")}${b.inst ? "\n[inst]" : ""}`); const kept: string[] = [];
  for (const text of rendered) { if ([...kept, text].join("\n\n").length > 4000) break; kept.push(text); }
  if (kept.length < rendered.length && kept.length) kept[kept.length - 1] = kept[kept.length - 1]!.replace(/^\[(?:verse|bridge|chorus)\]/, "[outro]");
  else if (kept.length && blocks[blocks.length - 1]!.kind === "outro") kept[kept.length - 1] = kept[kept.length - 1]!.replace(/^\[(?:verse|bridge|chorus)\]/, "[outro]");
  if (!kept.length && rendered.length) kept.push("[outro]");
  const lyrics = kept.join("\n\n"); const lyricLines = lyrics.split("\n").filter(x => x && !/^\[(?:verse|chorus|bridge|outro|inst)\]$/.test(x));
  return { lyrics, sections: kept.length, lines: lyricLines.length, instBreaks: (lyrics.match(/\[inst\]/g) ?? []).length };
}
