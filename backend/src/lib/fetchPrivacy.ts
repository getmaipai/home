// SAFE-06: decide whether a URL carries private details.

const PUNCTUATION_AND_SPACES = /[^a-z0-9]/g;

function normalize(text: string): string {
  return text.toLowerCase().replace(PUNCTUATION_AND_SPACES, "");
}

function countLettersAndDigits(text: string): number {
  let count = 0;
  for (const char of text) if (char >= "a" && char <= "z" || char >= "0" && char <= "9") count += 1;
  return count;
}

export function urlCarriesPrivateDetails(url: string, privateDetails: readonly string[], personText: readonly string[]): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return true;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return true;

  let haystack: string;
  try {
    haystack = normalize(decodeURIComponent(parsed.href.replace(/\+/g, " ")));
  } catch {
    return true;
  }
  const typed = personText.map(normalize);

  for (const detail of privateDetails) {
    const needle = normalize(detail);
    if (countLettersAndDigits(needle) < 5) continue;
    if (!haystack.includes(needle)) continue;
    if (typed.some((text) => text.includes(needle))) continue;
    return true;
  }
  return false;
}

const MAX_DEPTH = 12;
const ADDRESS_PREFIXES = ["http://", "https://"];

export function argsCarryPrivateDetails(args: unknown, privateDetails: readonly string[], personText: readonly string[]): boolean {
  const seen = new Set<object>();

  const walk = (value: unknown, depth: number): boolean => {
    if (depth > MAX_DEPTH) return false;
    if (typeof value === "string") {
      const trimmed = value.trim();
      const lower = trimmed.toLowerCase();
      if (!ADDRESS_PREFIXES.some((prefix) => lower.startsWith(prefix))) return false;
      return urlCarriesPrivateDetails(trimmed, privateDetails, personText);
    }
    if (typeof value !== "object" || value === null) return false;
    if (seen.has(value)) return false;
    seen.add(value);
    for (const child of Object.values(value)) {
      if (walk(child, depth + 1)) return true;
    }
    return false;
  };

  return walk(args, 0);
}
