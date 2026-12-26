// The foot of the sidebar for people with coding on: one slim meter per agent limit (Phase 1 reads the same fixture the Usage page draws).
import { i18n } from "@lingui/core";
import { Progress, ProgressLabel, ProgressValue } from "@maipai/ui/src/dashboard/components/ui/progress";
import { agentName } from "@/apps/settings/AgentAccounts";
import { AGENT_ACCOUNTS, AGENT_USAGE } from "@/apps/settings/agentAccountsFixture";

const t = (message: string) => i18n._({ id: message, message });

export function SidebarUsage() {
  const meters = AGENT_USAGE.flatMap((usage) => {
    const account = AGENT_ACCOUNTS.find((candidate) => candidate.id === usage.id);
    if (!account || account.status === "setup") return [];
    return usage.limits.slice(0, 1).map((limit) => ({ key: `${usage.id}-${limit.label}`, name: agentName(account), label: limit.label, percent: limit.percent }));
  });
  if (meters.length === 0) return null;
  return (
    <div data-slot="sidebar-usage" role="group" aria-label={t("Usage")} className="flex flex-col gap-2 border-t px-3 py-2">
      {meters.map((meter) => (
        <Progress key={meter.key} value={meter.percent} aria-label={`${meter.name} ${t(meter.label)}`}>
          <ProgressLabel>{meter.name}</ProgressLabel>
          <ProgressValue>{() => `${meter.percent}%`}</ProgressValue>
        </Progress>
      ))}
    </div>
  );
}
