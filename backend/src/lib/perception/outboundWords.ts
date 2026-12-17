// The only place allowed to build a query from camera or microphone evidence.
// Rule I5 in docs/design/RULES.md: only words leave the home, never words about a person
// or copied from a private screen, so every caller funnels its evidence through here.

export type Evidence = {
  kind: "title" | "brand" | "object" | "logo_text" | "printed_text" | "screen_text" | "heard_title" | "media_name" | "person";
  text: string;
  screen?: "media" | "private" | "unsure";
};

const MAX_QUERY_LENGTH = 200;

const EMAIL = /[^\s@]*@[^\s@]+\.[^\s@]+/g;
const URL = /\b(?:https?:\/\/|www\.)\S+/gi;

// A year is part of many titles ("Blade Runner 2049"); any other word with four or more digits is a phone, card or account piece.
const YEAR = /^\(?(?:19|20)\d{2}\)?[.,:]?$/;

function isContactDetail(word: string): boolean {
  if (YEAR.test(word)) return false;
  return word.replace(/\D/g, "").length >= 4;
}

function cleanEntry(text: string): string {
  return text
    .replace(EMAIL, " ")
    .replace(URL, " ")
    .split(/\s+/)
    .filter((word) => word.length > 0)
    .filter((word) => !isContactDetail(word))
    .filter((word) => /[\p{L}\p{N}]/u.test(word))
    .join(" ");
}

function keep(entry: Evidence): boolean {
  if (entry.kind === "person") return false;
  // A name heard in published media may be searched; only when the screen it came with is positively media.
  if (entry.kind === "media_name" && entry.screen !== "media") return false;
  if (entry.screen === "private" || entry.screen === "unsure") return false;
  if (entry.kind === "screen_text" && entry.screen !== "media") return false;
  return true;
}

function cutOnWordBoundary(query: string): string {
  if (query.length <= MAX_QUERY_LENGTH) return query;
  const head = query.slice(0, MAX_QUERY_LENGTH + 1);
  const lastSpace = head.lastIndexOf(" ");
  return (lastSpace === -1 ? head : head.slice(0, lastSpace)).trimEnd();
}

export function buildOutboundQuery(evidence: Evidence[]): string | null {
  const seen = new Set<string>();
  const parts: string[] = [];

  for (const entry of evidence) {
    if (!keep(entry)) continue;
    if (typeof entry.text !== "string") {
      throw new Error(
        `Evidence text must be a string. Pass the words you read as a string, for example { kind: "object", text: "game console" }, instead of bytes or an image.`,
      );
    }
    const cleaned = cleanEntry(entry.text);
    if (cleaned.length === 0) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    parts.push(cleaned);
  }

  const query = cutOnWordBoundary(parts.join(" ").replace(/\s+/g, " ").trim());
  return query.length === 0 ? null : query;
}