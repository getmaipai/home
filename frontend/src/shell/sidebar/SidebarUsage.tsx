// The foot of the sidebar for people with coding on: one bar per connected subscription (its 5 hour limit), stacked. It opens a card with one compact row per
// set-up subscription (5 hour and weekly in one split bar), and a row opens a panel with each limit's reset time. The figures come from workerUsage(),
// the same definition the worker picker uses. Nothing reported: nothing drawn.
import { i18n } from "@lingui/core";
import { Link } from "react-router-dom";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from "@maipai/ui/src/dashboard/components/ui/dropdown-menu";
import { Progress, ProgressLabel, ProgressValue, SplitProgress } from "@maipai/ui/src/dashboard/components/ui/progress";
import { windowMeters, type UsageWindow, type WorkerUsage } from "@/shell/composer/workerUsage";
import { useApiUsage, useWorkerUsage, type ApiUsage } from "@/shell/composer/useWorkerOptions";
import { formatNumber } from "@/lib/format";

const t = (message: string) => i18n._({ id: message, message });
const used = (percent: number) => i18n._({ id: "{percent}% used", message: "{percent}% used", values: { percent } });

/** Warning near a limit, destructive at it; `calm` is the bar below that (neutral in the sidebar, the accent in the card). */
const tone = (state: UsageWindow["state"], calm: "neutral" | "default") => (state === "capped" ? "destructive" : state === "near" ? "warning" : calm);

/** The figure beside the sidebar bar: "41% weekly" or "41% 5 hour". */
const figure = (w: UsageWindow) => (w.window === "weekly" ? i18n._({ id: "{percent}% weekly", message: "{percent}% weekly", values: { percent: w.usedPct } }) : i18n._({ id: "{percent}% 5 hour", message: "{percent}% 5 hour", values: { percent: w.usedPct } }));

const tightest = (windows: readonly UsageWindow[]) => windows.reduce<UsageWindow | null>((best, w) => (!best || w.usedPct > best.usedPct ? w : best), null);

/** One bar per subscription: the upper half is the 5 hour limit, the lower half the weekly one; a limit not reported shows a dash. */
function Row({ worker }: { worker: WorkerUsage }) {
  const [short, week] = (["5 hour", "weekly"] as const).map((window) => tightest((worker.windows ?? []).filter((x) => x.window === window)));
  const half = (w: UsageWindow | null | undefined, name: string) => ({ value: w?.usedPct ?? null, tone: w ? tone(w.state, "default") : "default", label: `${worker.label}: ${w ? w.words : `${name}, ${t("Not reported")}`}` }) as const;
  return (
    <span className="flex min-w-0 flex-1 items-center gap-2">
      <span data-slot="usage-name" className="w-24 flex-none whitespace-nowrap">{worker.label}</span>
      <span className="w-12 flex-none"><SplitProgress upper={half(short, t("5 hour"))} lower={half(week, t("Weekly"))} /></span>
      <span data-slot="usage-figure" className="flex-1 whitespace-nowrap text-right text-supporting tabular-nums text-muted-foreground">{week ? `${short ? short.usedPct : "–"} · ${week.usedPct}%` : short ? `${short.usedPct}% · –` : "–"}</span>
    </span>
  );
}

function Details({ worker }: { worker: WorkerUsage }) {
  return (
    <div data-slot="usage-details" className="flex w-96 max-w-[calc(100vw-3rem)] flex-col gap-3 p-2">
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

/** One stacked line in the sidebar: the 5 hour limit, or the weekly one when that is all the program reports; a dash and no bar before it reports any. */
function Bar({ worker }: { worker: WorkerUsage }) {
  const windows = worker.windows ?? [];
  const w = tightest(windows.filter((x) => x.window === "5 hour")) ?? tightest(windows);
  return (
    <span data-slot="sidebar-usage-row" className="grid grid-cols-[6rem_minmax(1.5rem,1fr)_5rem] items-center gap-x-2">
      <span className="whitespace-nowrap text-foreground">{worker.label}</span>
      <div className="min-w-0">{w ? <Progress value={w.usedPct} tone={tone(w.state, "neutral")} aria-label={`${worker.label}: ${[w.words, w.resets].filter(Boolean).join(". ")}`} /> : null}</div>
      <span className="whitespace-nowrap text-right tabular-nums text-muted-foreground">{w ? figure(w) : "–"}</span>
    </span>
  );
}

const compact = (tokens: number) => formatNumber(tokens, { notation: "compact", maximumFractionDigits: 0 });

/** An API key's line in the sidebar: paid per use, so no bar, only the tokens Home recorded. */
function ApiBar({ api }: { api: ApiUsage }) {
  return (
    <span data-slot="sidebar-usage-row" className="grid grid-cols-[6rem_minmax(1.5rem,1fr)_5rem] items-center gap-x-2">
      <span className="whitespace-nowrap text-foreground">{api.label}</span>
      <span className="min-w-0 truncate text-muted-foreground">{t("Pay per use")}</span>
      <span className="whitespace-nowrap text-right tabular-nums text-muted-foreground">{api.tokens === null ? "–" : i18n._({ id: "{tokens} · 7 days", message: "{tokens} · 7 days", values: { tokens: compact(api.tokens) } })}</span>
    </span>
  );
}

function ApiRow({ api }: { api: ApiUsage }) {
  return (
    <span className="flex min-w-0 flex-1 flex-col">
      <span className="flex items-center justify-between gap-2"><span data-slot="usage-name" className="whitespace-nowrap">{api.label}</span><span className="text-supporting text-muted-foreground">{t("Pay per use")}</span></span>
      <span data-slot="usage-figure" className="text-supporting tabular-nums text-muted-foreground">{api.tokens === null ? i18n._({ id: "Nothing recorded in the last 7 days", message: "Nothing recorded in the last 7 days" }) : i18n._({ id: "{tokens} tokens, last 7 days", message: "{tokens} tokens, last 7 days", values: { tokens: compact(api.tokens) } })}</span>
    </span>
  );
}

export function SidebarUsage({ codingOn = true, personId }: { codingOn?: boolean; personId?: string | undefined }) {
  const workers = useWorkerUsage(codingOn).filter((w) => w.ready);
  const apis = useApiUsage(codingOn, personId);
  if (!workers.some((w) => w.windows) && apis.length === 0) return null;
  return (
    <div data-slot="sidebar-usage" role="group" aria-label={t("Usage")} className="px-2 py-1 text-supporting">
      <DropdownMenu>
        <DropdownMenuTrigger openOnHover delay={0} nativeButton={false} render={<div data-slot="sidebar-usage-trigger" className="flex cursor-default flex-col gap-1.5" />}>
          {workers.map((each) => <Bar key={each.id} worker={each} />)}
          {apis.map((each) => <ApiBar key={each.id} api={each} />)}
        </DropdownMenuTrigger>
        <DropdownMenuContent side="top" align="start" width="auto" data-slot="sidebar-usage-card">
          <div className="flex w-64 flex-col">
            <div className="flex items-center justify-between gap-2 px-1.5 py-1 text-supporting">
              <span className="font-medium">{t("Usage")}</span>
              <span className="text-muted-foreground">{t("5h · week")}</span>
            </div>
            {workers.map((each) => (
              <DropdownMenuSub key={each.id}>
                <DropdownMenuSubTrigger data-worker={each.id}>
                  <Row worker={each} />
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent><Details worker={each} /></DropdownMenuSubContent>
              </DropdownMenuSub>
            ))}
            {apis.map((each) => (
              <DropdownMenuItem key={each.id} data-worker={each.id} render={<Link to="/settings/agent-accounts" />}>
                <ApiRow api={each} />
              </DropdownMenuItem>
            ))}
          </div>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
