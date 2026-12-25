import { i18n } from "@lingui/core";
import { Button } from "@maipai/ui/src/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@maipai/ui/src/ui/table";
import type { PersonRosterEntry, TrackerDetail } from "@/lib/api";
import { useIsPhoneLayout } from "@maipai/ui/src/hooks/useIsPhoneLayout";
import { TrackerCell, type CellValue } from "./TrackerCells";

type Props = {
  tracker: TrackerDetail; people: PersonRosterEntry[];
  /** The person to show, or "" for everyone: a row stays when any of its person cells is that person. */
  who: string;
  busy: boolean;
  onSave: (rowId: string, columnId: string, value: CellValue) => void;
  onDelete: (rowId: string) => void;
};

/** The editable table of one tracker. Rows keep their order; a filter only hides the rows that are not the chosen person's. */
export function TrackerTable({ tracker, people, who, busy, onSave, onDelete }: Props) {
  const phone = useIsPhoneLayout();
  const personColumns = tracker.columns.filter((column) => column.kind === "person");
  const shown = tracker.rows.map((row, index) => ({ row, number: index + 1 })).filter(({ row }) => !who || personColumns.some((column) => row.cells[column.id] === who));
  if (tracker.rows.length === 0) return <p className="m-0 p-4 text-muted-foreground">{tracker.can_edit ? i18n._({ id: "No rows yet. Add the first one.", message: "No rows yet. Add the first one." }) : i18n._({ id: "No rows yet.", message: "No rows yet." })}</p>;
  if (shown.length === 0) return <p className="m-0 p-4 text-muted-foreground">{i18n._({ id: "Nothing here for that person.", message: "Nothing here for that person." })}</p>;
  if (phone) return <TrackerCards tracker={tracker} people={people} shown={shown} busy={busy} onSave={onSave} onDelete={onDelete} />;
  return <><Table>
    <TableHeader>
      <TableRow>
        {tracker.columns.map((column) => <TableHead key={column.id} scope="col">{column.name}</TableHead>)}
        {tracker.can_edit ? <TableHead scope="col"><span className="sr-only">{i18n._({ id: "Actions", message: "Actions" })}</span></TableHead> : null}
      </TableRow>
    </TableHeader>
    <TableBody>
      {shown.map(({ row, number }) => <TableRow key={row.id}>
        {tracker.columns.map((column) => <TableCell key={column.id}><div className={column.kind === "check" ? undefined : "min-w-44"}>
          <TrackerCell column={column} row={row} people={people} canEdit={tracker.can_edit} canCheck={tracker.can_check} onSave={onSave}
            label={i18n._({ id: "{column}, row {number}", message: "{column}, row {number}", values: { column: column.name, number } })} />
        </div></TableCell>)}
        {tracker.can_edit ? <TableCell>
          <Button variant="outline" disabled={busy} aria-label={i18n._({ id: "Delete row {number}", message: "Delete row {number}", values: { number } })} onClick={() => onDelete(row.id)}>{i18n._({ id: "Delete", message: "Delete" })}</Button>
        </TableCell> : null}
      </TableRow>)}
    </TableBody>
  </Table></>;
}

/** On a phone each row is a card: its title first, then the person, any other cells with their names, and the tick last, so nothing scrolls sideways. */
function TrackerCards({ tracker, people, shown, busy, onSave, onDelete }: Pick<Props, "tracker" | "people" | "busy" | "onSave" | "onDelete"> & { shown: { row: TrackerDetail["rows"][number]; number: number }[] }) {
  const title = tracker.columns.find((column) => column.kind === "text") ?? tracker.columns.find((column) => column.kind !== "check" && column.kind !== "person");
  const personCols = tracker.columns.filter((column) => column.kind === "person");
  const others = tracker.columns.filter((column) => column !== title && column.kind !== "person" && column.kind !== "check");
  const ticks = tracker.columns.filter((column) => column.kind === "check");
  const cell = (column: TrackerDetail["columns"][number], row: TrackerDetail["rows"][number], number: number) => <TrackerCell column={column} row={row} people={people} canEdit={tracker.can_edit} canCheck={tracker.can_check} onSave={onSave}
    label={i18n._({ id: "{column}, row {number}", message: "{column}, row {number}", values: { column: column.name, number } })} />;
  return <ul className="m-0 flex list-none flex-col gap-3 p-4">
    {shown.map(({ row, number }) => <li key={row.id} className="flex min-w-0 flex-col gap-3 rounded-lg border p-3">
      {[...(title ? [title] : []), ...personCols, ...others].map((column) => <div key={column.id} className="flex min-w-0 flex-col gap-1"><span aria-hidden="true" className="text-supporting text-muted-foreground">{column.name}</span>{cell(column, row, number)}</div>)}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-4">
          {ticks.map((column) => <span key={column.id} className="flex min-h-12 items-center gap-2"><span className="flex flex-col gap-1">{cell(column, row, number)}</span><span aria-hidden="true" className="text-body">{column.name}</span></span>)}
        </div>
        {tracker.can_edit ? <Button variant="outline" disabled={busy} aria-label={i18n._({ id: "Delete row {number}", message: "Delete row {number}", values: { number } })} onClick={() => onDelete(row.id)}>{i18n._({ id: "Delete", message: "Delete" })}</Button> : null}
      </div>
    </li>)}
  </ul>;
}
