import { i18n } from "@lingui/core";
import { useState, type ReactNode } from "react";
import { Button } from "@maipai/ui/src/ui/button";

// STEER-05: one of the three Activity lists. Shows the first rows and a "Show more" button for the rest, so a long list stays usable.

/** How many rows a list shows before "Show more". */
export const ACTIVITY_LIST_CAP = 5;

export type ActivityListRow = { key: string; node: ReactNode };

export function ActivityListSection({ heading, empty, rows, lead }: { heading: string; empty: string | null; rows: readonly ActivityListRow[]; lead?: ReactNode }) {
  const [all, setAll] = useState(false);
  const shown = all ? rows : rows.slice(0, ACTIVITY_LIST_CAP);
  const hidden = rows.length - shown.length;
  return (
    <section aria-label={heading} className="flex flex-col gap-2">
      <h3 className="text-supporting font-semibold text-muted-foreground">{heading}</h3>
      {lead}
      {rows.length === 0 && empty ? <p className="text-muted-foreground">{empty}</p> : null}
      {shown.map((row) => <div key={row.key}>{row.node}</div>)}
      {hidden > 0 ? <div><Button type="button" size="sm" shape="pill" variant="outline" onClick={() => setAll(true)}>{i18n._({ id: "Show more ({count})", message: "Show more ({count})", values: { count: hidden } })}</Button></div> : null}
    </section>
  );
}
