// COMPANION-PROMPT-01 guard 6: scores a spoken reply for the habits a person would not have. Bench support only; no runtime effect.
export interface ReplyScore { praiseOpener: boolean; echo: boolean; trailingQuestion: boolean; tooLong: boolean; words: number }
export const MAX_SPOKEN_WORDS = 40;

const PRAISE = /^\s*(?:(?:that'?s |what )?an? )?(?:great|good|excellent|wonderful|fantastic|interesting|fair) (?:question|point)|^\s*(?:i understand|i'?m (?:so )?sorry to hear|i'?m so sorry|absolutely|of course|certainly|sure thing|thanks? (?:you )?for (?:sharing|asking)|happy to help|i'?d be happy|congrat|that'?s (?:so |really |just )?(?:amazing|awesome|fantastic|huge|wonderful|great|incredible)|(?:sounds|that sounds) (?:rough|awful|tough|hard)|i hope|hope you|hope your)/i;
const MORE_HELP = /(?:anything else|let me know|can i help|how can i help|want me to|would you like)/i;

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
  return { praiseOpener: PRAISE.test(reply), echo, trailingQuestion: /\?\s*$/.test(trimmed) || MORE_HELP.test(last), tooLong: words > MAX_SPOKEN_WORDS, words };
}

export function scoreReplies(items: readonly { said: string; reply: string }[]): { total: number; praiseOpener: number; echo: number; trailingQuestion: number; tooLong: number; meanWords: number } {
  const scores = items.map((i) => scoreReply(i.said, i.reply));
  const count = (k: "praiseOpener" | "echo" | "trailingQuestion" | "tooLong") => scores.filter((s) => s[k]).length;
  return { total: items.length, praiseOpener: count("praiseOpener"), echo: count("echo"), trailingQuestion: count("trailingQuestion"), tooLong: count("tooLong"), meanWords: items.length ? scores.reduce((n, s) => n + s.words, 0) / items.length : 0 };
}
