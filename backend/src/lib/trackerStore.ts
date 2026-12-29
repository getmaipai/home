// HOME-11: household mini apps that keep data. A tracker is a small table: ordered typed columns plus rows of values (a chore chart, a
// habit tracker, a reading log). This file is the one store; /api/trackers (routes/trackers.ts) and the assistant's tracker actions
// (lib/assistant/tool.ts) both read and write through it, so a rule lives here once.
//
// Reuse check: lists (lib/lists.ts) keep one text line and a done box per item, a shared spec record; a tracker has typed columns, which
// that record cannot hold, so this is a Home-only record next to it with the same id, provenance and clock-stamp rules (no spec change).
//
// Who sees what: a household tracker is read by everyone signed in; a personal one only by the person who made it (not an admin either).
// A child or guest can read a household tracker and check things off; anything that changes its shape or its text is for adults and teens.
import { and, asc, desc, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { isChildBand, isGuestRole } from "@/lib/audience";
import { people, trackerRows, trackerTicks, trackers } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { newTrackerColumnId, newTrackerId, newTrackerRowId, newTrackerTickId } from "@/lib/id";
import type { Result } from "@/lib/result";

export const TRACKER_MAX = 20;
export const TRACKER_ROWS_MAX = 500;
export const TRACKER_COLUMNS_MAX = 12;
export const TRACKER_CELL_MAX = 500;
export const TRACKER_TITLE_MAX = 80;
export const TRACKER_COLUMN_NAME_MAX = 40;

export const TRACKER_KINDS = ["text", "number", "check", "date", "person"] as const;
export type TrackerKind = (typeof TRACKER_KINDS)[number];
export type TrackerScope = "household" | "person";
export type CellValue = string | number | boolean;
export interface TrackerColumn { id: string; name: string; kind: TrackerKind }
export interface ColumnInput { id?: string; name: string; kind: TrackerKind }

export type TrackerRepeat = "daily" | "weekly";
/** A person cell may hold this instead of a person: the chore is for whoever does it. */
export const ANYONE = "anyone";
export interface TrackerStarter { id: "chore_chart" | "habit_tracker"; title: string; scope: TrackerScope; columns: ColumnInput[]; repeat?: TrackerRepeat }
export const TRACKER_STARTERS: readonly TrackerStarter[] = [
  { id: "chore_chart", title: "Chore chart", scope: "household", repeat: "weekly", columns: [{ name: "Chore", kind: "text" }, { name: "Who", kind: "person" }, { name: "Day", kind: "text" }, { name: "Done", kind: "check" }] },
  { id: "habit_tracker", title: "Habit tracker", scope: "person", columns: [{ name: "Habit", kind: "text" }, { name: "Date", kind: "date" }, { name: "Done", kind: "check" }, { name: "Note", kind: "text" }] },
];

export interface TrackerView {
  id: string; scope: TrackerScope; owner_person_id: string; title: string; columns: TrackerColumn[]; row_count: number; repeat: TrackerRepeat | null;
  /** May change the shape and the text of this tracker. */
  can_edit: boolean;
  /** May tick a check cell. Everyone who can see the tracker. */
  can_check: boolean;
  provenance: string; created_at: string; updated_at: string;
}
export interface TrackerRowView { id: string; position: number; cells: Record<string, CellValue>; created_at: string; updated_at: string }
export interface TrackerDetail extends TrackerView { rows: TrackerRowView[] }
export type TrackerResult<T> = Result<T, 400 | 403 | 404>;
export type Actor = { id: string; role: string };
type TrackerRow = typeof trackers.$inferSelect;
type RowRow = typeof trackerRows.$inferSelect;

const fail = <S extends 400 | 403 | 404>(status: S, error: string): { ok: false; status: S; error: string } => ({ ok: false, status, error });
const notFound = () => fail(404, "That tracker is not there any more. Refresh and try again.");
const rowNotFound = () => fail(404, "That row is not there any more. Refresh and try again.");
const limited = (actor: Actor): boolean => isChildBand(actor.role) || isGuestRole(actor.role);
const LOOK_ONLY = "That isn't available here. You can look at a tracker and check things off.";

function columnsOf(row: TrackerRow): TrackerColumn[] {
  try { const parsed = JSON.parse(row.columns) as unknown; return Array.isArray(parsed) ? (parsed as TrackerColumn[]) : []; } catch { return []; }
}
function cellsOf(row: RowRow): Record<string, CellValue> {
  try { const parsed = JSON.parse(row.cells) as unknown; return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, CellValue>) : {}; } catch { return {}; }
}
const liveRows = (trackerId: string): RowRow[] => db.select().from(trackerRows).where(and(eq(trackerRows.trackerId, trackerId), isNull(trackerRows.deletedAt))).orderBy(asc(trackerRows.position)).all();

function toView(actor: Actor, row: TrackerRow, rowCount: number): TrackerView {
  return {
    id: row.id, scope: row.scope, owner_person_id: row.ownerPersonId, title: row.title, columns: columnsOf(row), row_count: rowCount, repeat: row.repeat,
    can_edit: !limited(actor), can_check: true, provenance: row.provenance, created_at: row.createdAt, updated_at: row.updatedAt,
  };
}
/**
 * A child or guest sees only the rows of a tracker that name them in a person column (a chore chart row for Pippa is Pippa's). A tracker
 * with no person column has no owner per row, so it stays whole for them; an unassigned row of one that has a person column is for adults.
 */
function mayTouchRow(actor: Actor, columns: TrackerColumn[], row: RowRow): boolean {
  if (!limited(actor)) return true;
  const personColumns = columns.filter((c) => c.kind === "person");
  if (personColumns.length === 0) return true;
  const cells = cellsOf(row);
  return personColumns.some((c) => cells[c.id] === actor.id || cells[c.id] === ANYONE);
}
const rowsFor = (actor: Actor, tracker: TrackerRow): RowRow[] => { const columns = columnsOf(tracker); return liveRows(tracker.id).filter((r) => mayTouchRow(actor, columns, r)); };

/** Local midnight that starts the current day, or the current week (Monday). */
function periodStart(repeat: TrackerRepeat, now: Date): Date {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (repeat === "weekly") start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
  return start;
}

/** The cells as they read now. On a repeating tracker a check box is ticked only when its latest tick is this period's and says ticked. */
function liveCells(tracker: TrackerRow, row: RowRow, now = new Date()): Record<string, CellValue> {
  const cells = cellsOf(row);
  if (!tracker.repeat) return cells;
  const since = periodStart(tracker.repeat, now).toISOString();
  const checks = columnsOf(tracker).filter((c) => c.kind === "check" && cells[c.id] === true);
  if (checks.length === 0) return cells;
  const ticks = db.select().from(trackerTicks).where(and(eq(trackerTicks.trackerId, tracker.id), eq(trackerTicks.rowId, row.id))).orderBy(desc(trackerTicks.createdAt), desc(trackerTicks.hlc)).all();
  for (const column of checks) {
    const last = ticks.find((t) => t.columnId === column.id);
    if (!last || last.createdAt < since || last.value !== "true") cells[column.id] = false;
  }
  return cells;
}

const toRowView = (tracker: TrackerRow, row: RowRow): TrackerRowView => ({ id: row.id, position: row.position, cells: liveCells(tracker, row), created_at: row.createdAt, updated_at: row.updatedAt });

/** The tracker this person may see, or undefined. A personal tracker is its owner's alone, whatever the role. */
function visible(actor: Actor, id: string): TrackerRow | undefined {
  const row = db.select().from(trackers).where(and(eq(trackers.id, id), isNull(trackers.deletedAt))).get();
  if (!row) return undefined;
  return row.scope === "household" || row.ownerPersonId === actor.id ? row : undefined;
}

// ---- validation ------------------------------------------------------------------------------------------------------------------

function checkTitle(title: unknown): Result<string, 400> {
  const text = typeof title === "string" ? title.trim() : "";
  if (!text) return fail(400, "Give the tracker a name.");
  if (text.length > TRACKER_TITLE_MAX) return fail(400, `A tracker name can be at most ${TRACKER_TITLE_MAX} characters.`);
  return { ok: true, value: text };
}

/** Columns in the order given. A column that names an existing id keeps it (and must keep its kind); a new one gets a new id. */
function checkColumns(input: unknown, existing: TrackerColumn[] = []): Result<TrackerColumn[], 400> {
  if (!Array.isArray(input) || input.length === 0) return fail(400, "A tracker needs at least one column.");
  if (input.length > TRACKER_COLUMNS_MAX) return fail(400, `A tracker can have at most ${TRACKER_COLUMNS_MAX} columns.`);
  const seen = new Set<string>();
  const out: TrackerColumn[] = [];
  for (const raw of input as ColumnInput[]) {
    const name = typeof raw?.name === "string" ? raw.name.trim() : "";
    if (!name) return fail(400, "Every column needs a name.");
    if (name.length > TRACKER_COLUMN_NAME_MAX) return fail(400, `A column name can be at most ${TRACKER_COLUMN_NAME_MAX} characters.`);
    if (!TRACKER_KINDS.includes(raw.kind)) return fail(400, `Column "${name}" must hold text, number, check, date or person.`);
    if (seen.has(name.toLowerCase())) return fail(400, `There are two columns named "${name}". Give each column its own name.`);
    seen.add(name.toLowerCase());
    const before = raw.id ? existing.find((c) => c.id === raw.id) : undefined;
    if (raw.id && !before) return fail(400, `Column "${name}" is not in this tracker. Refresh and try again.`);
    if (before && before.kind !== raw.kind) return fail(400, `Column "${name}" cannot change from ${before.kind} to ${raw.kind}. Add a new column instead.`);
    out.push({ id: before?.id ?? newTrackerColumnId(), name, kind: raw.kind });
  }
  return { ok: true, value: out };
}

function personId(value: string): string | undefined {
  const all = db.select().from(people).where(isNull(people.deletedAt)).all();
  const byId = all.find((p) => p.id === value);
  if (byId) return byId.id;
  const named = all.filter((p) => p.displayName.trim().toLowerCase() === value.trim().toLowerCase());
  return named.length === 1 ? named[0]!.id : undefined;
}

/** One cell checked for its column's kind. `undefined` means clear it. */
function checkCell(column: TrackerColumn, value: unknown): Result<CellValue | undefined, 400> {
  if (value === null || value === undefined || value === "") return { ok: true, value: undefined };
  const label = `"${column.name}"`;
  switch (column.kind) {
    case "text":
    case "date":
    case "person": {
      if (typeof value !== "string") return fail(400, `${label} needs text.`);
      const text = value.trim();
      if (!text) return { ok: true, value: undefined };
      if (text.length > TRACKER_CELL_MAX) return fail(400, `${label} can hold at most ${TRACKER_CELL_MAX} characters.`);
      if (column.kind === "text") return { ok: true, value: text };
      if (column.kind === "date") {
        const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
        const day = m ? new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))) : null;
        return day && day.toISOString().slice(0, 10) === text ? { ok: true, value: text } : fail(400, `${label} needs a date written YYYY-MM-DD, like 2026-12-24.`);
      }
      if (text.toLowerCase() === ANYONE) return { ok: true, value: ANYONE };
      const id = personId(text);
      return id ? { ok: true, value: id } : fail(400, `There is no one named "${text.slice(0, 60)}" in your home. Pick someone from the list.`);
    }
    case "number": {
      const n = typeof value === "number" ? value : typeof value === "string" && /^\s*-?\d+(\.\d+)?\s*$/.test(value) ? Number(value) : NaN;
      return Number.isFinite(n) ? { ok: true, value: n } : fail(400, `${label} needs a number.`);
    }
    case "check": {
      if (typeof value === "boolean") return { ok: true, value };
      const word = typeof value === "string" ? value.trim().toLowerCase() : "";
      if (word === "true" || word === "yes") return { ok: true, value: true };
      if (word === "false" || word === "no") return { ok: true, value: false };
      return fail(400, `${label} needs yes or no.`);
    }
  }
}

/** The values a person or the model wrote, keyed by column id or column name, checked and keyed by id. */
export function resolveCells(columns: TrackerColumn[], values: unknown): Result<Record<string, CellValue | undefined>, 400> {
  if (!values || typeof values !== "object" || Array.isArray(values)) return fail(400, "Send the row's values as column and value pairs.");
  const out: Record<string, CellValue | undefined> = {};
  for (const [key, raw] of Object.entries(values as Record<string, unknown>)) {
    const column = columns.find((c) => c.id === key) ?? columns.find((c) => c.name.toLowerCase() === key.trim().toLowerCase());
    if (!column) return fail(400, `There is no column called "${key.slice(0, 60)}" in this tracker.`);
    const checked = checkCell(column, raw);
    if (!checked.ok) return checked;
    out[column.id] = checked.value;
  }
  return { ok: true, value: out };
}

function merge(base: Record<string, CellValue>, patch: Record<string, CellValue | undefined>): Record<string, CellValue> {
  const next = { ...base };
  for (const [id, value] of Object.entries(patch)) { if (value === undefined) delete next[id]; else next[id] = value; }
  return next;
}

// ---- trackers --------------------------------------------------------------------------------------------------------------------

export interface TrackerCreate { title?: string; columns?: ColumnInput[]; scope?: TrackerScope; starter?: string; source?: "hub" | "chat"; repeat?: TrackerRepeat | null }

/** The draft behind a create call, checked without writing: the same rules the write uses. */
function draftOf(actor: Actor, input: TrackerCreate): TrackerResult<{ title: string; columns: TrackerColumn[]; scope: TrackerScope; repeat: TrackerRepeat | null }> {
  if (limited(actor)) return fail(403, LOOK_ONLY);
  const starter = input.starter ? TRACKER_STARTERS.find((s) => s.id === input.starter) : undefined;
  if (input.starter && !starter) return fail(400, "There is no starter like that. Pick the chore chart or the habit tracker.");
  const title = checkTitle(input.title ?? starter?.title);
  if (!title.ok) return title;
  const columns = checkColumns(input.columns ?? starter?.columns);
  if (!columns.ok) return columns;
  const scope = input.scope ?? starter?.scope ?? "household";
  if (scope !== "household" && scope !== "person") return fail(400, "A tracker is for the household or for you alone.");
  return { ok: true, value: { title: title.value, columns: columns.value, scope, repeat: input.repeat === undefined ? starter?.repeat ?? null : input.repeat } };
}

/** Why this tracker could not be made, in plain words, or null when it can. */
export function checkTrackerDraft(actor: Actor, input: TrackerCreate): string | null {
  const draft = draftOf(actor, input);
  if (!draft.ok) return draft.error;
  return db.select().from(trackers).where(isNull(trackers.deletedAt)).all().filter((t) => t.scope === "household" || t.ownerPersonId === actor.id).length >= TRACKER_MAX ? `Your household already has ${TRACKER_MAX} trackers. Delete one first.` : null;
}
export function draftSummary(actor: Actor, input: TrackerCreate): { title: string; scope: TrackerScope; columns: TrackerColumn[] } | null {
  const draft = draftOf(actor, input);
  return draft.ok ? draft.value : null;
}

export function createTracker(actor: Actor, input: TrackerCreate): TrackerResult<TrackerView> {
  const draft = draftOf(actor, input);
  if (!draft.ok) return draft;
  const problem = checkTrackerDraft(actor, input);
  if (problem) return fail(400, problem);
  const now = new Date().toISOString();
  const row: TrackerRow = {
    id: newTrackerId(), scope: draft.value.scope, ownerPersonId: actor.id, title: draft.value.title, columns: JSON.stringify(draft.value.columns), repeat: draft.value.repeat,
    provenance: input.source ?? "hub", hlc: nextHlc(), createdAt: now, updatedAt: now, deletedAt: null,
  };
  db.insert(trackers).values(row).run();
  return { ok: true, value: toView(actor, row, 0) };
}

export function listTrackers(actor: Actor): TrackerView[] {
  return db.select().from(trackers).where(isNull(trackers.deletedAt)).all()
    .filter((row) => row.scope === "household" || row.ownerPersonId === actor.id)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .map((row) => toView(actor, row, rowsFor(actor, row).length));
}

export function getTracker(actor: Actor, id: string): TrackerResult<TrackerDetail> {
  const row = visible(actor, id);
  if (!row) return notFound();
  const rows = rowsFor(actor, row);
  return { ok: true, value: { ...toView(actor, row, rows.length), rows: rows.map((r) => toRowView(row, r)) } };
}

/** A tracker the person names by id, or by its title (any case) when the id is not given. */
export function findTracker(actor: Actor, ref: { id?: string; title?: string }): TrackerResult<TrackerView> {
  if (ref.id) { const row = visible(actor, ref.id); return row ? { ok: true, value: toView(actor, row, liveRows(row.id).length) } : notFound(); }
  const want = (ref.title ?? "").trim().toLowerCase();
  if (!want) return fail(400, "Say which tracker, by its name or id.");
  const hits = listTrackers(actor).filter((t) => t.title.toLowerCase() === want);
  if (hits.length === 1) return { ok: true, value: hits[0]! };
  return hits.length === 0 ? fail(404, `There is no tracker called "${(ref.title ?? "").slice(0, 60)}".`) : fail(400, `More than one tracker is called "${(ref.title ?? "").slice(0, 60)}". Use its id.`);
}

export function updateTracker(actor: Actor, id: string, edit: { title?: string; columns?: ColumnInput[]; repeat?: TrackerRepeat | null }): TrackerResult<TrackerView> {
  const row = visible(actor, id);
  if (!row) return notFound();
  if (limited(actor)) return fail(403, LOOK_ONLY);
  const patch: Partial<TrackerRow> = {};
  if (edit.title !== undefined) { const t = checkTitle(edit.title); if (!t.ok) return t; patch.title = t.value; }
  if (edit.repeat !== undefined) patch.repeat = edit.repeat;
  let dropped: string[] = [];
  if (edit.columns !== undefined) {
    const before = columnsOf(row);
    const c = checkColumns(edit.columns, before);
    if (!c.ok) return c;
    dropped = before.filter((b) => !c.value.some((n) => n.id === b.id)).map((b) => b.id);
    patch.columns = JSON.stringify(c.value);
  }
  const stamp = { ...patch, updatedAt: new Date().toISOString(), hlc: nextHlc() };
  db.update(trackers).set(stamp).where(eq(trackers.id, id)).run();
  if (dropped.length > 0) {
    for (const r of db.select().from(trackerRows).where(eq(trackerRows.trackerId, id)).all()) {
      const cells = cellsOf(r);
      if (!dropped.some((d) => d in cells)) continue;
      for (const d of dropped) delete cells[d];
      db.update(trackerRows).set({ cells: JSON.stringify(cells), updatedAt: stamp.updatedAt, hlc: nextHlc() }).where(eq(trackerRows.id, r.id)).run();
    }
  }
  return { ok: true, value: toView(actor, { ...row, ...stamp }, liveRows(id).length) };
}

export function deleteTracker(actor: Actor, id: string): TrackerResult<{ id: string }> {
  const row = visible(actor, id);
  if (!row) return notFound();
  if (limited(actor)) return fail(403, LOOK_ONLY);
  db.update(trackers).set({ deletedAt: new Date().toISOString(), updatedAt: new Date().toISOString(), hlc: nextHlc() }).where(eq(trackers.id, id)).run();
  return { ok: true, value: { id } };
}

// ---- rows ------------------------------------------------------------------------------------------------------------------------

/** The cells a new row would hold, checked without writing (the card the assistant shows says them back). */
export function checkNewRow(actor: Actor, trackerId: string, values: unknown): TrackerResult<{ tracker: TrackerView; cells: Record<string, CellValue> }> {
  const row = visible(actor, trackerId);
  if (!row) return notFound();
  if (limited(actor)) return fail(403, LOOK_ONLY);
  const view = toView(actor, row, liveRows(row.id).length);
  if (view.row_count >= TRACKER_ROWS_MAX) return fail(400, `This tracker already has ${TRACKER_ROWS_MAX} rows. Delete some before adding more.`);
  const cells = resolveCells(view.columns, values);
  if (!cells.ok) return cells;
  return { ok: true, value: { tracker: view, cells: merge({}, cells.value) } };
}

export function addRow(actor: Actor, trackerId: string, values: unknown): TrackerResult<TrackerRowView> {
  const checked = checkNewRow(actor, trackerId, values);
  if (!checked.ok) return checked;
  const last = db.select({ position: trackerRows.position }).from(trackerRows).where(eq(trackerRows.trackerId, trackerId)).orderBy(asc(trackerRows.position)).all().at(-1);
  const now = new Date().toISOString();
  const row: RowRow = {
    id: newTrackerRowId(), trackerId, position: (last?.position ?? 0) + 1, cells: JSON.stringify(checked.value.cells),
    provenance: "hub", hlc: nextHlc(), createdAt: now, updatedAt: now, deletedAt: null,
  };
  // A box that starts ticked is a tick too: every writer of a check cell writes its history, so the history never disagrees with the cell.
  const startedTicked = checked.value.tracker.columns.filter((c) => c.kind === "check" && checked.value.cells[c.id] === true);
  db.transaction(() => {
    db.insert(trackerRows).values(row).run();
    for (const column of startedTicked) writeTick({ trackerId, rowId: row.id, columnId: column.id, value: true, personId: actor.id, now });
    db.update(trackers).set({ updatedAt: now, hlc: nextHlc() }).where(eq(trackers.id, trackerId)).run();
  });
  return { ok: true, value: toRowView(visible(actor, trackerId)!, row) };
}

/** The one writer of a tick: append-only, the person is the one the caller took from the session. */
function writeTick(t: { trackerId: string; rowId: string; columnId: string; value: boolean; personId: string; now: string }): void {
  db.insert(trackerTicks).values({
    id: newTrackerTickId(), trackerId: t.trackerId, rowId: t.rowId, columnId: t.columnId, value: JSON.stringify(t.value), personId: t.personId,
    provenance: "session", hlc: nextHlc(), createdAt: t.now, updatedAt: t.now,
  }).run();
}

const rowOf = (trackerId: string, rowId: string): RowRow | undefined => db.select().from(trackerRows).where(and(eq(trackerRows.id, rowId), eq(trackerRows.trackerId, trackerId))).get();

/** Change cells of a row. A child or guest may only set check cells. */
export function updateRow(actor: Actor, trackerId: string, rowId: string, values: unknown): TrackerResult<TrackerRowView> {
  const tracker = visible(actor, trackerId);
  if (!tracker) return notFound();
  const row = rowOf(trackerId, rowId);
  if (!row || row.deletedAt) return rowNotFound();
  const columns = columnsOf(tracker);
  if (!mayTouchRow(actor, columns, row)) return rowNotFound();
  const patch = resolveCells(columns, values);
  if (!patch.ok) return patch;
  if (limited(actor) && Object.keys(patch.value).some((id) => columns.find((c) => c.id === id)?.kind !== "check")) return fail(403, LOOK_ONLY);
  const now = new Date().toISOString();
  const before = liveCells(tracker, row);
  const after = merge(cellsOf(row), patch.value);
  const next = { cells: JSON.stringify(after), updatedAt: now, hlc: nextHlc() };
  // A check that really flipped is one append-only tick by the signed-in person (never a person from the request); setting a box to what it
  // already holds writes nothing. The cell and its tick are one write.
  const flipped = columns.filter((c) => c.kind === "check" && c.id in patch.value && (before[c.id] === true) !== (after[c.id] === true));
  db.transaction(() => {
    db.update(trackerRows).set(next).where(eq(trackerRows.id, rowId)).run();
    for (const column of flipped) writeTick({ trackerId, rowId, columnId: column.id, value: after[column.id] === true, personId: actor.id, now });
  });
  return { ok: true, value: toRowView(tracker, { ...row, ...next }) };
}

// ---- who ticked what, when ---------------------------------------------------------------------------------------------------------

/** One TrackerTick (spec record) plus the display name of the person, for the page. */
export interface TickView {
  id: string; row_id: string; column_id: string; value: boolean | number | string; person_id: string; person_name: string;
  provenance: { source_kind: string; engine: string };
  clock: { created_at: string; updated_at: string; hlc: string };
}

/** The tick history of a tracker, newest first. A child or guest sees only the ticks on rows that are theirs. */
export function listTicks(actor: Actor, trackerId: string, limit = 500): TrackerResult<TickView[]> {
  const tracker = visible(actor, trackerId);
  if (!tracker) return notFound();
  const columns = columnsOf(tracker);
  const allowed = new Set(rowsFor(actor, tracker).map((r) => r.id));
  const names = new Map(db.select({ id: people.id, name: people.displayName }).from(people).all().map((p) => [p.id, p.name]));
  const rows = db.select().from(trackerTicks).where(eq(trackerTicks.trackerId, trackerId)).orderBy(desc(trackerTicks.createdAt), desc(trackerTicks.hlc)).all();
  const known = new Set(columns.map((c) => c.id));
  const out: TickView[] = [];
  for (const r of rows) {
    if (!allowed.has(r.rowId) || !known.has(r.columnId)) continue;
    out.push({
      id: r.id, row_id: r.rowId, column_id: r.columnId, value: JSON.parse(r.value) as boolean | number | string, person_id: r.personId,
      person_name: names.get(r.personId) ?? "", provenance: { source_kind: r.provenance, engine: "hub" },
      clock: { created_at: r.createdAt, updated_at: r.updatedAt, hlc: r.hlc },
    });
    if (out.length >= limit) break;
  }
  return { ok: true, value: out };
}

export function deleteRow(actor: Actor, trackerId: string, rowId: string): TrackerResult<{ id: string }> {
  if (!visible(actor, trackerId)) return notFound();
  const row = rowOf(trackerId, rowId);
  if (!row || row.deletedAt) return rowNotFound();
  if (limited(actor)) return fail(403, LOOK_ONLY);
  const now = new Date().toISOString();
  db.update(trackerRows).set({ deletedAt: now, updatedAt: now, hlc: nextHlc() }).where(eq(trackerRows.id, rowId)).run();
  return { ok: true, value: { id: rowId } };
}

/** Undo for a delete: the row comes back in its old place. */
export function restoreRow(actor: Actor, trackerId: string, rowId: string): TrackerResult<TrackerRowView> {
  const tracker = visible(actor, trackerId);
  if (!tracker) return notFound();
  const row = rowOf(trackerId, rowId);
  if (!row) return rowNotFound();
  if (limited(actor)) return fail(403, LOOK_ONLY);
  if (!row.deletedAt) return { ok: true, value: toRowView(tracker, row) };
  if (liveRows(trackerId).length >= TRACKER_ROWS_MAX) return fail(400, `This tracker already has ${TRACKER_ROWS_MAX} rows. Delete some before bringing one back.`);
  const next = { deletedAt: null, updatedAt: new Date().toISOString(), hlc: nextHlc() };
  db.update(trackerRows).set(next).where(eq(trackerRows.id, rowId)).run();
  return { ok: true, value: toRowView(tracker, { ...row, ...next }) };
}

// ---- export ----------------------------------------------------------------------------------------------------------------------

/** A cell that a spreadsheet would run as a formula starts with an apostrophe instead. */
const defuse = (text: string): string => (/^[=+\-@\t\r]/.test(text) ? `'${text}` : text);
const quote = (text: string): string => (/[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text);

export function trackerCsv(actor: Actor, id: string): TrackerResult<{ filename: string; csv: string }> {
  const detail = getTracker(actor, id);
  if (!detail.ok) return detail;
  const { columns, rows, title } = detail.value;
  const names = new Map(db.select().from(people).all().map((p) => [p.id, p.displayName]));
  const line = (cells: string[]) => cells.map(quote).join(",");
  const out = [line(columns.map((c) => defuse(c.name)))];
  for (const row of rows) {
    out.push(line(columns.map((c) => {
      const value = row.cells[c.id];
      if (c.kind === "check") return value === true ? "yes" : "no";
      if (value === undefined) return "";
      if (c.kind === "number") return String(value);
      if (c.kind === "person") return defuse(value === ANYONE ? "Anyone" : names.get(String(value)) ?? "");
      return defuse(String(value));
    })));
  }
  const stem = title.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "tracker";
  return { ok: true, value: { filename: `${stem}.csv`, csv: `${out.join("\r\n")}\r\n` } };
}

/** One line per tracker the person can see: its id, title, scope and columns. For the assistant's tracker_list. */
export function trackerLines(actor: Actor): string[] {
  return listTrackers(actor).map((t) => `tracker ${t.id}: "${t.title}" (${t.scope === "person" ? "personal" : "household"}, ${t.row_count} rows; columns: ${t.columns.map((c) => `${c.name} (${c.kind})`).join(", ")})`);
}

/** A row's values as one plain phrase ("Chore = Dishes, Who = Sage, Done = no"), for the card that asks first and the reply after. */
export function describeCells(columns: TrackerColumn[], cells: Record<string, CellValue>): string {
  const names = new Map(db.select().from(people).all().map((p) => [p.id, p.displayName]));
  return columns.filter((c) => cells[c.id] !== undefined).map((c) => {
    const value = cells[c.id]!;
    return `${c.name} = ${c.kind === "check" ? (value === true ? "yes" : "no") : c.kind === "person" ? (value === ANYONE ? "Anyone" : names.get(String(value)) ?? String(value)) : String(value)}`;
  }).join(", ");
}

/** Tick (or untick) the one row whose cells match the words given, for the assistant: "Chore" = "dishes" finds the Dishes row. */
export function tickRowByValues(actor: Actor, ref: { id?: string; title?: string }, match: unknown, done: boolean): TrackerResult<{ tracker: TrackerView; row: TrackerRowView }> {
  const found = findTracker(actor, ref);
  if (!found.ok) return found;
  const tracker = found.value;
  const check = tracker.columns.find((c) => c.kind === "check");
  if (!check) return fail(400, `The tracker "${tracker.title}" has no check column to tick.`);
  const wanted = resolveCells(tracker.columns, match);
  if (!wanted.ok) return wanted;
  const entries = Object.entries(wanted.value).filter(([, v]) => v !== undefined);
  if (entries.length === 0) return fail(400, "Say which row, with a value such as the chore's name.");
  const same = (a: CellValue | undefined, b: CellValue | undefined) => (typeof a === "string" && typeof b === "string" ? a.trim().toLowerCase() === b.trim().toLowerCase() : a === b);
  const hits = getTracker(actor, tracker.id);
  if (!hits.ok) return hits;
  const rows = hits.value.rows.filter((r) => entries.every(([id, v]) => same(r.cells[id], v)));
  if (rows.length === 0) return fail(404, "No row matches that. Say the row's words as they are in the tracker.");
  if (rows.length > 1) return fail(400, "More than one row matches that (more than one). Add who or the day to pick one.");
  const updated = updateRow(actor, tracker.id, rows[0]!.id, { [check.id]: done });
  return updated.ok ? { ok: true, value: { tracker, row: updated.value } } : updated;
}
