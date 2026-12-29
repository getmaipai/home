import { i18n } from "@lingui/core";
import { useState, useSyncExternalStore } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AsyncState } from "@maipai/ui/src/primitives/AsyncState";
import { getIcon } from "@maipai/ui/src/icons";
import { Button } from "@maipai/ui/src/dashboard/components/ui/button";
import { Progress } from "@maipai/ui/src/dashboard/components/ui/progress";
import { Badge } from "@maipai/ui/src/dashboard/components/ui/badge";
import { Item, ItemActions, ItemContent, ItemDescription, ItemFooter, ItemGroup, ItemMedia, ItemTitle } from "@maipai/ui/src/dashboard/components/ui/item";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@maipai/ui/src/dashboard/components/ui/alert-dialog";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@maipai/ui/src/dashboard/components/ui/dialog";
import { LightMarkdown } from "@maipai/ui/src/elements/light-markdown";
import { rowsFrom, hasUpdate, type UpdateRow } from "@/apps/settings/updatesData";
import { api, isOwnerOrAdminRole, type UpdateProjection, type Roster } from "@/lib/api";
import { useTabItem } from "@/shell/tabIdentity";
import { errorLine } from "@/lib/hubReachability";
import { formatDateTime } from "@/lib/format";
import { StatusCard } from "@maipai/ui/src/elements/status-card";

/** /updates: what needs updating comes first, one row each with its own action and a Details dialog for the release
 * notes; everything already current folds into one list below. Uses `updatesData.ts`'s `rowsFrom()`/`hasUpdate()`
 * rather than a second definition of update availability. */
import { UpdatesIcon } from "@/shell/pages/pageIcons";
export { UpdatesIcon };
const KIND_ICONS = {
  app: getIcon("house"),
  stack: getIcon("server"),
  engine: getIcon("cpu"),
  model: getIcon("brain"),
  reference: getIcon("database"),
  robot: getIcon("bot"),
} as const;
const CheckIcon = getIcon("check");

/** The short version label: a 40-character git hash reads as its first 7. */
function shortVersion(version: string | null): string {
  if (!version) return "-";
  return version.length > 7 && /^[0-9a-f]+$/.test(version) ? version.slice(0, 7) : version;
}

/** Release notes are written for developers. Each bullet's short lead-in ("Fit solver", "Storage") shows as a chip, so a
 * person sees which areas changed without reading the full text. */
function highlights(notes: string | null): string[] {
  if (!notes) return [];
  const seen = new Set<string>();
  for (const line of notes.split("\n")) {
    const text = line.replace(/^\s*[-*]\s*/, "").replace(/[*_`]/g, "").trim();
    if (!text) continue;
    const colon = text.indexOf(":");
    seen.add(colon > 0 && colon <= 40 ? text.slice(0, colon) : text.split(/\s+/).slice(0, 4).join(" "));
  }
  return [...seen].slice(0, 5);
}

/** One line saying what changed: the release's first note, cut at its first sentence and trimmed to fit a row. The full
 * notes stay one click away in Details. */
function summaryLine(notes: string | null): string | null {
  if (!notes) return null;
  const first = notes.split("\n").map((line) => line.replace(/^\s*[-*]\s*/, "").replace(/[*_`]/g, "").trim()).find((line) => line !== "");
  if (!first) return null;
  const sentence = first.split(/(?<=[.!?])\s/)[0] ?? first;
  return sentence.length > 110 ? `${sentence.slice(0, 107).trimEnd()}...` : sentence;
}

/** The version Home is on its way to, or null when nothing is under way. */
function homeMoving(data: UpdateProjection | undefined): string | null {
  const self = data?.self_update;
  return self?.pending?.tag ?? (self?.last?.result === "running" ? self.last.to : null);
}

/** What to say about the last update or go back; null when it worked or was more than a day ago. */
function lastOutcome(last: NonNullable<UpdateProjection["self_update"]>["last"]): string | null {
  if (!last || Date.now() / 1000 - last.at > 86400) return null;
  const values = { to: last.to, from: last.from ?? "" };
  switch (last.result) {
    case "rolled_back": return i18n._({ id: "{to} did not start, so Home went back to {from}. Try again after the next release.", message: "{to} did not start, so Home went back to {from}. Try again after the next release.", values });
    case "failed_unchanged": return i18n._({ id: "The move to {to} did not work. Home is still on {from}. Try again later.", message: "The move to {to} did not work. Home is still on {from}. Try again later.", values });
    case "rollback_failed": return i18n._({ id: "Home could not finish moving to {to} or put {from} back. Run the installer again on the Home computer.", message: "Home could not finish moving to {to} or put {from} back. Run the installer again on the Home computer.", values });
    case "refused": return i18n._({ id: "Home did not move to {to}, and nothing changed. Check for updates and try again.", message: "Home did not move to {to}, and nothing changed. Check for updates and try again.", values });
    case "busy": return i18n._({ id: "Another install was running, so Home did not move to {to}. Try again when it finishes.", message: "Another install was running, so Home did not move to {to}. Try again when it finishes.", values });
    case "interrupted": return i18n._({ id: "The move to {to} was interrupted. Check the version shown here and try again.", message: "The move to {to} was interrupted. Check the version shown here and try again.", values });
    default: return null;
  }
}

/** The note file starts with its own "# tag" title; the page already has a heading, so drop that line. */
function noteBody(note: string | null | undefined): string {
  return (note ?? "").replace(/^\s*#\s[^\n]*\n+/, "").trim();
}

function versionLine(row: UpdateRow): string {
  if (hasUpdate(row)) return `${shortVersion(row.installed)} \u2192 ${shortVersion(row.available)}`;
  return row.installed ? shortVersion(row.installed) : i18n._({ id: "Unknown", message: "Unknown" });
}

function checkedLine(row: UpdateRow): string {
  return row.lastChecked
    ? i18n._({ id: "Checked {when}", message: "Checked {when}", values: { when: formatDateTime(row.lastChecked) } })
    : i18n._({ id: "Not checked yet", message: "Not checked yet" });
}

const PHONE = "(max-width: 639px)";
const subscribePhone = (changed: () => void) => {
  const query = window.matchMedia?.(PHONE);
  query?.addEventListener("change", changed);
  return () => query?.removeEventListener("change", changed);
};

export function UpdatesPage({ person }: { person: Roster }) {
  const narrow = useSyncExternalStore(subscribePhone, () => !!window.matchMedia?.(PHONE).matches, () => false);
  useTabItem(i18n._({ id: "Updates", message: "Updates" }));
  const canManage = isOwnerOrAdminRole(person.role);
  // While Home is restarting itself the page asks again every few seconds, so the answer appears by itself.
  const query = useQuery<UpdateProjection>({ queryKey: ["updates"], queryFn: () => api.updates(), enabled: canManage, refetchInterval: (current) => (homeMoving(current.state.data) ? 5000 : false) });
  const queryClient = useQueryClient();
  const [problem, setProblem] = useState("");
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(new Set());
  const [pendingHome, setPendingHome] = useState<{ action: "update" | "rollback"; tag: string } | null>(null);
  const [pendingRollback, setPendingRollback] = useState<{ name: string; tag: string } | null>(null);
  const [detail, setDetail] = useState<UpdateRow | null>(null);
  const [showCurrent, setShowCurrent] = useState(false);
  const [bulk, setBulk] = useState<{ total: number; done: number; failed: number; current: string | null } | null>(null);
  const allRows = query.data ? rowsFrom(query.data) : [];
  const waitingRows = allRows.filter(hasUpdate);
  const goBackRows = allRows.filter((row) => !hasUpdate(row) && Boolean(row.previous) && (row.kind === "engine" || (row.kind === "app" && Boolean(query.data?.self_update?.can_rollback))));
  const currentRows = allRows.filter((row) => !hasUpdate(row) && !goBackRows.includes(row));

  async function withBusy(id: string, run: () => Promise<void>): Promise<boolean> {
    setBusyIds((previous) => new Set(previous).add(id));
    setProblem("");
    try {
      await run();
      return true;
    } catch (error) {
      setProblem(errorLine(error, i18n._({ id: "That didn't work. Try again.", message: "That didn't work. Try again." })));
      return false;
    } finally {
      setBusyIds((previous) => {
        const next = new Set(previous);
        next.delete(id);
        return next;
      });
    }
  }

  async function applyEngine(name: string) {
    return withBusy(`engine:${name}`, async () => {
      await api.applyStackEngineUpdate(name);
      await queryClient.invalidateQueries({ queryKey: ["updates"] });
    });
  }

  async function applyStackSelf(tag: string) {
    return withBusy("stack:self", async () => {
      await api.applyStackSelfUpdate(tag);
      await queryClient.invalidateQueries({ queryKey: ["updates"] });
    });
  }

  async function rollbackEngineTo(name: string, tag: string) {
    await withBusy(`engine:${name}`, async () => {
      await api.rollbackStackEngine(name, tag);
      await queryClient.invalidateQueries({ queryKey: ["updates"] });
    });
  }

  const self = query.data?.self_update;
  const moving = homeMoving(query.data);
  const outcome = moving ? null : lastOutcome(self?.last ?? null);

  async function moveHome(action: "update" | "rollback", tag: string) {
    await withBusy("app", async () => {
      await (action === "update" ? api.updateHome(tag) : api.rollbackHome(tag));
      await queryClient.invalidateQueries({ queryKey: ["updates"] });
    });
  }

  /** What "Update all" can do from here: engines, then the Stack last (it may restart). Home, robots and blocked rows
   * update elsewhere, so they are not counted. */
  const runnable = [
    ...waitingRows.filter((row) => row.kind === "engine"),
    ...waitingRows.filter((row) => row.kind === "stack" && row.canApply && row.available),
  ];

  async function updateAll() {
    const queue = runnable;
    setBulk({ total: queue.length, done: 0, failed: 0, current: queue[0]?.name ?? null });
    let failed = 0;
    for (const [index, row] of queue.entries()) {
      setBulk({ total: queue.length, done: index, failed, current: row.name });
      const ok = row.kind === "stack" ? await applyStackSelf(row.available!) : await applyEngine(row.name);
      if (!ok) failed += 1;
    }
    setBulk({ total: queue.length, done: queue.length, failed, current: null });
  }

  /** One row: icon, name, version, status badge and the row's own buttons. */
  function updateRow(row: UpdateRow) {
    const waiting = hasUpdate(row);
    const Icon = KIND_ICONS[row.kind];
    const isApp = row.kind === "app";
    // A hub that updates itself has no "installed from this computer" note; one that cannot says why on the row.
    const reason = row.blockedBy ?? (isApp && !self?.available ? query.data?.blockedBy : null) ?? null;
    const homeTag = isApp && self?.available && !moving && !busyIds.has("app") ? row.available : null;
    const homeBack = isApp && self?.can_rollback && !moving && !busyIds.has("app") ? row.previous : null;
    const summary = summaryLine(row.notes);
    const chips = highlights(row.notes);
    const hasDetail = waiting && Boolean(row.notes || row.notesUrl || reason);
    const isBusy = busyIds.has(row.kind === "stack" ? "stack:self" : `engine:${row.name}`);
    const rollbackTag = row.kind === "engine" ? row.previous ?? undefined : undefined;
    const actions = (
      <ItemActions>
          {hasDetail ? <Button type="button" variant="outline" onClick={() => setDetail(row)}>{i18n._({ id: "Details", message: "Details" })}</Button> : null}
          {waiting && homeTag ? (
            <Button type="button" onClick={() => setPendingHome({ action: "update", tag: homeTag })}>{i18n._({ id: "Update", message: "Update" })}</Button>
          ) : null}
          {homeBack ? (
            <Button type="button" variant="outline" onClick={() => setPendingHome({ action: "rollback", tag: homeBack })}>{i18n._({ id: "Go back to {tag}", message: "Go back to {tag}", values: { tag: homeBack } })}</Button>
          ) : null}
          {row.kind === "stack" && waiting && row.canApply && row.available ? (
            <Button type="button" disabled={isBusy} onClick={() => void applyStackSelf(row.available!)}>{isBusy ? i18n._({ id: "Updating...", message: "Updating..." }) : i18n._({ id: "Update", message: "Update" })}</Button>
          ) : null}
          {row.kind === "engine" && waiting ? (
            <Button type="button" disabled={isBusy} onClick={() => void applyEngine(row.name)}>{isBusy ? i18n._({ id: "Updating...", message: "Updating..." }) : i18n._({ id: "Apply", message: "Apply" })}</Button>
          ) : null}
          {rollbackTag ? (
            <Button type="button" variant="outline" disabled={isBusy} onClick={() => setPendingRollback({ name: row.name, tag: rollbackTag })}>{i18n._({ id: "Go back to {tag}", message: "Go back to {tag}", values: { tag: rollbackTag } })}</Button>
          ) : null}
      </ItemActions>
    );
    return (
      <Item key={row.id} variant="outline" data-testid={`update-row-${row.id}`}>
        <ItemMedia variant="icon"><Icon aria-hidden="true" /></ItemMedia>
        <ItemContent>
          <ItemTitle>
            {row.name}
            {waiting ? <Badge tone="warning">{i18n._({ id: "Update ready", message: "Update ready" })}</Badge> : null}
          </ItemTitle>
          <ItemDescription>
            {versionLine(row)}
            {row.detail ? ` \u00b7 ${row.detail}` : ""}
            {row.kind === "app" && row.previous ? ` \u00b7 ${i18n._({ id: "Previous version {version}", message: "Previous version {version}", values: { version: shortVersion(row.previous) } })}` : ""}
            {!waiting ? ` \u00b7 ${checkedLine(row)}` : ""}
          </ItemDescription>
          {isApp && self && !self.available && self.reason ? <p className="text-body text-muted-foreground">{self.reason}</p> : null}
          {waiting && summary ? <p className="text-body text-muted-foreground">{summary}</p> : null}
          {waiting && chips.length > 0 ? (
            <div className="flex flex-wrap gap-2" aria-label={i18n._({ id: "What is new", message: "What is new" })}>
              {chips.map((chip) => <Badge key={chip} variant="secondary">{chip}</Badge>)}
            </div>
          ) : null}
        </ItemContent>
        {/* On a phone the buttons take their own line, so they never squeeze the versions away. */}
        {narrow ? <ItemFooter>{actions}</ItemFooter> : actions}
      </Item>
    );
  }

  /** OPS-04: the one place the version label shows, with the plain-words note for the newest release. */
  function whatsNew() {
    const label = query.data?.installed_version;
    const note = noteBody(query.data?.release_note);
    return (
      <section data-testid="updates-whats-new" className="flex flex-col gap-3">
        {label ? <p data-testid="updates-version" className="text-body font-medium">{i18n._({ id: "Version {version}", message: "Version {version}", values: { version: label } })}</p> : null}
        <h2 className="text-section">{i18n._({ id: "What's new", message: "What's new" })}</h2>
        {note
          ? <LightMarkdown text={note} />
          : <p data-testid="updates-whats-new-empty" className="text-muted-foreground">{i18n._({ id: "No notes for this version yet.", message: "No notes for this version yet." })}</p>}
      </section>
    );
  }

  /** One tinted line that answers "do I need to do anything?" before any row is read. */
  function summaryBanner() {
    const count = waitingRows.length;
    const Icon = count > 0 ? UpdatesIcon : CheckIcon;
    const title = count === 0
      ? i18n._({ id: "Everything is up to date", message: "Everything is up to date" })
      : count === 1
        ? i18n._({ id: "1 update ready", message: "1 update ready" })
        : i18n._({ id: "{count} updates ready", message: "{count} updates ready", values: { count } });
    const line = count === 0
      ? i18n._({ id: "You are on the latest version of everything. We check again every day.", message: "You are on the latest version of everything. We check again every day." })
      : i18n._({ id: "Update when you are ready. Nothing changes until you press the button.", message: "Update when you are ready. Nothing changes until you press the button." });
    const running = bulk !== null && bulk.current !== null;
    const progressLine = bulk === null ? null : running
      ? i18n._({ id: "Updating {name} ({done} of {total})", message: "Updating {name} ({done} of {total})", values: { name: bulk.current ?? "", done: bulk.done + 1, total: bulk.total } })
      : bulk.failed > 0
        ? i18n._({ id: "{ok} of {total} updated. {failed} did not work.", message: "{ok} of {total} updated. {failed} did not work.", values: { ok: bulk.total - bulk.failed, total: bulk.total, failed: bulk.failed } })
        : i18n._({ id: "All {total} updated.", message: "All {total} updated.", values: { total: bulk.total } });
    return (
      <section className="flex flex-col gap-4 rounded-xl border border-border bg-gradient-to-r from-primary/20 via-card to-card px-6 py-5" data-testid="updates-summary">
        <div className="flex items-center gap-4">
          <div className="flex size-12 shrink-0 items-center justify-center rounded-full bg-primary/20 text-primary">
            <Icon aria-hidden="true" className="size-6" />
          </div>
          <div className="flex flex-1 flex-col gap-1">
            <h2 className="text-title font-semibold">{title}</h2>
            <p className="text-body text-muted-foreground">{line}</p>
          </div>
          {runnable.length > 1 && !running ? (
            <Button type="button" size="lg" onClick={() => void updateAll()}>{i18n._({ id: "Update all ({count})", message: "Update all ({count})", values: { count: runnable.length } })}</Button>
          ) : null}
        </div>
        {bulk !== null ? (
          <div role="status" className="flex flex-col gap-2">
            <p className="text-body">{progressLine}</p>
            <Progress value={Math.round((bulk.done / Math.max(bulk.total, 1)) * 100)} aria-label={i18n._({ id: "Update progress", message: "Update progress" })} />
          </div>
        ) : null}
      </section>
    );
  }

  return (
    <>
      {problem ? <StatusCard kind="problem" title={i18n._({ id: "That did not work", message: "That did not work" })} line={problem} /> : null}
      {canManage && moving ? (
        <p role="status" className="text-body">{i18n._({ id: "Home is restarting to move to {tag}. This page comes back by itself in a few minutes.", message: "Home is restarting to move to {tag}. This page comes back by itself in a few minutes.", values: { tag: moving } })}</p>
      ) : null}
      {canManage && outcome ? <StatusCard kind="problem" title={i18n._({ id: "That did not work", message: "That did not work" })} line={outcome} /> : null}
      {!canManage ? (
        <p className="text-base text-muted-foreground">{i18n._({ id: "Only an owner or admin can manage updates.", message: "Only an owner or admin can manage updates." })}</p>
      ) : (
        <AsyncState
          data={query.data}
          error={query.isError}
          isFetching={query.isFetching}
          onRetry={() => query.refetch()}
          errorMessage={errorLine(query.error, i18n._({ id: "Could not load updates.", message: "Could not load updates." }))}
          loadingLabel={i18n._({ id: "Loading updates", message: "Loading updates" })}
        >
          {() => (
            <div className="flex flex-col gap-8">
              {summaryBanner()}
              {whatsNew()}
              {waitingRows.length > 0 ? <ItemGroup aria-label={i18n._({ id: "Updates ready", message: "Updates ready" })}>{waitingRows.map(updateRow)}</ItemGroup> : null}
              {goBackRows.length > 0 ? <ItemGroup aria-label={i18n._({ id: "Recently updated", message: "Recently updated" })}>{goBackRows.map(updateRow)}</ItemGroup> : null}
              {currentRows.length > 0 ? (
                <div className="flex flex-col gap-3">
                  <Button type="button" variant="ghost" aria-expanded={showCurrent} onClick={() => setShowCurrent((value) => !value)}>
                    {showCurrent
                      ? i18n._({ id: "Hide up-to-date items", message: "Hide up-to-date items" })
                      : i18n._({ id: "Show {count} up-to-date items", message: "Show {count} up-to-date items", values: { count: currentRows.length } })}
                  </Button>
                  {showCurrent ? <ItemGroup aria-label={i18n._({ id: "Up to date", message: "Up to date" })}>{currentRows.map(updateRow)}</ItemGroup> : null}
                </div>
              ) : null}
            </div>
          )}
        </AsyncState>
      )}
      {canManage && query.data?.robotsError && (
        <StatusCard kind="problem" title={i18n._({ id: "That did not work", message: "That did not work" })} line={i18n._({ id: "Couldn't check for robot updates: {robotsError}", message: "Couldn't check for robot updates: {robotsError}", values: { robotsError: query.data.robotsError } })} />
      )}
      {canManage && query.data?.referenceError && (
        <StatusCard kind="problem" title={i18n._({ id: "That did not work", message: "That did not work" })} line={i18n._({ id: "Couldn't read installed reference sets for updates: {referenceError}", message: "Couldn't read installed reference sets for updates: {referenceError}", values: { referenceError: query.data.referenceError } })} />
      )}
      <Dialog open={detail !== null} onOpenChange={(open) => { if (!open) setDetail(null); }}>
        <DialogContent data-testid="update-details">
          {detail ? (
            <>
              <DialogHeader>
                <DialogTitle>{i18n._({ id: "{name} {version} is ready", message: "{name} {version} is ready", values: { name: detail.name, version: detail.available ?? "" } })}</DialogTitle>
                <DialogDescription>{i18n._({ id: "Running {version}. What is new:", message: "Running {version}. What is new:", values: { version: detail.installed ?? "-" } })}</DialogDescription>
              </DialogHeader>
              <div className="flex max-h-96 flex-col gap-4 overflow-y-auto">
                {detail.notes ? <LightMarkdown text={detail.notes} /> : <p className="text-muted-foreground">{i18n._({ id: "No release notes were published for this version.", message: "No release notes were published for this version." })}</p>}
                {detail.blockedBy ?? (detail.kind === "app" ? query.data?.blockedBy : null) ? <p className="text-muted-foreground">{detail.blockedBy ?? query.data?.blockedBy}</p> : null}
                {detail.notesUrl ? <a className="underline" href={detail.notesUrl} target="_blank" rel="noreferrer">{i18n._({ id: "Full release page", message: "Full release page" })}</a> : null}
              </div>
            </>
          ) : null}
        </DialogContent>
      </Dialog>
      <AlertDialog open={pendingHome !== null} onOpenChange={(open) => { if (!open) setPendingHome(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{pendingHome?.action === "rollback" ? i18n._({ id: "Go back", message: "Go back" }) : i18n._({ id: "Update MaiPai Home", message: "Update MaiPai Home" })}</AlertDialogTitle>
            <AlertDialogDescription>
              {pendingHome?.action === "rollback"
                ? i18n._({ id: "Go back to {tag}? Home is unavailable for a few minutes. Your data returns to the copy saved before the last update; anything added since is kept on the Home computer but no longer shown.", message: "Go back to {tag}? Home is unavailable for a few minutes. Your data returns to the copy saved before the last update; anything added since is kept on the Home computer but no longer shown.", values: { tag: pendingHome.tag } })
                : i18n._({ id: "Update to {tag}? Home is unavailable for a few minutes. Your data is copied first, and if the new version does not start, Home puts this one back.", message: "Update to {tag}? Home is unavailable for a few minutes. Your data is copied first, and if the new version does not start, Home puts this one back.", values: { tag: pendingHome?.tag ?? "" } })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{i18n._({ id: "Cancel", message: "Cancel" })}</AlertDialogCancel>
            <AlertDialogAction onClick={async () => {
              const asked = pendingHome;
              setPendingHome(null);
              if (asked) await moveHome(asked.action, asked.tag);
            }}>{i18n._({ id: "Confirm", message: "Confirm" })}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={pendingRollback !== null} onOpenChange={(open) => { if (!open) setPendingRollback(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{i18n._({ id: "Go back", message: "Go back" })}</AlertDialogTitle>
            <AlertDialogDescription>
              {pendingRollback ? i18n._({ id: "Go back to {tag}?", message: "Go back to {tag}?", values: { tag: pendingRollback.tag } }) : i18n._({ id: "Confirm rollback.", message: "Confirm rollback." })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{i18n._({ id: "Cancel", message: "Cancel" })}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={async () => {
              if (pendingRollback) await rollbackEngineTo(pendingRollback.name, pendingRollback.tag);
              setPendingRollback(null);
            }}>{i18n._({ id: "Confirm", message: "Confirm" })}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
