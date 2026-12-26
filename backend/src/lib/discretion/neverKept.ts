// Never-kept list for Home discretion. Nothing here names a bot or a robot.
import type { SourceKind } from "./types";

export type KeepableResult = { keepable: true } | { keepable: false; reason: string };

const PASSWORD_OR_CODE_PATTERNS: RegExp[] = [
  /\bpassword\b/i,
  /\bpasscode\b/i,
  /\bpassphrase\b/i,
  /\bpin\b/i,
  /\balarm code\b/i,
  /\bdoor code\b/i,
  /\bsecurity code\b/i,
  /\bone-time code\b/i,
  /\bverification code\b/i,
  /\bwi-fi password\b/i,
];

const CARD_OR_ACCOUNT_PHRASES: RegExp[] = [
  /\bcard number\b/i,
  /\baccount number\b/i,
  /\brouting number\b/i,
  /\bsocial security\b/i,
  /\bpassport number\b/i,
];

// A run of digits (13 to 19 total) with at most one space or dash between digits.
const DIGIT_RUN = /[0-9](?:[ -]?[0-9]){12,18}/;

const SPOKEN_DIGIT_WORDS = new Set([
  "zero",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "oh",
]);

const EXACT_TEXT_PATTERNS: RegExp[] = [
  /\bthe email says\b/i,
  /\bthe message says\b/i,
  /\bthe text says\b/i,
  /\bthe letter says\b/i,
  /\bword for word\b/i,
  /\bverbatim\b/i,
  /\bthe exact text\b/i,
];

const MINOR_WORDS: RegExp[] = [
  /\bchild\b/i,
  /\bkid\b/i,
  /\bminor\b/i,
  /\bunderage\b/i,
  /\bteen\b/i,
  /\bboy\b/i,
  /\bgirl\b/i,
  /\bstudent\b/i,
];

const SEXUAL_WORDS: RegExp[] = [
  /\bnude\b/i,
  /\bnaked\b/i,
  /\bexplicit\b/i,
  /\bporn\b/i,
  /\bsexual\b/i,
  /\bundressed\b/i,
];

function hasSpokenDigitRun(text: string): boolean {
  const words = text.toLowerCase().match(/[a-z]+/g);
  if (!words) return false;
  let run = 0;
  for (const word of words) {
    if (SPOKEN_DIGIT_WORDS.has(word)) {
      run += 1;
      if (run >= 8) return true;
    } else {
      run = 0;
    }
  }
  return false;
}

function hasMinorWord(text: string): boolean {
  if (MINOR_WORDS.some((pattern) => pattern.test(text))) return true;
  // "year old" counts as a minor word only with a number under 18.
  const match = text.match(/\b(\d{1,2})\s*[- ]?year[- ]old\b/i);
  if (match && Number(match[1]) < 18) return true;
  return false;
}

/**
 * Checks whether text may be kept in the never-kept list. The source does not change
 * the result today but stays in the signature.
 */
export function assertKeepable(text: string, _source: SourceKind): KeepableResult {
  if (PASSWORD_OR_CODE_PATTERNS.some((pattern) => pattern.test(text))) {
    return { keepable: false, reason: "password_or_code" };
  }

  const digitMatch = text.match(DIGIT_RUN);
  if (digitMatch) {
    const digits = digitMatch[0].replace(/[ -]/g, "");
    if (digits.length >= 13 && digits.length <= 19) {
      return { keepable: false, reason: "card_or_account_number" };
    }
  }
  if (CARD_OR_ACCOUNT_PHRASES.some((pattern) => pattern.test(text))) {
    return { keepable: false, reason: "card_or_account_number" };
  }
  if (hasSpokenDigitRun(text)) {
    return { keepable: false, reason: "card_or_account_number" };
  }

  if (EXACT_TEXT_PATTERNS.some((pattern) => pattern.test(text))) {
    return { keepable: false, reason: "exact_text" };
  }

  if (hasMinorWord(text) && SEXUAL_WORDS.some((pattern) => pattern.test(text))) {
    return { keepable: false, reason: "minor_intimate" };
  }

  return { keepable: true };
}