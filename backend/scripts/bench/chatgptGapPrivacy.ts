// Privacy gate for anything that may leave this Mac (a cloud judge, an audit). Pure functions plus a private wordlist read from disk.
// A row is cloud-safe only when NOTHING in it (question, history, reference answer, candidate answer) trips the sensitive screen or the
// people screen, for every stratum including web. Everything else is judged locally. Remaining identifiers are masked, and
// assertMasked refuses a batch that still shows one.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const SENSITIVE = new RegExp(
  "\\b(" + [
    "symptoms?", "diagnos\\w*", "medication", "medicine", "dosage", "doctor", "nurse", "hospital", "surgery", "pregnan\\w*", "cancer", "pain", "prescription", "therapy", "therapist", "anxiety", "depress\\w*", "mental health", "suicid\\w*", "self.?harm", "addict\\w*", "disease", "allerg\\w*", "injur\\w*", "diet", "weight loss", "adhd", "autis\\w*",
    "lawyer", "attorney", "legal", "lawsuit", "sue", "court", "custody", "divorce", "contract", "police", "arrest\\w*", "visa", "immigration", "citizenship", "will and testament",
    "tax(es)?", "invest\\w*", "loan", "mortgage", "debt", "salary", "income", "bank", "credit (card|score)", "insurance", "inheritance", "rent", "landlord", "retirement", "401k", "ira", "paycheck", "bonus", "rsu", "stock options?", "invoice",
    "passport", "ssn", "social security", "birthday", "date of birth", "home address", "my address", "password", "passcode", "pin number",
    "boyfriend", "girlfriend", "husband", "wife", "fianc\\w*", "ex", "partner", "dating", "affair", "breakup", "pregnant",
    "religio\\w*", "church", "gay", "lesbian", "transgender", "sexual\\w*", "sex",
  ].join("|") + ")\\b", "i");
const PEOPLE = /\b(my|our)\s+(son|daughter|kids?|child|children|baby|mom|mother|dad|father|brother|sister|grandma|grandmother|grandpa|grandfather|aunt|uncle|cousin|nephew|niece|roommate|boss|coworker|friend|neighbou?r|teacher|student|family)\b|\b([Ii] am|[Ii]'m|[Mm]y name is|[Cc]all me|[Tt]his is)\s+[A-Z][a-z]+/;

export function loadWordlist(path = join(homedir(), ".config", "maipai", "pii-words.txt")): string[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf-8").split("\n").map((w) => w.trim()).filter((w) => w.length >= 3 && !w.startsWith("#"));
}

const hitsWordlist = (text: string, words: string[]): boolean => { const t = text.toLowerCase(); return words.some((w) => t.includes(w.toLowerCase())); };

/** True when this text must not leave the Mac. */
export function isHeld(text: string, words: string[] = loadWordlist()): boolean {
  return SENSITIVE.test(text) || PEOPLE.test(text) || hitsWordlist(text, words);
}

const STREET = /\b\d{1,6}\s+(?:[A-Z][A-Za-z]*\.?\s+){0,3}(?:street|st|avenue|ave|road|rd|boulevard|blvd|lane|ln|drive|dr|court|ct|way|place|pl|terrace|circle|highway|hwy)\b\.?/gi;

export function mask(t: string): string {
  return t
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, "[email]")
    .replace(/\b(?:\+?\d{1,2}[\s.-]?)?\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}\b/g, "[phone]")
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, "[ip]")
    .replace(/\b[0-9a-f:]{2,4}(?::[0-9a-f]{0,4}){4,7}\b/gi, "[ip]")
    .replace(/\/Users\/[^\s/]+/g, "/Users/[user]")
    .replace(/\b[\w-]+\.(?:local|lan|home|internal|ts\.net)\b/gi, "[host]")
    .replace(/\b(?:sk|ghp|gho|xox[bp]|AKIA)[-_]?[A-Za-z0-9_-]{12,}\b/g, "[secret]")
    .replace(/\b\d{3}-\d{2}-\d{4}\b/g, "[id]")
    .replace(STREET, "[address]")
    .replace(/\b\d{5}(?:-\d{4})?\b(?=\s*(?:,|$|\n))/g, "[zip]")
    .replace(/https?:\/\/\S+[?&](?:token|key|auth|sig)=\S+/gi, "[url]");
}

/** Throws when a masked text still shows an identifier. Used before any batch is written. */
export function assertMasked(t: string, words: string[] = loadWordlist()): void {
  if (/[\w.+-]+@[\w-]+\.[\w.-]+/.test(t) || /\b(?:\d{1,3}\.){3}\d{1,3}\b/.test(t) || /\/Users\/(?!\[user\])/.test(t)) throw new Error("A masked text still shows an email, IP address or home path. Nothing was written.");
  if (hitsWordlist(t, words)) throw new Error("A masked text still shows a private wordlist term. Nothing was written.");
}

export interface RowText { target: string; context?: { text: string }[]; reference: string; local: string }
/** The whole row decides: any part held means the row is judged locally. */
export function cloudSafe(row: RowText, words: string[] = loadWordlist()): boolean {
  return ![row.target, ...(row.context ?? []).map((m) => m.text), row.reference, row.local].some((t) => isHeld(t, words));
}
