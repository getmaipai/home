// The one definition of characters that draw as nothing, reorder the text around them or control a terminal. Pure (no imports): the hub and the
// screens both read it. lib/accounts/redact.ts strips STRIPPED_CHARS from inbound text; a coding ask holding any hidden character cannot be allowed.

/** Zero-width and bidi formatting marks, BOM, soft hyphen, Mongolian vowel separator, the tag block, and C0/C1 controls except \n and \t. */
export const STRIPPED_CHARS = String.raw`\u0000-\u0008\u000B-\u001F\u007F-\u009F\u00AD\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF\u{E0000}-\u{E007F}`;

// What the ask check adds: every other format mark, line and paragraph separators, blank fillers and variation selectors. Odd spaces (a macOS screenshot
// name has a narrow no-break space) are only marked by the card, and an emoji keeps its own selector (U+FE0E or U+FE0F straight after it).
const HIDDEN = new RegExp(String.raw`[${STRIPPED_CHARS}\p{Cf}\u2028\u2029\u034F\u115F\u1160\u17B4\u17B5\u180B-\u180D\u180F\u2800\u3164\uFE00-\uFE0D\uFFA0\u{E0100}-\u{E01EF}]|(?<!\p{Extended_Pictographic})[\uFE0E\uFE0F]`, "u");
const EVERY_HIDDEN = new RegExp(HIDDEN.source, "gu");

export const hasHiddenChars = (text: string): boolean => HIDDEN.test(text);

/** The text with each hidden character written as its code in angle brackets, so it can be seen and cannot reorder anything. */
export const showHiddenChars = (text: string): string => text.replace(EVERY_HIDDEN, (c) => `\u27E8U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}\u27E9`);

/** Everything an ask names that a person reads before saying yes. */
export const askTexts = (detail: { command?: string | undefined; path?: string | undefined; host?: string | undefined; branch?: string | undefined } | undefined, change?: { unsaved?: readonly string[] | undefined }): string[] =>
  [detail?.command, detail?.path, detail?.host, detail?.branch, ...(change?.unsaved ?? [])].filter((text): text is string => typeof text === "string");
