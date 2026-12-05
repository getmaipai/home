import type { ReactNode } from "react";

/** Shared visual hierarchy for headings inside top-level Home pages. */
export function PageHeading({ eyebrow, children }: { eyebrow: ReactNode; children: ReactNode }) {
  return <div className="flex flex-col gap-1">
    <p className="text-supporting font-medium uppercase tracking-wide text-muted-foreground">{eyebrow}</p>
    <h1 className="text-section font-semibold">{children}</h1>
  </div>;
}
