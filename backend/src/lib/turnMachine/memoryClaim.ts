// MEM-06: a reply that says the person told it something ("you told me", "as you mentioned", "I remember you
// saying") needs something real behind it: a memory, profile line or recalled episode that reached the prompt, an
// earlier line the person wrote in this conversation, or their own message this turn. Code checks by loose overlap
// on the content words. With nothing behind it, the sentence gets "I may be misremembering: " in front (the same
// minimal hedge idea as an unbacked effect claim, no source invented). Only the attribution is checked, never the
// fact. Questions, quoted text and anything the person pasted are left alone. Counts only; no text is recorded.
import type { ContextItem } from "./contract";

const ATTRIBUTION = new RegExp([
  String.raw`\byou(?:'ve|’ve| have)?\s+(?:told|said|mentioned|shared|explained)\b`,
  String.raw`\bas you (?:said|mentioned|told|put it)\b`,
  String.raw`\blast time you\b`,
  String.raw`\bi remember (?:you|when you|that you)\b`,
  String.raw`\b(?:[A-Z][a-z]+|he|she|they)\s+(?:told|said to)\s+me\b`,
].join("|"), "i");
const SOURCE_FRAMES = /\b(?:according to|the (?:article|page|site|website|email|message|note|text|document|report) (?:says?|said)|it says)\b/i;
const STOP = new Set(["you", "your", "yours", "the", "and", "that", "this", "with", "for", "was", "were", "are", "have", "has", "had", "told", "said", "mentioned", "shared", "explained", "saying", "telling", "about", "last", "time", "earlier", "remember", "when", "she", "her", "his", "him", "they", "them", "their", "not", "but", "yes", "right", "sure", "from", "would", "could", "been", "being", "just", "really", "also", "very", "than", "then", "there", "what", "which", "who", "how", "why", "can", "will", "did", "does", "doing", "its", "our", "out", "any", "all", "get", "got", "like"]);

function stem(word: string): string {
  return word.replace(/(?:ing|ed|es|s)$/i, "").toLowerCase();
}
function contentWords(text: string): string[] {
  return [...new Set((text.toLowerCase().match(/[a-z][a-z'’-]{2,}/g) ?? []).filter((w) => !STOP.has(w)).map(stem).filter((w) => w.length >= 3))];
}

/** What can back an attribution: memory, profile and episode lines that reached the prompt, the person's own earlier
 * window lines (and the window summary), and this turn's utterance. An assistant line backs nothing. */
export function memoryClaimBacking(context: readonly ContextItem[], utterance: string): string[] {
  const backing = context.filter((c) =>
    c.source === "memory" || c.source === "profile" || c.source === "episode" || c.source === "quoted"
    || (c.source === "window" && (c.id.startsWith("window-user-") || c.id === "window-system-summary"))).map((c) => c.text);
  return [...backing, utterance];
}

function insideQuotes(sentence: string, index: number): boolean {
  const before = sentence.slice(0, index);
  return ((before.match(/["“”]/g) ?? []).length % 2) === 1;
}

/** Splits at sentence ends, keeping the punctuation and spacing on each piece. */
function sentences(text: string): string[] {
  return text.match(/[^.!?\n]+(?:[.!?]+["”')\]]*|\n+|$)\s*/g) ?? [text];
}

function backed(sentence: string, at: number, backing: readonly string[]): boolean {
  const claimed = contentWords(sentence.slice(at).replace(ATTRIBUTION, " "));
  if (claimed.length === 0) return true; // nothing checkable
  const need = Math.max(1, Math.ceil(claimed.length / 4));
  return backing.some((text) => {
    const have = new Set(contentWords(text));
    let hits = 0;
    for (const word of claimed) if (have.has(word)) hits++;
    return hits >= need;
  });
}

const HEDGE = "I may be misremembering: ";

export function guardMemoryClaims(text: string, backing: readonly string[], utterance: string): { text: string; softened: number } {
  let softened = 0;
  const out = sentences(text).map((sentence) => {
    const trimmed = sentence.trim();
    if (!trimmed || trimmed.startsWith(HEDGE) || /\?["”')\]]*$/.test(trimmed)) return sentence;
    const match = ATTRIBUTION.exec(sentence);
    if (!match || insideQuotes(sentence, match.index) || SOURCE_FRAMES.test(sentence)) return sentence;
    if (backed(sentence, match.index, backing)) return sentence;
    softened++;
    const lead = sentence.match(/^\s*/)![0];
    const body = sentence.slice(lead.length);
    const lowered = /^(?:you|as|last|earlier|yes|right|sure)\b/i.test(body) ? body.charAt(0).toLowerCase() + body.slice(1) : body;
    return `${lead}${HEDGE}${lowered}`;
  });
  void utterance;
  return softened ? { text: out.join(""), softened } : { text, softened: 0 };
}
