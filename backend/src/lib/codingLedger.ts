export const VERBS = ["measure", "fix", "verify", "note"] as const;

export type Verb = (typeof VERBS)[number];

export type Entry = {
  n: number;
  verb: Verb;
  text: string;
  evidence?: string;
  fixes?: number[];
};

export type Ledger = { entries: Entry[] };

export function emptyLedger(): Ledger {
  return { entries: [] };
}

export function addEntry(
  ledger: Ledger,
  input: { verb: Verb; text: string; evidence?: string; fixes?: number[] },
): Ledger {
  if (!VERBS.includes(input.verb)) {
    throw new Error(`unknown verb: ${input.verb}`);
  }
  const entry: Entry = {
    n: ledger.entries.length + 1,
    verb: input.verb,
    text: input.text,
  };
  if (input.evidence !== undefined) entry.evidence = input.evidence;
  if (input.fixes !== undefined) entry.fixes = input.fixes;
  return { entries: [...ledger.entries, entry] };
}

export function notVerified(ledger: Ledger): { n: number; text: string; reason: string }[] {
  const out: { n: number; text: string; reason: string }[] = [];
  for (const fix of ledger.entries.filter((e) => e.verb === "fix")) {
    const measuredBefore = ledger.entries.some((e) => e.verb === "measure" && e.n < fix.n);
    if (!measuredBefore) {
      out.push({ n: fix.n, text: fix.text, reason: "nothing was measured before this fix" });
      continue;
    }
    const verifiedAfter = ledger.entries.some(
      (e) =>
        e.verb === "verify" &&
        e.n > fix.n &&
        typeof e.evidence === "string" &&
        e.evidence.length > 0 &&
        Array.isArray(e.fixes) &&
        e.fixes.includes(fix.n),
    );
    if (!verifiedAfter) {
      out.push({ n: fix.n, text: fix.text, reason: "no verify after this fix" });
    }
  }
  return out;
}

export function ledgerLines(ledger: Ledger): string[] {
  return ledger.entries.map((e) => {
    const base = `${e.n} ${e.verb}: ${e.text}`;
    return typeof e.evidence === "string" && e.evidence.length > 0 ? `${base} [${e.evidence}]` : base;
  });
}