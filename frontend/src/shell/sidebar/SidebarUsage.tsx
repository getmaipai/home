// The foot of the sidebar for people with coding on: one compact line per worker (name, thin bar, "41% weekly"). The figures come from
// workerUsage(), the same definition the worker picker uses. The reset time sits in the row's title. A worker with no limit draws nothing.
import { i18n } from "@lingui/core";
import { Progress } from "@maipai/ui/src/dashboard/components/ui/progress";
import type { UsageWindow } from "@/shell/composer/workerUsage";
import { useWorkerUsage } from "@/shell/composer/useWorkerOptions";

const t = (message: string) => i18n._({ id: message, message });

/** Neutral until a limit is near, then amber, then red: status tokens only, never the accent. */
const STATE_CLASS: Record<UsageWindow["state"], string> = { ok: "[&_[data-slot=progress-indicator]]:bg-muted-foreground", near: "[&_[data-slot=progress-indicator]]:bg-warning", capped: "[&_[data-slot=progress-indicator]]:bg-destructive" };

/** The figure beside the bar: "41% weekly" or "41% 5 hour". */
const figure = (w: UsageWindow) => (w.window === "weekly" ? i18n._({ id: "{percent}% weekly", message: "{percent}% weekly", values: { percent: w.usedPct } }) : i18n._({ id: "{percent}% 5 hour", message: "{percent}% 5 hour", values: { percent: w.usedPct } }));

export function SidebarUsage({ codingOn = true }: { codingOn?: boolean }) {
  // One line per worker: the window closest to its limit is the one that matters.
  const meters = useWorkerUsage(codingOn).flatMap((worker) => {
    const tightest = (worker.windows ?? []).reduce<UsageWindow | null>((best, w) => (!best || w.usedPct > best.usedPct ? w : best), null);
    return tightest ? [{ key: `${worker.id}-${tightest.window}`, name: worker.label, w: tightest }] : [];
  });
  if (meters.length === 0) return null;
  return (
    <div data-slot="sidebar-usage" role="group" aria-label={t("Usage")} className="grid grid-cols-[max-content_minmax(1.5rem,1fr)_max-content] items-center gap-x-2 gap-y-1 border-t px-3 py-2 text-supporting">
      {meters.map(({ key, name, w }) => (
        <div key={key} data-slot="sidebar-usage-row" title={[w.words, w.resets].filter(Boolean).join(". ")} className="col-span-3 grid grid-cols-subgrid items-center">
          <span className="whitespace-nowrap text-foreground">{name}</span>
          <div className="min-w-0"><Progress value={w.usedPct} aria-label={`${name}: ${[w.words, w.resets].filter(Boolean).join(". ")}`} className={STATE_CLASS[w.state]} /></div>
          <span className="whitespace-nowrap tabular-nums text-muted-foreground">{figure(w)}</span>
        </div>
      ))}
    </div>
  );
}
