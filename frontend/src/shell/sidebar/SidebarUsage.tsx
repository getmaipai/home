// The foot of the sidebar for people with coding on: one compact line per worker (name, thin bar, "41% weekly"). The figures come from
// workerUsage(), the same definition the worker picker uses. Every window and its reset is in the panel a row opens. A worker with no limit draws nothing.
import { i18n } from "@lingui/core";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@maipai/ui/src/dashboard/components/ui/popover";
import { Progress, ProgressLabel, ProgressValue } from "@maipai/ui/src/dashboard/components/ui/progress";
import { windowMeters, type UsageWindow } from "@/shell/composer/workerUsage";
import { useWorkerUsage } from "@/shell/composer/useWorkerOptions";

const t = (message: string) => i18n._({ id: message, message });

/** Neutral until a limit is near, then warning, then destructive: status tokens only, never the accent. */
const TONE = { ok: "neutral", near: "warning", capped: "destructive" } as const;

/** The figure beside the bar: "41% weekly" or "41% 5 hour". */
const figure = (w: UsageWindow) => (w.window === "weekly" ? i18n._({ id: "{percent}% weekly", message: "{percent}% weekly", values: { percent: w.usedPct } }) : i18n._({ id: "{percent}% 5 hour", message: "{percent}% 5 hour", values: { percent: w.usedPct } }));

export function SidebarUsage({ codingOn = true }: { codingOn?: boolean }) {
  // One line per worker: the window closest to its limit is the one that matters.
  const meters = useWorkerUsage(codingOn).flatMap((worker) => {
    const tightest = (worker.windows ?? []).reduce<UsageWindow | null>((best, w) => (!best || w.usedPct > best.usedPct ? w : best), null);
    return tightest ? [{ key: `${worker.id}-${tightest.window}`, name: worker.label, w: tightest, worker }] : [];
  });
  if (meters.length === 0) return null;
  return (
    <div data-slot="sidebar-usage" role="group" aria-label={t("Usage")} className="grid grid-cols-[max-content_minmax(1.5rem,1fr)_max-content] items-center gap-x-2 gap-y-1 border-t px-3 py-2 text-supporting">
      {/* Hovering a line (a tap on a phone) lists every window the program reported, and says which it did not. */}
      {meters.map(({ key, name, w, worker }) => (
        <Popover key={key}>
          <PopoverTrigger openOnHover delay={0} nativeButton={false} render={<div data-slot="sidebar-usage-row" className="col-span-3 grid cursor-default grid-cols-subgrid items-center" />}>
            <span className="whitespace-nowrap text-foreground">{name}</span>
            <div className="min-w-0"><Progress value={w.usedPct} aria-label={`${name}: ${[w.words, w.resets].filter(Boolean).join(". ")}`} tone={TONE[w.state]} /></div>
            <span className="whitespace-nowrap tabular-nums text-muted-foreground">{figure(w)}</span>
          </PopoverTrigger>
          <PopoverContent side="top" align="start" data-slot="sidebar-usage-windows" initialFocus={false}>
            <PopoverTitle>{name}</PopoverTitle>
            {windowMeters(worker).map((meter) => meter.used === null ? (
              <p key={meter.id} className="flex justify-between gap-3">
                <span>{meter.label}</span>
                <span className="text-muted-foreground">{t("Not reported")}</span>
              </p>
            ) : (
              <div key={meter.id} className="flex flex-col gap-1">
                <Progress value={meter.used} tone={TONE[meter.state]} aria-label={`${name} ${meter.label}`}>
                  <ProgressLabel>{meter.label}</ProgressLabel>
                  <ProgressValue>{() => i18n._({ id: "{percent}% used", message: "{percent}% used", values: { percent: meter.used! } })}</ProgressValue>
                </Progress>
                <p data-slot="usage-reset" className="text-supporting text-muted-foreground">{meter.resets || t("Reset time not reported")}</p>
              </div>
            ))}
          </PopoverContent>
        </Popover>
      ))}
    </div>
  );
}
