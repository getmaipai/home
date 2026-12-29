import { useState } from "react";
import { i18n } from "@lingui/core";
import { Checkbox } from "@maipai/ui/src/ui/checkbox";
import { Input } from "@maipai/ui/src/ui/input";
import type { PersonRosterEntry, TrackerColumnView, TrackerRowView } from "@/lib/api";
import { TickStamp } from "./TickStamp";

export const CELL_MAX = 500;
export type CellValue = string | number | boolean | null;
type Props = { column: TrackerColumnView; row: TrackerRowView; label: string; canEdit: boolean; canCheck: boolean; people: PersonRosterEntry[]; onSave: (rowId: string, columnId: string, value: CellValue) => void };

/** A text, number or date cell: typed freely, saved when the person leaves it. The key (the stored value) remounts it after a save. */
function TypedCell({ column, row, label, canEdit, onSave }: Pick<Props, "column" | "row" | "label" | "canEdit" | "onSave">) {
  const stored = row.cells[column.id];
  const [text, setText] = useState(stored === undefined ? "" : String(stored));
  const commit = (next: string) => { if (next.trim() !== (stored === undefined ? "" : String(stored))) onSave(row.id, column.id, next.trim() === "" ? null : next.trim()); };
  return <><Input
    value={text} aria-label={label} disabled={!canEdit} maxLength={CELL_MAX}
    type={column.kind === "number" ? "number" : column.kind === "date" ? "date" : "text"}
    {...(column.kind === "number" ? { inputMode: "decimal" as const, step: "any" } : {})}
    onChange={(event) => { setText(event.target.value); if (column.kind === "date" && event.target.value.length === 10) commit(event.target.value); }}
    onBlur={() => commit(text)}
    onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }}
  /></>;
}

/** One cell, by its column's kind. A check box is open to anyone who can see the tracker; everything else needs edit rights. */
export function TrackerCell({ column, row, label, canEdit, canCheck, people, onSave }: Props) {
  const stored = row.cells[column.id];
  if (column.kind === "check") {
    return <><Checkbox checked={stored === true} disabled={!canCheck} aria-label={label} onCheckedChange={(next) => onSave(row.id, column.id, next === true)} /><TickStamp rowId={row.id} columnId={column.id} /></>;
  }
  if (column.kind === "person") {
    return <select
      aria-label={label} value={typeof stored === "string" ? stored : ""} disabled={!canEdit}
      className="h-12 w-full min-w-32 rounded-md border border-input bg-transparent px-2 text-body"
      onChange={(event) => onSave(row.id, column.id, event.currentTarget.value === "" ? null : event.currentTarget.value)}
    >
      <option value="">{i18n._({ id: "Nobody", message: "Nobody" })}</option>
      <option value="anyone">{i18n._({ id: "Anyone", message: "Anyone" })}</option>
      {people.map((person) => <option key={person.id} value={person.id}>{person.display_name}</option>)}
    </select>;
  }
  return <TypedCell key={`${row.id}:${column.id}:${String(stored)}`} column={column} row={row} label={label} canEdit={canEdit} onSave={onSave} />;
}
