// INBOUND-REDACT-01: what enters model context from mail or pages stays minimal. Links collapse to an id plus
// host (the full address stays in this redactor's map for the ask card), one-time codes and reset tokens are
// hidden, and known credential shapes go through the household detector in lib/codingRedact.
import { redactCredentials } from "@/lib/codingRedact";

export const HIDDEN_CODE = "[hidden: sign-in code]";

export type InboundRedactor = {
  /** Returns the safe text. Links become `[L1 example.com]` (id + host only, lowercase host, no path/query/userinfo). Same URL -> same id within this redactor. */
  redact(text: string): string;
  /** Full address for an id like "L1" (or "[L1 example.com]"), else undefined. For the ask card only. */
  resolve(id: string): string | undefined;
  /** How many links and codes were hidden so far. */
  counts(): { links: number; codes: number };
};

const URL_RE = /\b(?:https?:\/\/|www\.)[^\s<>"')\]]+/gi;
const TRAILING_PUNCT = /[.,;:!?,]+$/;

const CUE_RE = /\b(?:code|verify|verification|otp|passcode|one-?time|security code|sign-?in|login|2fa|pin)\b/i;
// A 4 to 8 digit number, optionally split once by a space or hyphen ("123 456", "123-456").
const CODE_RE = /(?<![A-Za-z\d-])(?:\d{3,4}[ -]\d{3,4}|\d{4,8})(?![\d-])/g;
// After "token", "reset" or "key", a 16+ char run that holds a digit.
const TOKEN_RE = /(\b(?:token|reset|key)\b[^\S\n]{0,3}[:=]?[^\S\n]{0,2})([A-Za-z0-9_-]{16,})/g;

function hostOf(url: string): string | undefined {
  try {
    const host = new URL(url.startsWith("www.") ? `http://${url}` : url).hostname.toLowerCase();
    return host === "" ? undefined : host;
  } catch {
    return undefined;
  }
}

export function createInboundRedactor(): InboundRedactor {
  const urls = new Map<string, string>(); // id -> full url
  const idsByUrl = new Map<string, string>(); // full url -> id
  let links = 0;
  let codes = 0;

  function link(url: string): string {
    const existing = idsByUrl.get(url);
    if (existing !== undefined) return `[${existing} ${hostOf(url) ?? ""}]`;
    links += 1;
    const id = `L${links}`;
    urls.set(id, url);
    idsByUrl.set(url, id);
    return `[${id} ${hostOf(url) ?? ""}]`;
  }

  function hideCodes(text: string): string {
    return text.replace(CODE_RE, (match, offset: number, whole: string) => {
      const near = `${whole.slice(Math.max(0, offset - 40), offset)}${whole.slice(offset + match.length, offset + match.length + 40)}`;
      if (!CUE_RE.test(near)) return match;
      codes += 1;
      return HIDDEN_CODE;
    });
  }

  return {
    redact(text: string): string {
      if (text === "") return "";
      // 1. Links: keep id and host only, so any token riding in the path or query is gone.
      let out = text.replace(URL_RE, (match) => {
        const url = match.replace(TRAILING_PUNCT, "");
        // The sentence's own punctuation is not part of the address: strip it for the id, then put it back after the link.
        const trailing = match.slice(url.length);
        const host = hostOf(url);
        if (host === undefined) return match;
        return `${link(url)}${trailing}`;
      });
      // 2. One-time codes and reset tokens.
      out = hideCodes(out);
      out = out.replace(TOKEN_RE, (all, before: string, token: string) => {
        if (!/\d/.test(token)) return all;
        codes += 1;
        return `${before}${HIDDEN_CODE}`;
      });
      // 3. Known credential shapes (api keys, JWTs and the like).
      return redactCredentials(out).text;
    },
    resolve(id: string): string | undefined {
      const key = /^\[?(L\d+)\b/.exec(id)?.[1];
      return key === undefined ? undefined : urls.get(key);
    },
    counts(): { links: number; codes: number } {
      return { links, codes };
    },
  };
}
