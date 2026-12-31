// The foot of the sidebar for people with coding on: one line, the subscription closest to a limit. It opens a card with one compact row per
// set-up subscription (5 hour and weekly side by side), and a row opens a panel with each limit's reset time. The figures come from workerUsage(),
// the same definition the worker picker uses. Nothing reported: nothing drawn.
import { i18n } from "@lingui/core";
import { Link } from "react-router-dom";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from "@maipai/ui/src/dashboard/components/ui/dropdown-menu";
import { Progress, ProgressLabel, ProgressValue } from "@maipai/ui/src/dashboard/components/ui/progress";
import { windowMeters, type UsageWindow, type WorkerUsage } from "@/shell/composer/workerUsage";
import { useWorkerUsage } from "@/shell/composer/useWorkerOptions";

const t = (message: string) => i18n._({ id: message, message });
const used = (percent: number) => i18n._({ id: "{percent}% used", message: "{percent}% used", values: { percent } });

/** Warning near a limit, destructive at it; `calm` is the bar below that (neutral in the sidebar, the accent in the card). */
const tone = (state: UsageWindow["state"], calm: "neutral" | "default") => (state === "capped" ? "destructive" : state === "near" ? "warning" : calm);

/** The figure beside the sidebar bar: "41% weekly" or "41% 5 hour". */
const figure = (w: UsageWindow) => (w.window === "weekly" ? i18n._({ id: "{percent}% weekly", message: "{percent}% weekly", values: { percent: w.usedPct } }) : i18n._({ id: "{percent}% 5 hour", message: "{percent}% 5 hour", values: { percent: w.usedPct } }));

const tightest = (windows: readonly UsageWindow[]) => windows.reduce<UsageWindow | null>((best, w) => (!best || w.usedPct > best.usedPct ? w : best), null);

const COLUMNS = "grid flex-1 grid-cols-[minmax(0,1fr)_5rem_5rem] items-center gap-3";

function Cell({ worker, window }: { worker: WorkerUsage; window: UsageWindow["window"] }) {
  const w = tightest((worker.windows ?? []).filter((x) => x.window === window));
  if (!w) return <span data-slot="usage-cell" className="text-muted-foreground">–</span>;
  return (
    <span data-slot="usage-cell" className="flex items-center gap-1.5">
      <span className="w-10"><Progress value={w.usedPct} tone={tone(w.state, "default")} aria-label={`${worker.label}: ${w.words}`} /></span>
      <span className="text-supporting tabular-nums text-muted-foreground">{w.usedPct}%</span>
    </span>
  );
}

function Details({ worker }: { worker: WorkerUsage }) {
  return (
    <div data-slot="usage-details" className="flex w-80 max-w-[calc(100vw-3rem)] flex-col gap-3 p-2">
      <p className="font-medium">{worker.label}</p>
      <div className="flex items-center justify-between gap-3 text-supporting text-muted-foreground">
        <span>{t("Usage limits")}</span>
        <DropdownMenuItem render={<Link to="/settings/agent-accounts" />}>{t("Manage usage")} →</DropdownMenuItem>
      </div>
      {windowMeters(worker).map((meter) => meter.used === null ? (
        <p key={meter.id} className="flex justify-between gap-3">
          <span>{meter.label}</span>
          <span className="text-muted-foreground">{t("Not reported")}</span>
        </p>
      ) : (
        <Progress key={meter.id} value={meter.used} tone={tone(meter.state, "default")} aria-label={`${worker.label} ${meter.label}`}>
          <ProgressLabel>{meter.label}</ProgressLabel>
          <ProgressValue>{() => (
            <>
              {meter.resets ? <span data-slot="usage-reset" className="text-supporting">{meter.resets} · </span> : null}
              {used(meter.used!)}
            </>
          )}</ProgressValue>
        </Progress>
      ))}
    </div>
  );
}

export function SidebarUsage({ codingOn = true }: { codingOn?: boolean }) {
  const workers = useWorkerUsage(codingOn).filter((w) => w.ready);
  const closest = workers
    .flatMap((worker) => { const w = tightest(worker.windows ?? []); return w ? [{ worker, w }] : []; })
    .sort((a, b) => b.w.usedPct - a.w.usedPct)[0];
  if (!closest) return null;
  const { worker, w } = closest;
  return (
    <div data-slot="sidebar-usage" role="group" aria-label={t("Usage")} className="border-t px-3 py-2 text-supporting">
      <DropdownMenu>
        <DropdownMenuTrigger openOnHover delay={0} nativeButton={false} render={<div data-slot="sidebar-usage-row" className="grid cursor-default grid-cols-[max-content_minmax(1.5rem,1fr)_max-content] items-center gap-x-2" />}>
          <span className="whitespace-nowrap text-foreground">{worker.label}</span>
          <div className="min-w-0"><Progress value={w.usedPct} tone={tone(w.state, "neutral")} aria-label={`${worker.label}: ${[w.words, w.resets].filter(Boolean).join(". ")}`} /></div>
          <span className="whitespace-nowrap tabular-nums text-muted-foreground">{figure(w)}</span>
        </DropdownMenuTrigger>
        <DropdownMenuContent side="top" align="start" width="auto" data-slot="sidebar-usage-card">
          <div className="flex w-80 max-w-[calc(100vw-2rem)] flex-col">
            <div className="flex items-center gap-1.5 px-1.5 py-1 text-supporting text-muted-foreground">
              <span className={COLUMNS}>
                <span className="font-medium text-foreground">{t("Usage")}</span>
                <span>{t("5 hour")}</span>
                <span>{t("Weekly")}</span>
              </span>
              <span className="size-4" />
            </div>
            {workers.map((each) => (
              <DropdownMenuSub key={each.id}>
                <DropdownMenuSubTrigger data-worker={each.id}>
                  <span className={COLUMNS}>
                    <span className="truncate">{each.label}</span>
                    <Cell worker={each} window="5 hour" />
                    <Cell worker={each} window="weekly" />
                  </span>
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent><Details worker={each} /></DropdownMenuSubContent>
              </DropdownMenuSub>
            ))}
          </div>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
