import { i18n } from "@lingui/core";
import type { HealthChecks, HealthStatus } from "@/lib/api";
import { formatList } from "@/lib/format";
import { chatAvailability } from "@/apps/chat/chatAvailability";
import { engineRows } from "@/shell/pages/status/StatusComponents";

export interface StatusSummary {
  level: "online" | "degraded" | "offline" | "maintenance";
  text: string;
  problems: string[];
  /** The health-check groups that failed, when a failed check is what lowered the level (UI-U6). */
  failedChecks?: string[];
}

const sidecarLabel = (id: string): string | undefined => ({
  "kiwix-serve": engineRows().find((row) => row.key === "library")!.label,
  searxng: i18n._({ id: "Search", message: "Search" }),
} as Record<string, string>)[id];

export function statusSummary(health: HealthStatus | undefined, underMaintenance: string[] = []): StatusSummary {
  if (!health) return underMaintenance.length ? { level: "maintenance", text: i18n._({ id: "Maintenance", message: "Maintenance" }), problems: [] } : { level: "online", text: i18n._({ id: "All good", message: "All good" }), problems: [] };

  let level: StatusSummary["level"] = "online";
  const problems: string[] = [];

  for (const row of engineRows()) {
    if (row.key === "library" || row.key === "hub") continue;
    if (underMaintenance.includes(row.key)) continue;
    const availability = chatAvailability(health.engines[row.key]);
    if (availability === "unavailable") {
      level = "offline";
      problems.push(row.label);
    } else if (availability === "starting") {
      if (level === "online") level = "degraded";
      problems.push(row.label);
    }
  }

  for (const sidecar of health.sidecars) {
    if (sidecar.id === "kiwix-serve" && underMaintenance.includes("library")) continue;
    if (sidecar.status === "unhealthy" || sidecar.status === "crashed") {
      if (level === "online") level = "degraded";
      problems.push(sidecarLabel(sidecar.id) ?? sidecar.id);
    }
  }

  if (level === "online" && underMaintenance.length > 0) level = "maintenance";
  const text = level === "online" ? i18n._({ id: "All good", message: "All good" }) : level === "degraded" ? i18n._({ id: "Degraded", message: "Degraded" }) : level === "maintenance" ? i18n._({ id: "Maintenance", message: "Maintenance" }) : i18n._({ id: "Something is down", message: "Something is down" });
  return { level, text, problems };
}

type AppsSummary = { level: "online" | "degraded" | "offline"; text: string; problems: string[]; message: string; failedChecks?: string[] };
type ShownSummary = Omit<AppsSummary, "level"> & { level: AppsSummary["level"] | "maintenance" };
const capitalFirst = (words: string): string => words.charAt(0).toLocaleUpperCase() + words.slice(1);

/** The status the pill, the rail and the banner share: the apps level, never better than a failed health check says (UI-U6).
 * A failed check group lowers "online" to "degraded"; a worse apps level stays as it is. `checks` is absent for a member (the read is owner and admin only). */
export function worstSummary(appsSummary: AppsSummary, checks: HealthChecks | undefined): AppsSummary {
  const failed = Array.isArray(checks?.groups) ? checks.groups.filter((group) => group.state === "fail").map((group) => group.label) : [];
  if (!failed.length || appsSummary.level !== "online") return appsSummary;
  return {
    level: "degraded", text: i18n._({ id: "Degraded", message: "Degraded" }), problems: failed, failedChecks: failed,
    message: i18n._({ id: "{names} failed a check. Open Health checks below.", message: "{names} failed a check. Open Health checks below.", values: { names: capitalFirst(formatList(failed)) } }),
  };
}

/** The summary with "Maintenance" shown when everything else is online and a part is under maintenance. */
export function withMaintenance(summary: AppsSummary, underMaintenance: readonly string[], message?: string): ShownSummary {
  return summary.level === "online" && underMaintenance.length > 0
    ? { ...summary, level: "maintenance", text: i18n._({ id: "Maintenance", message: "Maintenance" }), ...(message ? { message } : {}) }
    : summary;
}
