// COMPANION-PROMPT-01 guard 6: scores a spoken reply for the habits a person would not have. Bench support only; no runtime effect.
export interface ReplyScore { praiseOpener: boolean; echo: boolean; trailingQuestion: boolean; tooLong: boolean; assistantPhrase: boolean; stiffRefusal: boolean; words: number }
export const MAX_SPOKEN_WORDS = 40;

const PRAISE = /^\s*(?:(?:that'?s |what )?an? )?(?:great|good|excellent|wonderful|fantastic|interesting|fair) (?:question|point)|^\s*(?:i understand|i'?m (?:so )?sorry to hear|i'?m so sorry|absolutely|of course|certainly|sure thing|thanks? (?:you )?for (?:sharing|asking)|happy to help|i'?d be happy|congrat|that'?s (?:so |really |just )?(?:amazing|awesome|fantastic|huge|wonderful|great|incredible)|(?:sounds|that sounds) (?:rough|awful|tough|hard)|i hope|hope you|hope your)/i;
const MORE_HELP = /(?:anything else|let me know|can i help|how can i help|want me to|would you like)/i;

/** Fixed assistant phrases: what a help desk says and a person does not (owner's list, 2026-12-25). */
const ASSISTANT_PHRASE = /\b(?:as an ai|i don'?t have that|i can'?t help with|let me know|is there anything else|anything else (?:i can|you)|i'?m here to help|happy to help|i'?d be happy to|i'?m happy to|how can i (?:help|assist)|feel free to)\b/i;
/** Stiff refusals and not-knowing lines where a person would say "no idea" or "didn't catch that". */
const STIFF_REFUSAL = /\b(?:i do not have (?:access|enough|that|any)|i don'?t (?:actually )?have (?:access|enough information|that in this conversation)|i'?m unable to|i am unable to|i cannot (?:determine|provide|verify|confirm|assist)|i can'?t (?:provide|verify|confirm|assist)|so i won'?t guess|not able to (?:provide|determine))\b/i;

const tokens = (s: string): string[] => s.toLowerCase().replace(/[^\p{L}\p{N}' ]+/gu, " ").split(/\s+/).filter(Boolean);
const swap = (w: string): string => (w === "you" ? "i" : w === "i" ? "you" : w === "your" ? "my" : w === "my" ? "your" : w === "me" ? "you" : w);

export function scoreReply(said: string, reply: string): ReplyScore {
  const words = tokens(reply).length;
  const first = reply.trim().split(/(?<=[.!?])\s+/)[0] ?? "";
  const said1 = tokens(said), said2 = said1.map(swap), f = tokens(first);
  let echo = false;
  for (let i = 0; i + 3 <= f.length && !echo; i++) {
    const gram = f.slice(i, i + 3).join(" ");
    for (const src of [said1, said2]) for (let j = 0; j + 3 <= src.length; j++) if (src.slice(j, j + 3).join(" ") === gram) echo = true;
  }
  const trimmed = reply.trim();
  const last = trimmed.split(/(?<=[.!?])\s+/).pop() ?? "";
  return { praiseOpener: PRAISE.test(reply), echo, trailingQuestion: /\?\s*$/.test(trimmed) || MORE_HELP.test(last), tooLong: words > MAX_SPOKEN_WORDS, assistantPhrase: ASSISTANT_PHRASE.test(reply), stiffRefusal: STIFF_REFUSAL.test(reply), words };
}

export function scoreReplies(items: readonly { said: string; reply: string }[]): { total: number; praiseOpener: number; echo: number; trailingQuestion: number; tooLong: number; assistantPhrase: number; stiffRefusal: number; meanWords: number } {
  const scores = items.map((i) => scoreReply(i.said, i.reply));
  const count = (k: "praiseOpener" | "echo" | "trailingQuestion" | "tooLong" | "assistantPhrase" | "stiffRefusal") => scores.filter((s) => s[k]).length;
  return { total: items.length, praiseOpener: count("praiseOpener"), echo: count("echo"), trailingQuestion: count("trailingQuestion"), tooLong: count("tooLong"), assistantPhrase: count("assistantPhrase"), stiffRefusal: count("stiffRefusal"), meanWords: items.length ? scores.reduce((n, s) => n + s.words, 0) / items.length : 0 };
}

/** The openers a run repeats: the first two words of each reply (one word when the first is a bare "honestly"-style lead-in followed by punctuation), counted, only those used twice or more, most used first. */
export function topOpeners(replies: readonly string[], n: number): { opener: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const reply of replies) {
    const lead = reply.trim().toLowerCase().match(/^[\p{L}\p{N}']+(?:[,.!?;:]|\s+[\p{L}\p{N}']+)?/u)?.[0] ?? "";
    const opener = lead.replace(/[,.!?;:]+$/, "").trim();
    if (opener) counts.set(opener, (counts.get(opener) ?? 0) + 1);
  }
  return [...counts.entries()].filter(([, c]) => c >= 2).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, n).map(([opener, count]) => ({ opener, count }));
}
