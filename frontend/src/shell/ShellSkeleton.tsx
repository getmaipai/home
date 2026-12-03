// UI-U6: what the screen shows while Home finds out who is signed in: the shape of the shell (a narrow rail and a content column)
// instead of a lone spinner. Kit Skeleton shapes only; widths sit on plain divs (rule 9).
import { i18n } from "@lingui/core";
import { Skeleton } from "@maipai/ui/src/ui/skeleton";

export function ShellSkeleton() {
  return <div role="status" aria-label={i18n._({ id: "Loading MaiPai Home", message: "Loading MaiPai Home" })} className="flex h-screen gap-6 p-4">
    <div data-testid="shell-skeleton-rail" className="hidden w-14 shrink-0 flex-col gap-3 sm:flex">
      {Array.from({ length: 6 }, (_, index) => <Skeleton key={index} shape="tile" />)}
    </div>
    <div data-testid="shell-skeleton-content" className="flex min-w-0 flex-1 flex-col gap-4">
      <div className="w-1/3"><Skeleton shape="line" /></div>
      {Array.from({ length: 4 }, (_, index) => <Skeleton key={index} shape="row" />)}
    </div>
  </div>;
}
