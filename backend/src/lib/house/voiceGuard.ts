// SHB-03 (docs/design/smart-home-bots-and-cameras-2026-12-31.md section 2; RULES.md rule 0): what a bot needs before it touches a lock,
// a garage or an alarm. Locking and closing take a spoken yes in a later turn. Unlocking, opening and disarming take the bot's own spoken
// code, which an admin turned on for that bot. The code is taken out of the words before the model, the turn record or any trace sees
// them; only a salted hash is stored; three wrong tries pause the bot's code for five minutes. Nothing here is logged.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

export const CODE_MASK = "[code]";
const WORD_DIGITS: Record<string, string> = { zero: "0", oh: "0", one: "1", two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9" };
const YES_TTL_MS = 60_000;
const CODE_TTL_MS = 60_000;
const PAUSE_MS = 5 * 60_000;
const MAX_WRONG = 3;

export const validUnlockCode = (code: unknown): code is string => typeof code === "string" && /^[0-9]{4,8}$/.test(code);
const digest = (salt: string, code: string): Buffer => createHash("sha256").update(`${salt}:${code}`).digest();
/** What is stored instead of the code. */
export function hashUnlockCode(code: string, salt: string = randomBytes(12).toString("hex")): string { return `v1:${salt}:${digest(salt, code).toString("hex")}`; }
export const isUnlockHash = (value: unknown): value is string => typeof value === "string" && /^v1:[0-9a-f]+:[0-9a-f]{64}$/.test(value);
export function unlockCodeMatches(code: string, stored: unknown): boolean {
  if (!isUnlockHash(stored) || !validUnlockCode(code)) return false;
  const [, salt, hex] = stored.split(":") as [string, string, string];
  return timingSafeEqual(digest(salt, code), Buffer.from(hex, "hex"));
}

/** Every run of four to eight spoken digits ("4712", "4 7 1 2", "four seven one two") is taken out of the words and returned apart. */
export function takeSpokenCodes(text: string): { text: string; codes: string[] } {
  const tokens = text.split(/(\s+)/);
  const digitOf = (token: string): string | null => { const bare = token.toLowerCase().replace(/[.,!?;:-]+$/g, "").replace(/^[.,!?;:-]+/g, ""); return /^[0-9]+$/.test(bare) ? bare : WORD_DIGITS[bare] ?? null; };
  const out: string[] = []; const codes: string[] = [];
  let run: string[] = []; let digits = "";
  const flush = () => {
    if (!run.length) return;
    if (digits.length >= 4 && digits.length <= 8) { codes.push(digits); const trail = /\s+$/.exec(run[run.length - 1]!)?.[0] ?? ""; const tail = /[.,!?;:]+$/.exec(run.filter((part) => part.trim()).at(-1) ?? "")?.[0] ?? ""; out.push(`${CODE_MASK}${tail}${trail}`); }
    else out.push(...run);
    run = []; digits = "";
  };
  for (const token of tokens) {
    if (/^\s+$/.test(token)) { if (run.length) run.push(token); else out.push(token); continue; }
    const digit = digitOf(token);
    if (digit !== null) { run.push(token); digits += digit; } else { const space = run.length && /^\s+$/.test(run[run.length - 1]!) ? run.pop()! : ""; flush(); out.push(space, token); }
  }
  const space = run.length && /^\s+$/.test(run[run.length - 1]!) ? run.pop()! : ""; flush(); out.push(space);
  return { text: out.join(""), codes };
}

export type CodeVerdict = "ok" | "wrong" | "paused";
export function createVoiceGuard(now: () => number = Date.now) {
  const yes = new Map<string, { turn: string; at: number }>();
  const wrong = new Map<string, { count: number; until: number }>();
  const heard = new Map<string, { verdict: CodeVerdict; at: number }>();
  return {
    /** The bot asked "shall I lock it?". `turn` is the turn that asked. */
    askYes(deviceId: string, key: string, turn: string): void { yes.set(`${deviceId}|${key}`, { turn, at: now() }); },
    /** A yes counts once, only for the same action, within a minute, and only in a later turn than the question. */
    takeYes(deviceId: string, key: string, turn: string): "ok" | "none" | "same_turn" | "expired" {
      const slot = `${deviceId}|${key}`; const asked = yes.get(slot);
      if (!asked) return "none";
      if (asked.turn === turn) return "same_turn";
      yes.delete(slot);
      return now() - asked.at > YES_TTL_MS ? "expired" : "ok";
    },
    /** Checks the digits a person just said against the bot's stored hash and remembers the verdict for this bot's next call. */
    hearCodes(deviceId: string, codes: readonly string[], stored: unknown): CodeVerdict | null {
      if (!codes.length || !isUnlockHash(stored)) return null;
      const state = wrong.get(deviceId);
      let verdict: CodeVerdict;
      if (state && state.until > now()) verdict = "paused";
      else if (codes.some((code) => unlockCodeMatches(code, stored))) { verdict = "ok"; wrong.delete(deviceId); }
      else { const count = (state && state.until === 0 ? state.count : 0) + 1; wrong.set(deviceId, count >= MAX_WRONG ? { count: 0, until: now() + PAUSE_MS } : { count, until: 0 }); verdict = count >= MAX_WRONG ? "paused" : "wrong"; }
      heard.set(deviceId, { verdict, at: now() });
      return verdict;
    },
    /** The verdict on the code said for this bot's current request, used once. Null when no code was said in the last minute. */
    takeCode(deviceId: string): CodeVerdict | null {
      const got = heard.get(deviceId); heard.delete(deviceId);
      if (got && now() - got.at <= CODE_TTL_MS) return got.verdict;
      const state = wrong.get(deviceId);
      return state && state.until > now() ? "paused" : null;
    },
  };
}
export const voiceGuard = createVoiceGuard();
