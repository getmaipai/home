// CHAT-05: the one Suspense fallback for lazy routes and lazy page slots. A variant per layout class (list, detail, settings, chat, strip)
// so a chunk still downloading shows the shape of the page about to appear, never a blank panel. Kit Skeleton shapes only; widths sit on
// plain divs (rule 9). Same 200 ms hold as the kit RouteSkeleton, so a fast load never flashes boxes.
import { i18n } from "@lingui/core";
import { Skeleton } from "@maipai/ui/src/ui/skeleton";
import { ROUTE_SKELETON_DELAY_MS } from "@maipai/ui/src/primitives/RouteSkeleton";

export type RouteFallbackVariant = "list" | "detail" | "settings" | "chat" | "strip";

const hold = { opacity: 0, animation: `route-skeleton-in 0s linear ${ROUTE_SKELETON_DELAY_MS}ms forwards` } as const;
const many = (count: number, render: (index: number) => React.ReactNode) => Array.from({ length: count }, (_, index) => render(index));

function Body({ variant }: { variant: RouteFallbackVariant }) {
  switch (variant) {
    case "detail":
      return <>
        <div className="w-1/2"><Skeleton shape="line" /></div>
        <div className="w-full max-w-md"><Skeleton shape="tile" /></div>
        {many(3, (i) => <div key={i} className="w-3/4"><Skeleton shape="line" /></div>)}
      </>;
    case "settings":
      return <>
        <div className="w-1/4"><Skeleton shape="line" /></div>
        {many(2, (group) => <div key={group} className="flex flex-col gap-2">
          <div className="w-1/5"><Skeleton shape="line" /></div>
          {many(3, (i) => <Skeleton key={i} shape="row" />)}
        </div>)}
      </>;
    case "chat":
      return <>
        <div className="flex flex-1 flex-col gap-4">
          <div className="w-2/3 self-end"><Skeleton shape="row" /></div>
          <div className="w-3/4"><Skeleton shape="row" /></div>
        </div>
        <Skeleton shape="row" />
      </>;
    case "strip":
      return <><Skeleton shape="row" /></>;
    default:
      return <>
        <div className="w-1/3"><Skeleton shape="line" /></div>
        {many(5, (i) => <Skeleton key={i} shape="row" />)}
      </>;
  }
}

export function RouteFallback({ variant = "list", label }: { variant?: RouteFallbackVariant; label?: string }) {
  return <div
    role="status"
    aria-busy="true"
    data-testid="route-fallback"
    data-variant={variant}
    aria-label={label ?? i18n._({ id: "Loading page", message: "Loading page" })}
    className={variant === "chat" ? "flex h-full min-h-64 flex-col gap-4 p-4" : "flex flex-col gap-4 p-4"}
    style={hold}
  ><Body variant={variant} /></div>;
}
