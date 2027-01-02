import { useNavigate } from "react-router-dom";
import { isChildBand } from "@/lib/audience";
import { useQueryClient } from "@tanstack/react-query";
import { i18n } from "@lingui/core";
import type { ActivityPopoverItem, ActivityNotice, ActivityPopoverProps } from "@maipai/ui/src/elements/activity-popover";
import { ACTIVITY_KEY, ACTIVITY_PATH } from "@/shell/activity";
import { useActivityFeed, withSenderStills, type FeedItem } from "@/shell/activityFeed";
import { ACTIVITY_CARD_KIND, actionLabel, feedIcon, isFinished, lineOf, stateWord } from "@/shell/activityRows";
import { NOTIFICATIONS_HISTORY_QUERY_KEY, NOTIFICATIONS_QUERY_KEY } from "@/shell/NotificationBell";
import { api } from "@/lib/api";
import { requestJson } from "@/lib/api";
import { useQuery } from "@tanstack/react-query";
import type { ActivityMeters } from "@maipai/ui/src/elements/activity-popover";
import { useStatusSummary } from "@/shell/StatusIndicator";
import { useCompanionStills } from "@/apps/chat/useCompanionAvatar";

// The Activity bell in the header (STUDIO-LOOK-01, Artlist-style): the viewer's own making jobs with a thumbnail and live progress.
// The rows come from the same helpers as the Activity page (state word, line, icon and card kind are shared there). The rail's Activity entry stays.

const KIND = { picture: "picture", video: "video", song: "music", job: undefined } as const;

export function activityPopoverItems(rows: readonly FeedItem[], clear?: (row: FeedItem) => void): ActivityPopoverItem[] {
  return rows.map((row): ActivityPopoverItem => ({
    id: row.id,
    state: row.state === "waiting" || row.state === "making" ? "running" : row.state === "failed" ? "failed" : "done",
    title: row.title,
    // A notice row has no making kind (source "notice" is not in KIND): undefined renders the plain done row.
    kind: KIND[row.source as keyof typeof KIND],
    progress: row.percent ?? undefined,
    thumbnailUrl: row.thumbnailUrl ?? undefined,
    at: row.at,
    href: row.href ?? undefined,
    line: lineOf(row),
    cardKind: ACTIVITY_CARD_KIND[row.state],
    stateWord: stateWord(row.state),
    icon: feedIcon(row),
    actionLabel: actionLabel(row),
    onClear: clear && isFinished(row) ? () => clear(row) : undefined,
  }));
}

export function activityRunningLabel(progress: number | null | undefined): string {
  const percent = progress == null || !Number.isFinite(progress) ? null : Math.round(Math.max(0, Math.min(100, progress <= 1 ? progress * 100 : progress)));
  return percent === null ? "Making" : `Making ${percent}%`;
}

type ComputerSummary = { current: ({ total?: number; used?: number; pressure?: number; temperature?: number; load?: number; disk?: number } & Record<string, unknown>) | null };

export function activityMetersFromSummary(summary: ComputerSummary | undefined): ActivityMeters | undefined {
  const current = summary?.current;
  if (!current) return undefined;
  const numeric = (key: string) => typeof current[key] === "number" && Number.isFinite(current[key]) ? current[key] as number : undefined;
  const total = numeric("total");
  const used = numeric("used");
  const pressure = numeric("pressure");
  const temperature = numeric("temperature");
  const load = numeric("load");
  const disk = numeric("disk");
  return {
    ...(total !== undefined && used !== undefined ? { memory: { used, total } } : {}),
    ...(temperature !== undefined ? { temperature } : {}),
    ...(load !== undefined ? { load } : pressure !== undefined ? { load: pressure * 100 } : {}),
    ...(disk !== undefined ? { disk } : {}),
  };
}

export function activityBlocked(enabled: boolean, ageBand: string | undefined, level: string): boolean {
  return enabled && !isChildBand(ageBand) && (level === "degraded" || level === "offline");
}

/** UI-SPEED-04: the computer's load was read every 5 s in every open tab. It now keeps that pace only while something is running;
 * otherwise the bell shows a reading at most 30 s old. */
export function computerSummaryPollMs(running: boolean): number { return running ? 5_000 : 30_000; }

export function useRunStatus(enabled: boolean, ageBand?: string, canReadComputer = false) {
  const feed = useActivityFeed(enabled);
  const { summary } = useStatusSummary();
  const computer = useQuery({ queryKey: ["ai-stack-resources-summary"], queryFn: () => requestJson<ComputerSummary>("/api/ai/stack/resources/summary"), enabled: enabled && canReadComputer, refetchInterval: computerSummaryPollMs(feed.items.some((row) => row.state === "making")), retry: false });
  const tasks = activityPopoverItems(feed.items);
  const running = tasks.find((item) => item.state === "running");
  const noticeRows = feed.items.filter((row) => row.source === "notice");
  const notices: ActivityNotice[] = noticeRows.map((row) => ({ id: row.id, title: row.title, ...(row.line ? { line: row.line } : {}), tone: row.state === "attention" ? "attention" : "info" }));
  return {
    idle: { level: summary.level, text: summary.text },
    ...(running ? { running: { ...(running.progress === undefined ? {} : { percent: running.progress }), title: running.title } } : {}),
    tasks,
    notices,
    meters: activityMetersFromSummary(computer.data),
    blocked: activityBlocked(enabled, ageBand, summary.level),
  };
}

/** The props for the kit ActivityPopover, rendered directly by the shell header (RULES.md rule 9: no wrapper component around a kit Element). */
export function useActivityPopoverProps(enabled: boolean, ageBand?: string, canReadComputer = false) {
  const navigate = useNavigate();
  const client = useQueryClient();
  const feed = useActivityFeed(enabled);
  const runStatus = useRunStatus(enabled, ageBand, canReadComputer);
  const noticeRows = feed.items.filter((row) => row.source === "notice");
  const senderIds = [...new Set(noticeRows.flatMap((row) => row.sender ? [row.sender.companion_id] : []))];
  const stills = useCompanionStills(senderIds);
  const clear = (row: FeedItem) => {
    void (async () => {
      try {
        if (row.source === "notice" && row.notificationId) {
          await api.dismissNotifications({ ids: [row.notificationId] });
          await client.invalidateQueries({ queryKey: NOTIFICATIONS_HISTORY_QUERY_KEY });
          await client.invalidateQueries({ queryKey: NOTIFICATIONS_QUERY_KEY });
        } else {
          client.setQueryData(ACTIVITY_KEY, await api.clearActivity({ keys: [row.id] }));
        }
        await client.invalidateQueries({ queryKey: ACTIVITY_KEY });
      } catch {
        // A failed clear keeps the row; the next open or refresh reconciles it.
      }
    })();
  };
  const rowsWithStills = withSenderStills(feed.items, stills);
  const items = activityPopoverItems(rowsWithStills, clear).map((item) => {
    const row = rowsWithStills.find((candidate) => candidate.id === item.id);
    return row?.sender ? { ...item, subtitle: `${row.sender.name}:` } : item;
  });
  return {
    items,
    trigger: "capsule" as const,
    runningLabel: (percent: number | null) => activityRunningLabel(runStatus.running?.percent ?? percent),
    blockedLabel: "Paused",
    blocked: runStatus.blocked,
    // STATUS-CARD-ONE-01: Stop on a clip, picture or song being made, the same call the toast uses (a row the hub cannot stop is refused with its own plain line).
    onStop: (id: string) => { void api.stopJob(id).then(() => client.invalidateQueries({ queryKey: ACTIVITY_KEY })).catch(() => undefined); },
    onOpen: (id: string) => navigate(items.find((item) => item.id === id)?.href ?? ACTIVITY_PATH),
    emptyLabel: i18n._({ id: "Nothing is running.", message: "Nothing is running." }),
    limit: 5,
    seeAllLabel: i18n._({ id: "See all", message: "See all" }),
    onSeeAll: () => navigate(ACTIVITY_PATH),
    meters: runStatus.meters,
    notices: runStatus.notices,
    summary: `${runStatus.idle.text} · System health`,
    summaryHref: "/status",
    footerHref: "/status",
    footerLabel: "System health",
  };
}

/** The kit capsule (Paused, Making) replaces the bell while it shows. The bell stays on every chat page, so a capsule is followed by a plain bell on the same feed. */
export function activityTriggers<P extends Pick<ActivityPopoverProps, "items" | "trigger" | "blocked">>(props: P): P[] {
  const capsule = props.trigger === "capsule" && (props.blocked === true || props.items.some((item) => item.state === "running"));
  return capsule ? [props, { ...props, trigger: "bell" }] : [props];
}

/** The floating end cluster sits over the header's end reserve (pe-28, 7rem, less the 0.75rem page gutter), so it may never be wider than that. Beside the bell the capsule has no room for its word, and a cut word ("Paus") is never shown: the slot shows the dot or the progress ring only, and the label and the +N count go screen-reader-only (the kit button's own aria-label still says "Activity, Paused"). Nothing is clipped; every slot keeps its size. */
export const ACTIVITY_CLUSTER_CLASS = "flex max-w-[6.25rem] min-w-0 items-center justify-end gap-1";
const CAPSULE_DOT_ONLY = "[&_[data-slot=activity-capsule]>span:not([data-slot=activity-blocked-dot])]:sr-only";
export function activitySlots<P extends Pick<ActivityPopoverProps, "items" | "trigger" | "blocked">>(props: P): { key: string; className: string; props: P }[] {
  return activityTriggers(props).map((item, _index, all) => ({
    key: item.trigger === "capsule" && all.length > 1 ? "capsule" : "bell",
    className: item.trigger === "capsule" && all.length > 1 ? `shrink-0 ${CAPSULE_DOT_ONLY}` : "shrink-0",
    props: item,
  }));
}
