import { i18n } from "@lingui/core";
import { Button } from "@maipai/ui/src/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@maipai/ui/src/ui/table";
import type { PersonRosterEntry, TrackerDetail } from "@/lib/api";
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
  const personColumns = tracker.columns.filter((column) => column.kind === "person");
  const shown = tracker.rows.map((row, index) => ({ row, number: index + 1 })).filter(({ row }) => !who || personColumns.some((column) => row.cells[column.id] === who));
  if (tracker.rows.length === 0) return <p className="m-0 p-4 text-muted-foreground">{tracker.can_edit ? i18n._({ id: "No rows yet. Add the first one.", message: "No rows yet. Add the first one." }) : i18n._({ id: "No rows yet.", message: "No rows yet." })}</p>;
  if (shown.length === 0) return <p className="m-0 p-4 text-muted-foreground">{i18n._({ id: "Nothing here for that person.", message: "Nothing here for that person." })}</p>;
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
