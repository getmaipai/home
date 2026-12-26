// The foot of the sidebar for people with coding on: one slim meter per worker limit. The figures come from workerUsage(), the same
// definition the worker picker uses. A worker with no limit to report draws nothing.
import { i18n } from "@lingui/core";
import { Progress, ProgressLabel, ProgressValue } from "@maipai/ui/src/dashboard/components/ui/progress";
import { workerUsage, type UsageWindow } from "@/shell/composer/workerUsage";

const t = (message: string) => i18n._({ id: message, message });

/** Neutral until a limit is near, then amber, then red: status tokens only, never the accent. */
const STATE_CLASS: Record<UsageWindow["state"], string> = { ok: "[&_[data-slot=progress-indicator]]:bg-muted-foreground", near: "[&_[data-slot=progress-indicator]]:bg-warning", capped: "[&_[data-slot=progress-indicator]]:bg-destructive" };

export function SidebarUsage({ codingOn = true }: { codingOn?: boolean }) {
  const meters = workerUsage(codingOn).flatMap((worker) => (worker.windows ?? []).slice(0, 1).map((w) => ({ key: `${worker.id}-${w.window}`, name: worker.label, w })));
  if (meters.length === 0) return null;
  return (
    <div data-slot="sidebar-usage" role="group" aria-label={t("Usage")} className="flex flex-col gap-2 border-t px-3 py-2">
      {meters.map(({ key, name, w }) => (
        <div key={key} title={`${w.words}. ${w.resets}`} className="flex flex-col gap-0.5">
          <Progress value={w.usedPct} aria-label={`${name}: ${w.words}`} className={STATE_CLASS[w.state]}>
            <ProgressLabel>{name}</ProgressLabel>
            <ProgressValue>{() => `${w.usedPct}%`}</ProgressValue>
          </Progress>
          <span className="text-caption text-muted-foreground">{w.words}. {w.resets}</span>
        </div>
      ))}
    </div>
  );
}
