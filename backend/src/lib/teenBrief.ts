// HOME-04: the read-only brief for a teen. Unlike the adult morning note it has no model turn and no tools: it is written here, from a short
// fixed list of sources that belong to the teen and that the teen can already see. Anything not on TEEN_BRIEF_SOURCES is refused at the
// one reader below, so a new source cannot be added by accident: it takes a change to the list, and the audit test (tests/home-04-teen-brief.test.ts)
// pins the list and the imports of these files. Mail, reply alerts, linked accounts, account addresses and other people's items are not sources.
// This file imports no data module; the real readers are in teenBriefSources.ts and are handed in.

/** Every source the teen brief may read. The audit test compares this list with what the composer reads and with the sources file's imports. */
export const TEEN_BRIEF_SOURCES = ["reminders", "tasks", "activity", "weather"] as const;
export type TeenBriefSource = (typeof TEEN_BRIEF_SOURCES)[number];

/** One source: the teen's own short lines (already worded for a teen), or nothing. */
export type TeenBriefReader = (personId: string) => readonly string[] | Promise<readonly string[]>;
export type TeenBriefReaders = Readonly<Record<TeenBriefSource, TeenBriefReader>>;

export class TeenBriefSourceError extends Error {
  constructor(name: string) { super(`The teen brief does not read "${name}".`); }
}

/** The only way the composer reads anything: a name on the allow-list, or it throws before any reader runs. */
export function guardedTeenBriefReader(readers: Readonly<Record<string, TeenBriefReader>>): (name: string, personId: string) => Promise<readonly string[]> {
  return async (name, personId) => {
    if (!(TEEN_BRIEF_SOURCES as readonly string[]).includes(name)) throw new TeenBriefSourceError(name);
    const reader = Object.prototype.hasOwnProperty.call(readers, name) ? readers[name] : undefined;
    if (!reader) return [];
    return reader(personId);
  };
}

const HEADINGS: Record<TeenBriefSource, string> = {
  weather: "Weather",
  reminders: "Your reminders",
  tasks: "Your to-dos",
  activity: "Your creations",
};
const ORDER: readonly TeenBriefSource[] = ["weather", "reminders", "tasks", "activity"];
const MAX_LINES = 5;
const MAX_LINE = 120;

const oneLine = (text: string): string => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= MAX_LINE ? flat : `${flat.slice(0, MAX_LINE - 1).trimEnd()}…`;
};

/** The note, or null when every source is empty (a day with nothing to say sends nothing). A source that fails is left out; the others still show. */
export async function composeTeenBrief(personId: string, read: (name: string, personId: string) => Promise<readonly string[]>): Promise<{ text: string; read: TeenBriefSource[] } | null> {
  const sections: string[] = [];
  const asked: TeenBriefSource[] = [];
  for (const name of ORDER) {
    asked.push(name);
    let lines: readonly string[] = [];
    try { lines = await read(name, personId); } catch (error) { if (error instanceof TeenBriefSourceError) throw error; }
    const kept = lines.map(oneLine).filter(Boolean).slice(0, MAX_LINES);
    if (kept.length > 0) sections.push(`${HEADINGS[name]}\n${kept.map((line) => `- ${line}`).join("\n")}`);
  }
  return sections.length > 0 ? { text: ["Good morning. Here is what is on for today.", ...sections].join("\n\n"), read: asked } : null;
}
