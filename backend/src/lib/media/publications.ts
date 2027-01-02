// The family as a source (video-sources research, section 1): publishing is a person's deliberate "show this to the family" with a
// title and a description. Seeing it still goes through the file's own share and audience gates; this record only adds the words
// and says which clips a creator page lists. Household values outside the settings registry (registry keys are spec-owned).
import { and, eq, like } from "drizzle-orm";
import { db } from "@/db";
import { settingsValues } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { audienceBand } from "@/lib/audience";
import { checkText } from "@/lib/filter/textGate";
import type { PersonRow } from "@/types";

export type Publication = { title: string; description: string; by: string; at: string };

const PREFIX = "media.published.";
const keyOf = (fileId: string): string => `${PREFIX}${fileId}`;
const inHousehold = (key: string) => and(eq(settingsValues.scope, "household"), eq(settingsValues.key, key));

function parse(value: string): Publication | null {
  try {
    const record = JSON.parse(value) as Partial<Publication>;
    return typeof record.title === "string" && typeof record.by === "string" && typeof record.at === "string" ? { title: record.title, description: record.description ?? "", by: record.by, at: record.at } : null;
  } catch { return null; }
}

export function publicationOf(fileId: string): Publication | null {
  const row = db.select().from(settingsValues).where(inHousehold(keyOf(fileId))).get();
  return row ? parse(row.value) : null;
}

/** The publish words as this viewer may read them: a held title or description comes back empty. */
export function publicationFor(viewer: PersonRow, fileId: string): Publication | null {
  const record = publicationOf(fileId);
  if (!record) return null;
  const band = audienceBand(viewer);
  const ok = (text: string, field: "title" | "transcript") => !text || !checkText({ surface: "reply", actor: viewer, band, text, field, whole: true }).held;
  return { ...record, title: ok(record.title, "title") ? record.title : "", description: ok(record.description, "transcript") ? record.description : "" };
}

export function publishedFileIds(): Map<string, Publication> {
  const rows = db.select().from(settingsValues).where(and(eq(settingsValues.scope, "household"), like(settingsValues.key, `${PREFIX}%`))).all();
  return new Map(rows.flatMap((row) => { const record = parse(row.value); return record ? [[row.key.slice(PREFIX.length), record] as const] : []; }));
}

/** The caller has already shared the file with the household. */
export function recordPublication(fileId: string, record: Publication): void {
  const value = JSON.stringify(record), updatedAt = new Date().toISOString(), hlc = nextHlc();
  db.insert(settingsValues).values({ scope: "household", key: keyOf(fileId), value, hlc, source: "home", updatedAt })
    .onConflictDoUpdate({ target: [settingsValues.scope, settingsValues.key], set: { value, updatedAt, hlc } }).run();
}

export function removePublication(fileId: string): void { db.delete(settingsValues).where(inHousehold(keyOf(fileId))).run(); }
