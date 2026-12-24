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
export function parseLedgerLines(text: string): { entries: { verb: "measure" | "fix" | "verify" | "note"; text: string; fixes?: number[]; fixOrdinal?: number; evidence?: string }[]; unknown: number } {
  const entries: { verb: "measure" | "fix" | "verify" | "note"; text: string; fixes?: number[]; fixOrdinal?: number; evidence?: string }[] = [];
  let unknown = 0;
  for (const line of text.split(/\r?\n/).flatMap(splitLedgerLine)) {
    if (entries.length >= 50) break;
    const match = /^LEDGER ([^:]+):\s*(.*)$/.exec(line);
    if (!match) continue;
    const verb = match[1]!.trim();
    if (!["measure", "fix", "verify", "note"].includes(verb)) { unknown++; continue; }
    let body = match[2]!.trim();
    // `(fixes N)` names ledger ROW N (rows count across all verbs). The form models write on their own, `(fix entry N)` or `(fixes entry N)`,
    // means the Nth FIX row; it is kept as fixOrdinal and resolved against the stored ledger by resolveFixOrdinal, so it never links a row that is not a fix.
    const link = verb === "verify" ? /\s+\(fix(?:es)?(\s+entry)?\s+(\d+)\)\s*$/i.exec(body) : null;
    if (link) body = body.slice(0, link.index).trim();
    const number = link ? Number(link[2]) : 0;
    // A verify carries its proof: a trailing [result] if the agent wrote one, else the line itself (what it ran and saw). A verify with no link still verifies nothing.
    const bracket = verb === "verify" ? /\s*\[([^\]]+)\]\s*$/.exec(body) : null;
    const evidence = verb === "verify" ? (bracket ? bracket[1]!.trim().slice(0, 500) : body.slice(0, 500)) : "";
    if (bracket) body = body.slice(0, bracket.index).trim();
    if (body) entries.push({ verb: verb as "measure" | "fix" | "verify" | "note", text: body.slice(0, 500), ...(verb === "verify" && evidence ? { evidence } : {}), ...(link && !link[1] ? { fixes: [number] } : {}), ...(link && link[1] ? { fixOrdinal: number } : {}) });
  }
  return { entries, unknown };
}

/** The row number of the Nth fix in the ledger, or undefined when there is no such fix (an out-of-range link links nothing). */
export function resolveFixOrdinal(ledger: Ledger, ordinal: number): number | undefined {
  return ledger.entries.filter((e) => e.verb === "fix")[ordinal - 1]?.n;
}

/**
 * A model sometimes writes several entries on one line ("LEDGER measure: a, LEDGER fix: b"). A line that starts with LEDGER is split at every
 * later `LEDGER <known verb>:` marker that follows whitespace, a comma or a semicolon and sits outside square brackets, so each piece is its own entry.
 * An unknown verb after LEDGER is not a marker and stays in the text; a line that does not start with LEDGER is never split.
 */
function splitLedgerLine(line: string): string[] {
  if (!line.startsWith("LEDGER ")) return [line];
  const marker = /LEDGER (?:measure|fix|verify|note):/y;
  const pieces: string[] = []; let start = 0; let depth = 0;
  for (let i = 1; i < line.length; i++) {
    const ch = line[i]!;
    if (ch === "[") depth++; else if (ch === "]" && depth > 0) depth--;
    else if (depth === 0 && ch === "L" && /[\s,;]/.test(line[i - 1]!)) {
      marker.lastIndex = i;
      if (marker.test(line)) { pieces.push(line.slice(start, i).replace(/[\s,;]+$/, "")); start = i; }
    }
  }
  pieces.push(line.slice(start));
  return pieces;
}
