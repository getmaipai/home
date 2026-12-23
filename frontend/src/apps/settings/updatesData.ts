import { i18n } from "@lingui/core";
import type { UpdateProjection } from "@/lib/api";

export interface UpdateRow {
  kind: "app" | "stack" | "engine" | "model" | "reference" | "robot";
  id: string;
  name: string;
  installed: string | null;
  available: string | null;
  lastChecked: string | null;
  notes: string | null;
  /** Robot rows, and the Home row on a hub that sends it: the hub's own verdict, since a robot with an unknown
   * installed version must never read as behind. */
  updateAvailable?: boolean;
  /** Stack row only: the Stack can update itself (installed by its own installer), so the page offers Update. */
  canApply?: boolean;
  /** Robot and Stack rows only: why no action is offered. */
  blockedBy?: string | null;
  /** Robot rows only: secondary detail (the body's software version). */
  detail?: string | null;
  /** The release page for this row's available version. */
  notesUrl?: string | null;
  /** OPS-03: the build before this one. An engine row offers Go back to it; the Home row only names it. */
  previous?: string | null;
}

export function rowsFrom(projection: UpdateProjection): UpdateRow[] {
  const rows: UpdateRow[] = [
    { kind: "app", id: "app", name: "MaiPai Home", installed: projection.installed, available: projection.latest, lastChecked: projection.checkedAt, notes: projection.error ?? projection.summary, notesUrl: projection.url, updateAvailable: projection.updateAvailable, previous: projection.previous_version ?? null },
  ];
  if (projection.stackSelf) {
    const self = projection.stackSelf;
    rows.push({
      kind: "stack", id: "stack:self", name: i18n._({ id: "MaiPai Stack", message: "MaiPai Stack" }), installed: self.installed, available: self.available, lastChecked: self.last_checked, notes: self.notes ?? null, notesUrl: self.notesUrl ?? null,
      // A Stack placed by Home's installer cannot update itself: the row says why instead of offering anything.
      canApply: self.managed,
      blockedBy: self.available !== null && self.available !== self.installed && !self.managed ? self.managed_reason : null,
    });
  }
  if (projection.stack) {
    for (const engine of projection.stack.engines) {
      rows.push({ kind: "engine", id: `engine:${engine.name}`, name: engine.name, installed: engine.installed, available: engine.availableKnown ? engine.available : null, lastChecked: engine.lastChecked, notes: engine.notes, previous: engine.previous ?? null });
    }
    for (const model of projection.stack.models.entries) {
      rows.push({ kind: "model", id: `model:${model.id}`, name: model.id, installed: model.installed, available: model.available, lastChecked: projection.stack.models.lastChecked, notes: null });
    }
  }
  if (projection.reference) {
    for (const reference of projection.reference.entries) {
      rows.push({ kind: "reference", id: `reference:${reference.id}`, name: reference.name, installed: reference.installed, available: reference.available, lastChecked: reference.lastChecked, notes: reference.notes });
    }
  }
  for (const robot of projection.robots ?? []) {
    rows.push({
      kind: "robot",
      id: `robot:${robot.id}`,
      name: robot.name,
      installed: robot.installed,
      available: robot.latest,
      lastChecked: robot.lastChecked,
      notes: null,
      updateAvailable: robot.updateAvailable,
      blockedBy: robot.blockedBy,
      detail: robot.daemonVersion ? i18n._({ id: "Body software {version}", message: "Body software {version}", values: { version: robot.daemonVersion } }) : null,
    });
  }
  return rows;
}

export function hasUpdate(row: UpdateRow): boolean {
  if (row.kind === "robot") return row.updateAvailable === true;
  if (row.kind === "app" && row.updateAvailable !== undefined) return row.updateAvailable;
  return row.available !== null && row.available !== row.installed;
}

/** The Home and Stack rows with a newer release waiting: what the rail's Updates entry and the page's "What's new" cards show. */
export function pendingReleaseRows(projection: UpdateProjection): UpdateRow[] {
  return rowsFrom(projection).filter((row) => (row.kind === "app" || row.kind === "stack") && hasUpdate(row));
}
