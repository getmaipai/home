// COMPANION-PROMPT-01 (outside the generated-prompt switch): the quick reaction ("That is wonderful news.") is spoken before the main
// model's first word, and a small main model often begins its reply by saying the same thing again in other words. This holds the first
// sentence of the reply only when a reaction was spoken, drops it if it repeats that reaction, and lets everything else through
// unchanged. A turn with no spoken reaction passes text straight through with no delay.

const WORD = /[\p{L}\p{N}']+/gu;
const words = (text: string): string[] => (text.toLowerCase().match(WORD) ?? []).map((w) => w.replace(/'/g, ""));

/** Whether `sentence` is the spoken `cue` said again: the same words, or nearly the same (at least 60 percent of the longer one's distinct words, at least two words). A shared word or two is not an echo. */
export function repeatsCue(sentence: string, cue: string): boolean {
  const a = new Set(words(sentence));
  const b = new Set(words(cue));
  if (a.size === 0 || b.size === 0) return false;
  const shared = [...a].filter((w) => b.has(w)).length;
  if (shared === a.size && shared === b.size) return true;
  return Math.min(a.size, b.size) >= 2 && shared / Math.max(a.size, b.size) >= 0.6;
}

const HOLD_LIMIT_CHARS = 160;

export interface CueEchoFilter {
  /** Note that this text was spoken as the turn's reaction. */
  cue(text: string): void;
  /** Text from the reply in, text to release out ("" while the first sentence is held). */
  feed(text: string): string;
  /** The end of the reply: whatever is still held. */
  flush(): string;
}

export function createCueEchoFilter(): CueEchoFilter {
  const cues: string[] = [];
  let held = "";
  let decided = false;
  return {
    cue(text) { if (text.trim().length > 0) cues.push(text); },
    feed(text) {
      if (decided || cues.length === 0) return text;
      held += text;
      const end = held.search(/[.!?]["')\]]*\s/);
      if (end < 0) {
        if (held.length <= HOLD_LIMIT_CHARS) return "";
        decided = true;
        const out = held; held = ""; return out;
      }
      const match = held.slice(end).match(/^[.!?]["')\]]*\s+/);
      const sentenceEnd = end + (match ? match[0].length : 1);
      const sentence = held.slice(0, sentenceEnd).trim();
      decided = true;
      const rest = held.slice(sentenceEnd);
      const out = cues.some((c) => repeatsCue(sentence, c)) ? rest : held;
      held = "";
      return out;
    },
    flush() { const out = held; held = ""; decided = true; return out; },
  };
}
