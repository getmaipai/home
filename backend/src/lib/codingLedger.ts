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
    n: Math.max(0, ...ledger.entries.map((entry) => entry.n)) + 1,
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

/** Parse only assistant-authored text parts; callers must never pass tool or external content. */
export function parseLedgerLines(text: string): { entries: { verb: "measure" | "fix" | "verify" | "note"; text: string; fixes?: number[] }[]; unknown: number } {
  const entries: { verb: "measure" | "fix" | "verify" | "note"; text: string; fixes?: number[] }[] = [];
  let unknown = 0;
  for (const line of text.split(/\r?\n/)) {
    if (entries.length >= 50) break;
    const match = /^LEDGER ([^:]+):\s*(.*)$/.exec(line);
    if (!match) continue;
    const verb = match[1]!.trim();
    if (!["measure", "fix", "verify", "note"].includes(verb)) { unknown++; continue; }
    let body = match[2]!.trim();
    const fixes = verb === "verify" ? /\s+\(fixes\s+(\d+)\)\s*$/.exec(body) : null;
    if (fixes) body = body.slice(0, fixes.index).trim();
    if (body) entries.push({ verb: verb as "measure" | "fix" | "verify" | "note", text: body.slice(0, 500), ...(fixes ? { fixes: [Number(fixes[1])] } : {}) });
  }
  return { entries, unknown };
}
