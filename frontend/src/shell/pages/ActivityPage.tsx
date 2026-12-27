import { i18n } from "@lingui/core";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, type NavigateFunction } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { StatusCard } from "@maipai/ui/src/elements/status-card";
import { Button } from "@maipai/ui/src/ui/button";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@maipai/ui/src/dashboard/components/ui/alert-dialog";
import { AsyncState } from "@maipai/ui/src/primitives/AsyncState";
import { dayHeading, dayKey } from "@maipai/ui/src/relativeTime";
import { api, type JournalEntryInfo } from "@/lib/api";
import { notify } from "@/lib/notify";
import { ActivityListSection } from "@/shell/pages/ActivityListSection";
import { ACTIVITY_KEY } from "@/shell/activity";
import { draftAskText, reminderAskText, useActivityFeed, withSenderStills, type FeedItem } from "@/shell/activityFeed";
import { ACTIVITY_CARD_KIND, actionLabel, feedIcon, isFinished, leadIcon, lineOf, stateWord } from "@/shell/activityRows";
import { NOTIFICATIONS_HISTORY_QUERY_KEY, NOTIFICATIONS_QUERY_KEY } from "@/shell/NotificationBell";
import { useTabItem } from "@/shell/tabIdentity";
import { PageHeading } from "@/shell/PageHeading";
import { isOwnerOrAdminRole } from "@/lib/api";
import { useContext } from "react";
import { WakeWordPersonContext } from "@/apps/chat/chatThreadContexts";
import { useCompanionStills } from "@/apps/chat/useCompanionAvatar";
import { getIcon } from "@maipai/ui/src/icons";
import { Item, ItemActions, ItemContent, ItemGroup, ItemTitle } from "@maipai/ui/src/dashboard/components/ui/item";
import { HouseholdApprovals } from "@/shell/pages/HouseholdApprovals";
import { Badge } from "@maipai/ui/src/ui/badge";
import { approvalBadge } from "@/apps/chat/approvalBadge";

const ChevronRight = getIcon("chevron-right");

type FeedActions = { navigate: NavigateFunction; clear: (body: { keys?: string[]; all?: boolean } | null, ids?: string[]) => Promise<void>; setMuting: (item: FeedItem | null) => void; mute: (id: string) => Promise<void>; followThrough: (id: string, kind: "off" | "mute") => Promise<void>; muteThread: (id: string) => Promise<void>; setStopping: (item: FeedItem | null) => void };

function activityFeedCard({ item, navigate, clear, setMuting, mute, muteThread, followThrough, setStopping }: FeedActions & { item: FeedItem }) {
  return <div className="flex flex-col gap-2">{item.family || item.companion ? <div className="flex gap-2">{item.family ? <Badge variant="secondary">{item.startedBy ? i18n._({ id: "Family task from {name}", message: "Family task from {name}", values: { name: item.startedBy } }) : i18n._({ id: "Family", message: "Family" })}</Badge> : null}{item.companion ? <Badge variant="outline" data-testid="companion-chip">{item.companion.name}</Badge> : null}</div> : null}<StatusCard kind={ACTIVITY_CARD_KIND[item.state]} tone={item.state === "done" || item.state === "waiting" ? "neutral" : undefined} stateWord={stateWord(item.state)} title={item.sender ? `${item.sender.name}: ${item.title}` : item.title} line={lineOf(item)} thumb={item.thumbnailUrl ?? undefined} icon={feedIcon(item)} progress={item.state === "making" && item.percent !== null ? item.percent : undefined} secondary={(item.canMuteThread || item.canMuteSender) && item.notificationId ? { label: item.canMuteThread && item.canMuteSender ? i18n._({ id: "Mute", message: "Mute" }) : item.canMuteThread ? i18n._({ id: "Mute this conversation", message: "Mute this conversation" }) : i18n._({ id: "Mute this sender", message: "Mute this sender" }), onSelect: () => { if (item.canMuteThread && item.canMuteSender) setMuting(item); else if (item.canMuteThread) void muteThread(item.notificationId!); else void mute(item.notificationId!); } } : isFinished(item) ? { label: i18n._({ id: "Clear this", message: "Clear this" }), onSelect: () => { void (item.source === "notice" && item.notificationId ? clear(null, [item.notificationId]) : clear({ keys: [item.id] })); } } : item.state === "making" && item.id.startsWith("job:") ? { label: i18n._({ id: "Stop", message: "Stop" }), onSelect: () => setStopping(item) } : undefined} action={item.href ? { label: item.kind === "chat_ask" ? i18n._({ id: "Open conversation", message: "Open conversation" }) : actionLabel(item), onSelect: () => navigate(item.href!), tone: item.state === "waiting" || item.state === "making" ? "quiet" : "primary" } : undefined} />{item.reminderOffers?.length ? <ul className="m-0 flex list-none flex-col gap-2 p-0">{item.reminderOffers.map((offer) => <li key={offer} className="flex flex-col items-start gap-1"><span className="min-w-0 break-words text-supporting text-muted-foreground">{offer}</span><Button type="button" size="sm" shape="pill" variant="outline" aria-label={i18n._({ id: "Set a reminder: {item}", message: "Set a reminder: {item}", values: { item: offer } })} onClick={() => navigate(`/chat?ask=${encodeURIComponent(reminderAskText(offer))}`)}>{i18n._({ id: "Set a reminder", message: "Set a reminder" })}</Button></li>)}</ul> : null}{item.followThroughActions && item.notificationId ? <div className="flex flex-wrap gap-2"><Button type="button" size="sm" shape="pill" variant="outline" onClick={() => void followThrough(item.notificationId!, "off")}>{i18n._({ id: "Turn these off", message: "Turn these off" })}</Button><Button type="button" size="sm" shape="pill" variant="outline" onClick={() => void followThrough(item.notificationId!, "mute")}>{i18n._({ id: "Stop asking about this", message: "Stop asking about this" })}</Button></div> : null}{item.replyOffers?.length ? <ul className="m-0 flex list-none flex-col gap-2 p-0">{item.replyOffers.map((offer) => <li key={offer} className="flex flex-col items-start gap-1"><span className="min-w-0 break-words text-supporting text-muted-foreground">{offer}</span><Button type="button" size="sm" shape="pill" variant="outline" aria-label={i18n._({ id: "Draft a reply: {item}", message: "Draft a reply: {item}", values: { item: offer } })} onClick={() => navigate(`/chat?ask=${encodeURIComponent(draftAskText(offer))}`)}>{i18n._({ id: "Draft a reply", message: "Draft a reply" })}</Button></li>)}</ul> : null}</div>;
}

// ACTIVITY-PAGE-01 (PRO-LOOK-01 sections 20 to 25; RULES.md S6, the Activity row) plus ACTIVITY-MERGE-01: the viewer's own jobs and
// status messages in one list, newest first, grouped by day, each drawn as the kit StatusCard. The hub words every line
// (`GET /api/activity`), so this page writes no sentence of its own beyond the state words and the action labels. Opening the page
// marks what finished as seen.

/** Groups already sorted newest first by the local day each last changed. */
export function groupByDay(items: readonly FeedItem[], now: Date = new Date()): Array<{ key: string; heading: string; items: FeedItem[] }> {
  const groups: Array<{ key: string; heading: string; items: FeedItem[] }> = [];
  for (const item of items) {
    const key = dayKey(item.at) ?? "unknown";
    const last = groups.at(-1);
    if (last && last.key === key) last.items.push(item);
    else groups.push({ key, heading: key === "unknown" ? i18n._({ id: "Earlier", message: "Earlier" }) : dayHeading(key, now), items: [item] });
  }
  return groups;
}

export function ActivityPage() {
  const person = useContext(WakeWordPersonContext);
  useTabItem(i18n._({ id: "Activity", message: "Activity" }));
  const navigate = useNavigate();
  const client = useQueryClient();
  const feed = useActivityFeed();
  const household = useQuery({ queryKey: ["activity-household"], queryFn: api.householdActivity, retry: false, enabled: !!person && isOwnerOrAdminRole(person.role) });
  const approvals = useQuery({ queryKey: ["household-approvals"], queryFn: api.pendingApprovals, enabled: !!person && ["owner", "admin", "adult"].includes(person.role), retry: false });
  const decided = useQuery({ queryKey: ["household-decided-approvals"], queryFn: api.decidedApprovals, enabled: !!person && ["owner", "admin", "adult"].includes(person.role), retry: false });
  const errands = useQuery({ queryKey: ["activity-errands"], queryFn: () => api.errands().then((rows) => (Array.isArray(rows) ? rows : [])), retry: false });
  const reports = useQuery({ queryKey: ["made-for-you"], queryFn: api.madeForYou, retry: false });
  const approvalRows = (Array.isArray(approvals.data) ? approvals.data : []).filter((row) => row.personId !== person?.id);
  const waitingErrands = (errands.data ?? []).filter((row) => row.status === "waiting" && row.question);
  const finishedErrands = (errands.data ?? []).filter((row) => ["done", "stopped", "failed"].includes(row.status)).sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
  const answeredRows = (Array.isArray(decided.data) ? decided.data : []).filter((row) => row.personId === person?.id && row.decidedAt && Date.parse(row.decidedAt) >= cutoff);
  const reportRows = (reports.data?.items ?? []).slice().sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  const journal = useQuery({ queryKey: ["change-journal"], queryFn: api.changeJournal, retry: false });
  const marked = useRef(false);
  const senderIds = [...new Set(feed.items.flatMap((item) => [item.sender?.companion_id, item.companion?.companion_id].filter((id): id is string => !!id)))];
  const stills = useCompanionStills(senderIds);
  const rowsWithStills = useMemo(() => withSenderStills(feed.items, stills), [feed.items, stills]);
  // An errand the page already draws from the errands list also arrives as an `errand:<id>` feed item: draw it once.
  const drawnErrandKeys = new Set([...waitingErrands, ...finishedErrands].map((row) => `errand:${row.id}`));
  const waitingItems = rowsWithStills.filter((item) => (item.state === "waiting" || item.state === "attention") && !drawnErrandKeys.has(item.id));
  const needsCount = approvalRows.length + waitingErrands.length + waitingItems.length;
  const workingItems = rowsWithStills.filter((item) => item.state === "making");
  const finishedItems = rowsWithStills.filter((item) => (item.state === "done" || item.state === "failed") && !drawnErrandKeys.has(item.id));
  const undoable = (Array.isArray(journal.data?.entries) ? journal.data.entries : []).filter((entry) => entry.undoable && !entry.cannotBeUndone && !entry.usedAt);
  const hasInboxContent = approvalRows.length + waitingErrands.length + waitingItems.length + workingItems.length + answeredRows.length + finishedErrands.length + reportRows.length + finishedItems.length + undoable.length > 0;

  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [clearFailed, setClearFailed] = useState(false);
  const [stopping, setStopping] = useState<FeedItem | null>(null);
  const [stopFailed, setStopFailed] = useState(false);
  const [undoFailed, setUndoFailed] = useState(false);
  const [muting, setMuting] = useState<FeedItem | null>(null);
  const [muted, setMuted] = useState<"done" | "failed" | "thread-done" | "thread-failed" | "follow-off" | "follow-mute" | "follow-failed" | null>(null);
  const clearable = feed.items.some(isFinished);
  const noticeIds = feed.items.flatMap((item) => (item.source === "notice" && item.notificationId ? [item.notificationId] : []));

  // ACTIVITY-CLEAR-01: clearing only hides the list rows for this person; the hub never touches the pictures, videos or songs.
  // ACTIVITY-MERGE-01: the same button clears both kinds of row, jobs through the activity clear and notices through dismiss.
  async function clear(body: { keys?: string[]; all?: boolean } | null, ids: string[] = []) {
    setBusy(true);
    setClearFailed(false);
    try {
      if (body) client.setQueryData(ACTIVITY_KEY, await api.clearActivity(body));
      if (ids.length) await api.dismissNotifications({ ids });
      void client.invalidateQueries({ queryKey: ACTIVITY_KEY });
      if (ids.length) {
        void client.invalidateQueries({ queryKey: NOTIFICATIONS_HISTORY_QUERY_KEY });
        void client.invalidateQueries({ queryKey: NOTIFICATIONS_QUERY_KEY });
      }
    } catch { setClearFailed(true); } finally { setBusy(false); setConfirming(false); }
  }

  // STEER-05: Undo on a Done row takes back a change Home journalled, through the one existing undo route.
  async function undoChange(entry: JournalEntryInfo) {
    setUndoFailed(false);
    try {
      await api.undoJournalEntry(entry.id);
      notify.success(i18n._({ id: "Undone: {what}", message: "Undone: {what}", values: { what: entry.what } }));
    } catch { setUndoFailed(true); }
    void client.invalidateQueries({ queryKey: ["change-journal"] });
  }

  // A running background job (id "job:…") is the only row that can be stopped from here.
  async function stop(item: FeedItem) {
    setBusy(true);
    setStopFailed(false);
    try {
      await api.stopJob(item.id.slice("job:".length));
      void client.invalidateQueries({ queryKey: ACTIVITY_KEY });
    } catch { setStopFailed(true); } finally { setBusy(false); setStopping(null); }
  }

  // A reply alert can mute its sender from the row (PA3). The alert stays until cleared.
  async function mute(notificationId: string) {
    setMuted(null);
    try {
      await api.muteReplySender(notificationId);
      setMuted("done");
      void client.invalidateQueries({ queryKey: NOTIFICATIONS_HISTORY_QUERY_KEY });
    } catch { setMuted("failed"); }
  }

  // MEM-09: the two buttons on a gentle follow-up notice.
  async function followThrough(notificationId: string, kind: "off" | "mute") {
    setMuted(null);
    try {
      if (kind === "off") await api.turnOffFollowThrough(); else await api.muteFollowThroughItem(notificationId);
      setMuted(kind === "off" ? "follow-off" : "follow-mute");
    } catch { setMuted("follow-failed"); }
  }

  async function muteThread(notificationId: string) {
    setMuted(null);
    try {
      await api.muteReplyThread(notificationId);
      setMuted("thread-done");
      void client.invalidateQueries({ queryKey: NOTIFICATIONS_HISTORY_QUERY_KEY });
    } catch { setMuted("thread-failed"); }
  }

  // Opening the page clears the "finished, not opened" dot: record it once the list has been read.
  useEffect(() => {
    if (!feed.activity.data || marked.current) return;
    marked.current = true;
    void api.markActivitySeen().then(() => client.invalidateQueries({ queryKey: ACTIVITY_KEY })).catch(() => { marked.current = false; });
  }, [feed.activity.data, client]);

  // STEER-05: the Done list is one list, newest first. Undo shows only on a change Home journalled (the existing change-journal undo path).
  const doneRows = [
    ...finishedErrands.map((row) => ({ at: row.updated_at ?? row.created_at, key: `errand:${row.id}`, node: <StatusCard kind={row.status === "failed" ? "problem" : "done"} stateWord={row.status === "failed" ? i18n._({ id: "Could not finish", message: "Could not finish" }) : i18n._({ id: "Done", message: "Done" })} title={row.goal} line={row.result ?? row.error ?? undefined} icon={leadIcon(row.status === "failed" ? "failed" : "done")} action={{ label: i18n._({ id: "Open", message: "Open" }), onSelect: () => navigate(`/activity/tasks/${encodeURIComponent(row.id)}`) }} /> })),
    ...reportRows.map((row) => ({ at: row.created_at, key: `report:${row.id}`, node: <StatusCard kind="done" stateWord={i18n._({ id: "Done", message: "Done" })} title={row.title} icon={leadIcon("done")} action={{ label: i18n._({ id: "Open", message: "Open" }), onSelect: () => navigate("errand_id" in row.open ? `/activity/tasks/${encodeURIComponent(row.open.errand_id)}` : `/chat?conversation=${encodeURIComponent(row.open.conversation_id)}`) }} /> })),
    ...answeredRows.map((row) => ({ at: row.decidedAt ?? "", key: `answered:${row.id}`, node: <StatusCard kind="done" stateWord={row.status === "approved" ? i18n._({ id: "Approved", message: "Approved" }) : i18n._({ id: "Denied", message: "Denied" })} title={i18n._({ id: "You answered {summary}", message: "You answered {summary}", values: { summary: row.summary } })} icon={leadIcon("done")} /> })),
    ...finishedItems.map((item) => ({ at: item.at, key: item.id, node: activityFeedCard({ item, navigate, clear, setMuting, mute, muteThread, followThrough, setStopping }) })),
    ...undoable.map((entry) => ({ at: entry.at, key: `change:${entry.id}`, node: <StatusCard kind="done" tone="neutral" stateWord={i18n._({ id: "Done", message: "Done" })} title={entry.what} icon={leadIcon("done")} action={{ label: i18n._({ id: "Undo", message: "Undo" }), tone: "quiet", onSelect: () => { void undoChange(entry); } }} /> })),
  ].sort((a, b) => (Date.parse(b.at) || 0) - (Date.parse(a.at) || 0)).map(({ key, node }) => ({ key, node }));

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 pb-6" data-testid="activity-page">
      <header className="flex items-center justify-between gap-3">
        <PageHeading eyebrow={i18n._({ id: "Your Home", message: "Your Home" })}>{i18n._({ id: "Activity", message: "Activity" })}</PageHeading>
        <div className="flex items-center gap-3">
          {person && ["owner", "admin", "adult"].includes(person.role) ? <Link to="/made" className="text-supporting underline">{i18n._({ id: "Made for you", message: "Made for you" })}</Link> : null}
          {clearable ? <Button type="button" size="sm" shape="pill" variant="outline" disabled={busy} onClick={() => setConfirming(true)}>{i18n._({ id: "Clear all", message: "Clear all" })}</Button> : null}
        </div>
      </header>
      <section aria-label={i18n._({ id: "Inbox", message: "Inbox" })} className="flex flex-col gap-3">
        <h2 className="text-section font-semibold">{i18n._({ id: "Inbox", message: "Inbox" })}{needsCount ? ` ${approvalBadge(needsCount)}` : ""}</h2>
        {!hasInboxContent ? <p className="text-muted-foreground">{i18n._({ id: "Nothing needs you right now.", message: "Nothing needs you right now." })}</p> : <>
        <ActivityListSection heading={i18n._({ id: "Waiting on you", message: "Waiting on you" })} empty={approvalRows.length === 0 ? i18n._({ id: "Nothing needs you right now.", message: "Nothing needs you right now." }) : null} lead={person && ["owner", "admin", "adult"].includes(person.role) ? <HouseholdApprovals /> : null} rows={[
          ...waitingErrands.map((row) => ({ key: `errand:${row.id}`, node: <StatusCard kind="waiting" stateWord={i18n._({ id: "Waiting", message: "Waiting" })} title={row.goal} line={row.question ?? undefined} icon={leadIcon("waiting")} action={{ label: i18n._({ id: "Open", message: "Open" }), onSelect: () => navigate(`/activity/tasks/${encodeURIComponent(row.id)}`) }} /> })),
          ...waitingItems.map((item) => ({ key: item.id, node: activityFeedCard({ item, navigate, clear, setMuting, mute, muteThread, followThrough, setStopping }) })),
        ]} />
        <ActivityListSection heading={i18n._({ id: "Working", message: "Working" })} empty={i18n._({ id: "Nothing is running.", message: "Nothing is running." })} rows={workingItems.map((item) => ({ key: item.id, node: activityFeedCard({ item, navigate, clear, setMuting, mute, muteThread, followThrough, setStopping }) }))} />
        <ActivityListSection heading={i18n._({ id: "Done", message: "Done" })} empty={i18n._({ id: "Nothing finished yet.", message: "Nothing finished yet." })} rows={doneRows} />
        </>}
      </section>
      {/* SETTINGS-RD-07: every change Home journalled, with Undo all, on its own page so a change is never drawn twice here. */}
      <ItemGroup variant="card">
        <Item size="setting" render={<Link to="/activity/undo" />}><ItemContent><ItemTitle>{i18n._({ id: "Undo history", message: "Undo history" })}</ItemTitle></ItemContent><ItemActions><ChevronRight aria-hidden className="size-4" /></ItemActions></Item>
      </ItemGroup>
      {clearFailed ? (
        <StatusCard kind="problem" stateWord={i18n._({ id: "Could not finish", message: "Could not finish" })} title={i18n._({ id: "Activity was not cleared", message: "Activity was not cleared" })} line={i18n._({ id: "Check that this computer is online, then try again.", message: "Check that this computer is online, then try again." })} icon={leadIcon("failed")} />
      ) : null}
      {undoFailed ? (
        <StatusCard kind="problem" stateWord={i18n._({ id: "Could not finish", message: "Could not finish" })} title={i18n._({ id: "That change was not undone", message: "That change was not undone" })} line={i18n._({ id: "It may have changed since. Refresh the page and try again.", message: "It may have changed since. Refresh the page and try again." })} icon={leadIcon("failed")} />
      ) : null}
      {stopFailed ? (
        <StatusCard kind="problem" stateWord={i18n._({ id: "Could not finish", message: "Could not finish" })} title={i18n._({ id: "The work was not stopped", message: "The work was not stopped" })} line={i18n._({ id: "It may have finished already. Refresh the page and try again.", message: "It may have finished already. Refresh the page and try again." })} icon={leadIcon("failed")} />
      ) : null}
      {household.data?.people?.length ? <StatusCard kind="info" title={i18n._({ id: "Household activity", message: "Household activity" })} icon={leadIcon("done")} stateWord={i18n._({ id: "Good to know", message: "Good to know" })} line={household.data.people.map((person) => {
        const counts = [person.running ? i18n._({ id: "{count} running", message: "{count} running", values: { count: person.running } }) : "", person.waiting ? i18n._({ id: "{count} waiting", message: "{count} waiting", values: { count: person.waiting } }) : "", person.failed ? i18n._({ id: "{count} failed", message: "{count} failed", values: { count: person.failed } }) : ""].filter(Boolean).join(", ");
        return `${person.person}: ${counts}`;
      }).join(". ")} /> : null}
      {muted === "done" ? (
        <StatusCard kind="done" stateWord={i18n._({ id: "Done", message: "Done" })} title={i18n._({ id: "Sender muted", message: "Sender muted" })} line={i18n._({ id: "You will not get reply alerts from them. You can change the muted senders list in Settings.", message: "You will not get reply alerts from them. You can change the muted senders list in Settings." })} icon={leadIcon("done")} />
      ) : null}
      {muted === "failed" ? (
        <StatusCard kind="problem" stateWord={i18n._({ id: "Could not finish", message: "Could not finish" })} title={i18n._({ id: "The sender was not muted", message: "The sender was not muted" })} line={i18n._({ id: "Check that this computer is online, then try again.", message: "Check that this computer is online, then try again." })} icon={leadIcon("failed")} />
      ) : null}
      {muted === "thread-done" ? (
        <StatusCard kind="done" stateWord={i18n._({ id: "Done", message: "Done" })} title={i18n._({ id: "Conversation muted", message: "Conversation muted" })} line={i18n._({ id: "You will not get reply alerts for this conversation. You can change the muted conversations list in Settings.", message: "You will not get reply alerts for this conversation. You can change the muted conversations list in Settings." })} icon={leadIcon("done")} />
      ) : null}
      {muted === "follow-off" ? (
        <StatusCard kind="done" stateWord={i18n._({ id: "Done", message: "Done" })} title={i18n._({ id: "Follow-ups are off", message: "Follow-ups are off" })} line={i18n._({ id: "Your companion will not ask how things are going. You can turn them back on in Settings, under Notifications.", message: "Your companion will not ask how things are going. You can turn them back on in Settings, under Notifications." })} icon={leadIcon("done")} />
      ) : null}
      {muted === "follow-mute" ? (
        <StatusCard kind="done" stateWord={i18n._({ id: "Done", message: "Done" })} title={i18n._({ id: "Got it", message: "Got it" })} line={i18n._({ id: "Your companion will not ask about that again.", message: "Your companion will not ask about that again." })} icon={leadIcon("done")} />
      ) : null}
      {muted === "follow-failed" ? (
        <StatusCard kind="problem" stateWord={i18n._({ id: "Could not finish", message: "Could not finish" })} title={i18n._({ id: "That did not save", message: "That did not save" })} line={i18n._({ id: "Check that this computer is online, then try again.", message: "Check that this computer is online, then try again." })} icon={leadIcon("failed")} />
      ) : null}
      {muted === "thread-failed" ? (
        <StatusCard kind="problem" stateWord={i18n._({ id: "Could not finish", message: "Could not finish" })} title={i18n._({ id: "The conversation was not muted", message: "The conversation was not muted" })} line={i18n._({ id: "Check that this computer is online, then try again.", message: "Check that this computer is online, then try again." })} icon={leadIcon("failed")} />
      ) : null}
      <AsyncState
        data={feed.activity.data ?? (feed.items.length ? { items: [], seenAt: null, dot: "none" as const } : undefined)}
        error={feed.isError && feed.items.length === 0}
        isFetching={feed.isFetching}
        onRetry={() => feed.refetch()}
        errorMessage={i18n._({ id: "Activity could not load. Check that this computer is online, then try again.", message: "Activity could not load. Check that this computer is online, then try again." })}
        loadingLabel={i18n._({ id: "Loading activity", message: "Loading activity" })}
      >
        {() => null}
      </AsyncState>
      <AlertDialog open={muting !== null} onOpenChange={(open) => { if (!open) setMuting(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{i18n._({ id: "Stop these reply alerts?", message: "Stop these reply alerts?" })}</AlertDialogTitle>
            <AlertDialogDescription>{i18n._({ id: "Choose this conversation only, or everything from this sender.", message: "Choose this conversation only, or everything from this sender." })}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{i18n._({ id: "Cancel", message: "Cancel" })}</AlertDialogCancel>
            <AlertDialogAction onClick={() => { if (muting?.notificationId) void muteThread(muting.notificationId); setMuting(null); }}>{i18n._({ id: "This conversation", message: "This conversation" })}</AlertDialogAction>
            <AlertDialogAction onClick={() => { if (muting?.notificationId) void mute(muting.notificationId); setMuting(null); }}>{i18n._({ id: "This sender", message: "This sender" })}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={stopping !== null} onOpenChange={(open) => { if (!open && !busy) setStopping(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{i18n._({ id: "Stop this work?", message: "Stop this work?" })}</AlertDialogTitle>
            <AlertDialogDescription>{i18n._({ id: "What is done so far is lost.", message: "What is done so far is lost." })}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>{i18n._({ id: "Keep going", message: "Keep going" })}</AlertDialogCancel>
            <AlertDialogAction disabled={busy} onClick={(event) => { event.preventDefault(); if (stopping) void stop(stopping); }}>{i18n._({ id: "Stop", message: "Stop" })}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={confirming} onOpenChange={(open) => { if (!open && !busy) setConfirming(false); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{i18n._({ id: "Clear all finished activity?", message: "Clear all finished activity?" })}</AlertDialogTitle>
            <AlertDialogDescription>{i18n._({ id: "This only removes the list. Your pictures, videos and songs stay where they are.", message: "This only removes the list. Your pictures, videos and songs stay where they are." })}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>{i18n._({ id: "Cancel", message: "Cancel" })}</AlertDialogCancel>
            <AlertDialogAction disabled={busy} onClick={(event) => { event.preventDefault(); void clear({ all: true }, noticeIds); }}>{i18n._({ id: "Clear all", message: "Clear all" })}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
