export type EntryKind = "journal" | "gratitude" | "maintenance";

export interface Checklist {
  title: string;
  body: string;
}

export interface Entry {
  kind: EntryKind;
  title: string;
  heading: string;
  line: string;
}

const LEAD_INS = [
  /^oh and\b/i,
  /^and also\b/i,
  /^also\b/i,
  /^plus\b/i,
  /^then\b/i,
  /^(?:i(?: just)? (?:need|have) to|i must|i should|i'll|i will|let me|remember to|don't forget to)\b/i,
];

function utcDate(now: Date): string {
  return now.toISOString().slice(0, 10);
}

function sentenceCase(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return "";
  return trimmed[0]!.toUpperCase() + trimmed.slice(1);
}

function stripLeadIns(text: string): { text: string; changed: boolean } {
  let out = text.trim();
  let changed = false;
  for (const pattern of LEAD_INS) {
    const next = out.replace(pattern, "").trim();
    if (next !== out) {
      out = next;
      changed = true;
    }
  }
  return { text: out, changed };
}

/** True when the turn is the request itself, not a task. */
export function isSaveIntent(text: string): boolean {
  const t = text.trim().toLowerCase().replace(/[.!]+$/, "");
  if (!t) return false;
  const patterns = [
    /^(?:ok(?:ay)?[,\s]*)?(?:please\s+)?save (?:it|that|this)(?: as a note)?$/,
    /^(?:ok(?:ay)?[,\s]*)?(?:please\s+)?(?:write|note|put) (?:it|that|this) down$/,
    /^(?:ok(?:ay)?[,\s]*)?(?:please\s+)?keep (?:it|that|this)$/,
    /^(?:ok(?:ay)?[,\s]*)?(?:please\s+)?(?:make|take) a note (?:of|about) (?:it|that|this)$/,
  ];
  return patterns.some((p) => p.test(t));
}

function splitTasks(turn: string): string[] {
  const head = stripLeadIns(turn);
  const parts = head.text
    .split(/,|\band\b|\balso\b/i)
    .map((part) => part.trim())
    .filter((part) => part.length > 0 && !/^oh$/i.test(part));
  if (parts.length > 1) return parts.map(sentenceCase);
  // A fragment that opens with an -ing word is a thought, not a task: keep it as spoken.
  if (!head.changed && /^[\w']+ing\b/i.test(head.text)) return [head.text];
  return [sentenceCase(head.text)];
}

/** Turns a brain dump into one dated checklist. Nothing said is dropped. */
export function buildChecklist(turns: string[], now: Date): Checklist {
  const date = utcDate(now);
  const items: string[] = [];
  for (const turn of turns) {
    const trimmed = turn.trim();
    if (!trimmed || isSaveIntent(trimmed)) continue;
    for (const task of splitTasks(trimmed)) {
      const item = task.trim();
      if (item) items.push(`- [ ] ${item}`);
    }
  }
  return { title: `Checklist ${date}`, body: items.join("\n") };
}

// Past tense work on a household thing: replace, fix, clean, service, change.
const MAINTENANCE = /\b(replaced|fixed|cleaned|serviced|changed|swapped|repaired|installed|refilled|unclogged|maintained)\b/i;

/** Classify one sentence into an entry, or null when it is not one. */
export function classifyEntry(sentence: string, now: Date): Entry | null {
  const text = sentence.trim();
  if (!text) return null;
  const date = utcDate(now);

  const journal = /^journal:\s*(.*)$/i.exec(text);
  if (journal) {
    const line = sentenceCase(journal[1] ?? "");
    if (!line) return null;
    return { kind: "journal", title: `Journal ${date}`, heading: date, line };
  }

  if (/^(?:i(?: am|i'm)? )?(?:grateful|thankful|gratitude)\b/i.test(text)) {
    return { kind: "gratitude", title: `Gratitude ${date}`, heading: date, line: sentenceCase(text) };
  }

  if (MAINTENANCE.test(text)) {
    return { kind: "maintenance", title: "Maintenance log", heading: date, line: sentenceCase(text) };
  }

  return null;
}