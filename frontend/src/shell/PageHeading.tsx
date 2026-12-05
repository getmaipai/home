import type { ReactNode } from "react";

/** Shared visual hierarchy for headings inside top-level Home pages. */
export function PageHeading({ eyebrow, children, level = 1 }: { eyebrow?: ReactNode; children: ReactNode; level?: 1 | 2 | 3 }) {
  const Heading = `h${level}` as const;
  return <div className="flex flex-col gap-1">
    {eyebrow ? <p className="text-supporting font-medium uppercase tracking-wide text-muted-foreground">{eyebrow}</p> : null}
    <Heading className="text-section font-semibold">{children}</Heading>
  </div>;
}
