// CAP-06 / SENSITIVE-01: the one place that finds sensitive shapes (payment card by Luhn checksum, bank and government ID shapes).
// A checksum at an outbound seam: it never decides a search or a tool (RULES.md rule 1). Counts and kinds only, never the value.
export type SensitiveKind = "payment_card" | "iban" | "us_ssn" | "us_routing_number";
export type SensitiveFinding = { kind: SensitiveKind; count: number };
export type SensitiveSpan = { kind: SensitiveKind; start: number; end: number };

function luhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = digits.charCodeAt(digits.length - 1 - i) - 48;
    if (i % 2 === 1) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
  }
  return sum % 10 === 0;
}

// Known issuer prefixes keep a random 16-digit order number out: Visa 4, Mastercard 51-55 / 2221-2720, Amex 34/37, Discover 6011/65, Diners 36/30[0-5], JCB 35.
function cardPrefixOk(d: string): boolean {
  if (/^4/.test(d)) return d.length === 13 || d.length === 16 || d.length === 19;
  if (/^(5[1-5]|2(2[2-9]\d|[3-6]\d\d|7[01]\d|720))/.test(d)) return d.length === 16;
  if (/^3[47]/.test(d)) return d.length === 15;
  if (/^(6011|65|64[4-9])/.test(d)) return d.length === 16 || d.length === 19;
  if (/^(36|30[0-5])/.test(d)) return d.length === 14;
  if (/^35(2[89]|[3-8]\d)/.test(d)) return d.length === 16;
  return false;
}

function ibanOk(raw: string): boolean {
  const s = raw.replace(/\s+/g, "").toUpperCase();
  if (s.length < 15 || s.length > 34) return false;
  const moved = s.slice(4) + s.slice(0, 4);
  let rem = 0;
  for (const ch of moved) {
    const v = ch >= "A" ? ch.charCodeAt(0) - 55 : ch.charCodeAt(0) - 48;
    rem = Number((String(rem) + String(v))) % 97;
  }
  return rem === 1;
}

function routingOk(d: string): boolean {
  const n = [...d].map(Number);
  return (3 * (n[0]! + n[3]! + n[6]!) + 7 * (n[1]! + n[4]! + n[7]!) + (n[2]! + n[5]! + n[8]!)) % 10 === 0;
}

const CARD_RUN_RE = /\d(?:[ -]?\d)*/g;
const IBAN_RE = /\b[A-Za-z]{2}\d{2}(?: ?[A-Za-z0-9]{4}){2,7}(?: ?[A-Za-z0-9]{1,3})?\b/g;
const SSN_RE = /(?<![\d-])(\d{3})-(\d{2})-(\d{4})(?![\d-])/g;
const ROUTING_RE = /\b(?:routing|aba)(?:\s*(?:number|no\.?|#))?\s*[:=]?\s*(\d{9})\b/gi;

export function findSensitiveSpans(text: string): SensitiveSpan[] {
  const spans: SensitiveSpan[] = [];
  // A card is a window inside a run of digits (a reference number or a room before it must not hide it); windows start and end on group edges.
  for (const run of text.matchAll(CARD_RUN_RE)) {
    const at: number[] = [];
    for (let i = 0; i < run[0].length; i++) if (run[0][i]! >= "0" && run[0][i]! <= "9") at.push(i);
    const edge = (k: number, after: boolean) => (after ? k === at.length - 1 || at[k + 1]! !== at[k]! + 1 : k === 0 || at[k - 1]! !== at[k]! - 1);
    for (let k = 0; k < at.length;) {
      let hit = 0;
      if (edge(k, false)) {
        for (const len of [19, 16, 15, 14, 13]) {
          const end = k + len - 1;
          if (end >= at.length || !edge(end, true)) continue;
          const digits = at.slice(k, end + 1).map((i) => run[0][i]).join("");
          if (cardPrefixOk(digits) && luhn(digits)) { hit = len; spans.push({ kind: "payment_card", start: run.index! + at[k]!, end: run.index! + at[end]! + 1 }); break; }
        }
      }
      k += hit || 1;
    }
  }
  for (const m of text.matchAll(IBAN_RE)) {
    // A trailing word can be swallowed by the pattern: try shorter group prefixes until the checksum holds.
    const groups = m[0].split(" ");
    for (let n = groups.length; n >= 3; n--) {
      const cand = groups.slice(0, n).join(" ");
      if (ibanOk(cand)) { spans.push({ kind: "iban", start: m.index!, end: m.index! + cand.length }); break; }
    }
  }
  for (const m of text.matchAll(SSN_RE)) {
    const [, a, g, s] = m;
    if (a !== "000" && a !== "666" && !a!.startsWith("9") && g !== "00" && s !== "0000") spans.push({ kind: "us_ssn", start: m.index!, end: m.index! + m[0].length });
  }
  for (const m of text.matchAll(ROUTING_RE)) {
    if (routingOk(m[1]!)) spans.push({ kind: "us_routing_number", start: m.index!, end: m.index! + m[0].length });
  }
  return spans;
}

/** Kinds found and how many of each. Never the values. */
export function findSensitive(text: string): SensitiveFinding[] {
  const counts = new Map<SensitiveKind, number>();
  for (const s of findSensitiveSpans(text)) counts.set(s.kind, (counts.get(s.kind) ?? 0) + 1);
  return [...counts].map(([kind, count]) => ({ kind, count }));
}

const LABEL: Record<SensitiveKind, string> = {
  payment_card: "a payment card number",
  iban: "a bank account number (IBAN)",
  us_ssn: "a Social Security number",
  us_routing_number: "a bank routing number",
};
export function sensitiveLabel(kind: SensitiveKind): string { return LABEL[kind]; }
