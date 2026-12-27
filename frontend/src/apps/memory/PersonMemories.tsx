import { i18n } from "@lingui/core";
import { useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { List } from "@maipai/ui/src/primitives/List";
import { AsyncState } from "@maipai/ui/src/primitives/AsyncState";
import { Section } from "@maipai/ui/src/primitives/Section";
import { Select } from "@maipai/ui/src/primitives/Select";
import { DestructiveConfirm } from "@maipai/ui/src/primitives/DestructiveConfirm";
import { BatchBar, SelectModeToggle } from "@maipai/ui/src/primitives/BatchBar";
import { useSelectMode } from "@/kit/hooks/useSelectMode";
import { Checkbox } from "@maipai/ui/src/ui/checkbox";
import { Button } from "@maipai/ui/src/dashboard/components/ui/button";
import { Input } from "@maipai/ui/src/ui/input";
import { getIcon } from "@maipai/ui/src/icons";
import { api, type MemoryRecordWithDevice as MemoryRecord, type PersonRosterEntry } from "@/lib/api";
import { errorLine } from "@/lib/hubReachability";
import { StatusCard } from "@maipai/ui/src/elements/status-card";
import { MemoryReview } from "@/apps/memory/MemoryReview";

const ArchiveIcon = getIcon("archive");

const ME = "me";

function downloadJson(filenameStem: string, data: unknown): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `${filenameStem}.json`;
  link.click();
  URL.revokeObjectURL(url);
}

function subtitleFor(m: MemoryRecord): string {
  return `${m.category} · ${m.scope}${m.pinned ? i18n._({ id: " · Pinned", message: " · Pinned" }) : ""}`;
}

/** The row list both memory views share: a memory's text/subtitle, an
 * optional select-mode checkbox, and (outside select mode) a per-row
 * "Archive" quick action. Select mode, the batch bar, and the confirm
 * panel are each view's own (the copy - "your own"/a named child's -
 * and what "clear all" means for each differ), the same "kit owns the
 * bar, the page owns the wording" split BatchBar.tsx documents. */
const AUDIENCE_LABELS: Record<"child_ok" | "teen_ok" | "adult_only", string> = {
  get child_ok() { return i18n._({ id: "Everyone", message: "Everyone" }); },
  get teen_ok() { return i18n._({ id: "Teens and adults", message: "Teens and adults" }); },
  get adult_only() { return i18n._({ id: "Adults only", message: "Adults only" }); },
};

function MemoryRows({
  records,
  selectMode,
  selected,
  onToggle,
  onArchive,
  onEdit,
  archivingId,
  subtitle = subtitleFor,
  actorIsAdult = false,
  audienceId,
  people = [],
  onSetAudience,
}: {
  records: MemoryRecord[];
  selectMode: boolean;
  selected: Set<string>;
  onToggle: (id: string) => void;
  onArchive: (id: string) => void;
  onEdit: (id: string, text: string, hlc: string) => Promise<void>;
  archivingId: string | null;
  /** Defaults to the own-list's "{category} · {scope} · Pinned" line.
   * `OtherPersonMemories` passes its own, unchanged-from-before-this-
   * component-was-shared `{category}`-only subtitle: scope is always
   * "person" there (a child's own memories), so it would be a redundant
   * word on every row, not new information. */
  subtitle?: (m: MemoryRecord) => string;
  /** AGE-01 (c): an adult may set who hears a household memory; the
   * control renders only on household-scope rows and only for an adult.
   * A child or teen sees no control and cannot change it. */
  actorIsAdult?: boolean;
  audienceId?: string | null;
  people?: PersonRosterEntry[];
  onSetAudience?: (id: string, value: "child_ok" | "teen_ok" | "adult_only") => void;
}) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [savingId, setSavingId] = useState<string | null>(null);
  async function saveEdit(id: string, hlc: string) {
    setSavingId(id);
    try { await onEdit(id, draft, hlc); setEditingId(null); } catch { /* parent shows the one-line error */ }
    finally { setSavingId(null); }
  }
  return (
    <List
      items={records}
      getKey={(m) => m.id}
      label={i18n._({ id: "Memories", message: "Memories" })}
      renderItem={(m) => (
        <div className="flex min-w-0 flex-1 items-center gap-3">
          {selectMode ? (
            <Checkbox
              checked={selected.has(m.id)}
              onCheckedChange={() => onToggle(m.id)}
              aria-label={i18n._({ id: "Select {text}", message: "Select {text}", values: { text: m.text } })}
              className="shrink-0"
            />
          ) : null}
          <div className={editingId === m.id ? "flex min-w-0 flex-1 flex-col" : "flex min-w-0 flex-col"}>
            {editingId === m.id ? <Input aria-label={i18n._({ id: "Edit memory", message: "Edit memory" })} value={draft} maxLength={500} onChange={(event) => setDraft(event.target.value)} /> : <span className="truncate text-base">{m.text}</span>}
            <span className="text-sm text-muted-foreground">{subtitle(m)}{m.scope === "household" ? ` · ${m.created_by ? i18n._({ id: "Added by {name}", message: "Added by {name}", values: { name: people.find((p) => p.id === m.created_by)?.display_name ?? i18n._({ id: "someone", message: "someone" }) } }) : i18n._({ id: "Added before authors were kept", message: "Added before authors were kept" })}` : ""}</span>
          </div>
        </div>
      )}
      renderAction={
        selectMode
          ? undefined
          : (m) => (
              <div className="flex min-w-0 max-w-full flex-wrap items-center justify-end gap-1">
                {editingId === m.id ? <>
                  <Button size="row" variant="secondary" disabled={!draft.trim() || draft.trim() === m.text || draft.length > 500 || savingId === m.id} onClick={() => void saveEdit(m.id, m.hlc)}>{i18n._({ id: "Save", message: "Save" })}</Button>
                  <Button size="row" variant="ghost" disabled={savingId === m.id} onClick={() => setEditingId(null)}>{i18n._({ id: "Cancel", message: "Cancel" })}</Button>
                </> : <Button size="row" variant="ghost" aria-label={i18n._({ id: "Edit \"{text}\"", message: "Edit \"{text}\"", values: { text: m.text } })} onClick={() => { setDraft(m.text); setEditingId(m.id); }}>{i18n._({ id: "Edit", message: "Edit" })}</Button>}
                {actorIsAdult && m.scope === "household" && onSetAudience ? (
                  <Select
                    value={m.child_disclosure ?? "child_ok"}
                    onValueChange={(v) => onSetAudience(m.id, v as "child_ok" | "teen_ok" | "adult_only")}
                    options={["child_ok", "teen_ok", "adult_only"]}
                    getLabel={(v) => AUDIENCE_LABELS[v as "child_ok" | "teen_ok" | "adult_only"]}
                    disabled={audienceId === m.id}
                    aria-label={i18n._({ id: "Who may hear this", message: "Who may hear this" })}
                  />
                ) : null}
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={i18n._({ id: "Archive \"{text}\"", message: "Archive \"{text}\"", values: { text: m.text } })}
                  disabled={archivingId === m.id || editingId === m.id}
                  onClick={() => onArchive(m.id)}
                >
                  <ArchiveIcon className="h-5 w-5" aria-hidden />
                </Button>
              </div>
            )
      }
    />
  );
}

/** ROBOT-MEMORY-01: a person's rapport with a robot and the robot's own
 * facts sit under "<robot name>'s memories", one kit Section per robot, after
 * the ordinary memories. The hub only lists what canRead allows, so a group
 * here is never another person's. */
function MemoryGroups({ records, children }: { records: MemoryRecord[]; children: (rows: MemoryRecord[]) => ReactNode }) {
  const plain = records.filter((m) => !m.device_id);
  const byRobot = new Map<string, { name: string; rows: MemoryRecord[] }>();
  for (const m of records) {
    if (!m.device_id) continue;
    const group = byRobot.get(m.device_id) ?? { name: m.device_name ?? i18n._({ id: "Robot", message: "Robot" }), rows: [] };
    group.rows.push(m);
    byRobot.set(m.device_id, group);
  }
  return (
    <>
      {plain.length > 0 || byRobot.size === 0 ? children(plain) : null}
      {[...byRobot.entries()].map(([id, group]) => (
        <Section key={id} heading={`${group.name}'s memories`}>
          {children(group.rows)}
        </Section>
      ))}
    </>
  );
}

// The per-person view an adult can open for a child (session E step 5),
// alongside forget/export - both real routes (backend/src/routes/
// memory.ts's own /export, /forget) with no frontend caller anywhere
// until now. Not the schema page below for this half: the schema's
// `bind.path` is a fixed string ("/api/memory"), so it has no way to
// carry a `?person=` that changes per view, and forget/export are
// person-level actions the generic list-node interpreter has no concept
// of at all (the same "stays hand-written" call this session's Repairs
// and Conversations pages already made for a structurally identical
// reason - a real capability the generic interpreter doesn't have).
export function OtherPersonMemories({ personId, personName }: { personId: string; personName: string }) {
  const query = useQuery<MemoryRecord[]>({
    queryKey: ["memory-list", personId],
    queryFn: () => api.memories(personId),
  });
  const [confirmingForget, setConfirmingForget] = useState(false);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [archivingId, setArchivingId] = useState<string | null>(null);

  async function handleExport() {
    setBusy(true);
    setActionError(null);
    try {
      const records = await api.exportPersonMemories(personId);
      downloadJson(`${personName}-memories`, records);
    } catch (err) {
      setActionError(errorLine(err, i18n._({ id: "Could not export those memories. Check your connection and try again.", message: "Could not export those memories. Check your connection and try again." })));
    } finally {
      setBusy(false);
    }
  }

  async function handleForget() {
    setBusy(true);
    setActionError(null);
    try {
      await api.forgetPersonMemories(personId);
      setConfirmingForget(false);
      await query.refetch();
    } catch (err) {
      setActionError(errorLine(err, i18n._({ id: "Could not forget those memories. Check your connection and try again.", message: "Could not forget those memories. Check your connection and try again." })));
    } finally {
      setBusy(false);
    }
  }

  async function handleArchive(id: string) {
    setArchivingId(id);
    setActionError(null);
    try {
      await api.archiveMemory(id);
      await query.refetch();
    } catch (err) {
      setActionError(errorLine(err, i18n._({ id: "Could not archive that memory. Check your connection and try again.", message: "Could not archive that memory. Check your connection and try again." })));
    } finally {
      setArchivingId(null);
    }
  }

  async function handleEdit(id: string, text: string, hlc: string) {
    setActionError(null);
    try { await api.editMemory(id, text, hlc); await query.refetch(); }
    catch (err) { setActionError(errorLine(err, i18n._({ id: "Could not edit that memory. Check the text and try again.", message: "Could not edit that memory. Check the text and try again." }))); throw err; }
  }

  return (
    <div className="flex flex-col gap-4">
      {actionError ? <StatusCard kind="problem" title={i18n._({ id: "That did not work", message: "That did not work" })} line={actionError} /> : null}

      <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:flex-wrap">
        <div className="w-full sm:w-auto"><Button size="row" variant="secondary" onClick={handleExport} disabled={busy}>{i18n._({ id: "Export {personName}'s memories", message: "Export {personName}'s memories", values: { personName } })}</Button></div>
        <div className="w-full sm:w-auto"><Button size="row" variant="ghost" onClick={() => setConfirmingForget(true)} disabled={busy}>{i18n._({ id: "Forget everything about {personName}", message: "Forget everything about {personName}", values: { personName } })}</Button></div>
      </div>

      {confirmingForget ? (
        <DestructiveConfirm
          message={i18n._({ id: "Forget everything MaiPai remembers about {personName}?", message: "Forget everything MaiPai remembers about {personName}?", values: { personName } })}
          detail={i18n._({ id: "This cannot be undone.", message: "This cannot be undone." })}
          confirmLabel={i18n._({ id: "Yes, forget everything", message: "Yes, forget everything" })}
          busyLabel={i18n._({ id: "Forgetting…", message: "Forgetting…" })}
          busy={busy}
          onConfirm={handleForget}
          onCancel={() => setConfirmingForget(false)}
        />
      ) : null}

      <AsyncState
        data={query.data}
        error={query.isError}
        isFetching={query.isFetching}
        onRetry={() => query.refetch()}
        errorMessage={i18n._({ id: "Could not load those memories.", message: "Could not load those memories." })}
        isEmpty={(rows) => rows.length === 0}
        emptyIcon="brain"
        emptyText={i18n._({ id: "Nothing remembered about {personName} yet.", message: "Nothing remembered about {personName} yet.", values: { personName } })}
        loadingLabel={i18n._({ id: "Loading memories", message: "Loading memories" })}
      >
        {(records) => (
          <MemoryGroups records={records}>
            {(rows) => (
              <MemoryRows
                records={rows}
                selectMode={false}
                selected={new Set()}
                onToggle={() => {}}
                onArchive={handleArchive}
                onEdit={handleEdit}
                archivingId={archivingId}
                subtitle={(m) => m.category}
              />
            )}
          </MemoryGroups>
        )}
      </AsyncState>
    </div>
  );
}

// Session B step 5 first converted this to a real schema page (spec/ui/
// pages/memory.json, the generic kit/schema/ interpreter) - the same
// move People, Conversations and Users made before reverting for the
// same reason: the generic interpreter's own batch mechanism only knows
// how to loop one call per selected item (kit/schema/actions.ts's
// runAction), never a single request carrying every id. Lane 3 item 4
// (2026-09-13) needed exactly that - a real "forget selected"/"clear
// all" that costs one round trip regardless of how many memories are
// selected, per Jesse's standing batch-actions rule - so this view moved
// back to hand-written, alongside the others, and now calls the new
// `POST /api/memory/batch-forget` (backend/src/lib/memory.ts's
// `forgetByIds`) directly. `spec/ui/pages/memory.json` stays as the
// platform's own schema description of this page for a client that
// renders schema pages natively (MaiPai Go, not built yet) - the same
// divergence `chat.json` already has from assistant-ui's hand-rolled
// chat, not a leftover to clean up.
//
// One real behavior change from the schema-page version this replaces:
// a memory's scope line no longer resolves a person id to their display
// name (that needed a second bound list - the people roster - joined
// against this one by id, which the interpreter had no join mechanism
// for; inventing one for a single page is exactly the kind of ahead-of-
// need primitive docs/plans/session-b-ui.md step 5 says not to build).
// The subtitle shows the raw scope value instead.
export function OwnMemories({ filterIds, actorIsAdult, excludeIds }: { filterIds: Set<string> | null; actorIsAdult: boolean; excludeIds?: Set<string> }) {
  const queryClient = useQueryClient();
  const roster = useQuery<PersonRosterEntry[]>({ queryKey: ["people"], queryFn: () => api.people() });
  const query = useQuery<Awaited<ReturnType<typeof api.memoryPage>>>({
    queryKey: ["memory-list", ME],
    queryFn: () => api.memoryPage(),
  });
  const loaded = query.data?.records ?? [];
  const all = excludeIds ? loaded.filter((m) => !excludeIds.has(m.id)) : loaded;
  const total = (query.data?.total ?? 0) - (loaded.length - all.length);
  const records = filterIds ? all.filter((m) => filterIds.has(m.id)) : all;

  const selectMode = useSelectMode(records.map((m) => m.id));
  const [confirmingForget, setConfirmingForget] = useState<"batch" | "clear" | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [archivingId, setArchivingId] = useState<string | null>(null);
  const [audienceId, setAudienceId] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [fadedOpen, setFadedOpen] = useState(false);
  const fadedQuery = useQuery<Awaited<ReturnType<typeof api.memoryPage>>>({
    queryKey: ["memory-list", ME, "faded"],
    queryFn: () => api.memoryPage(undefined, undefined, "faded"),
    enabled: !filterIds,
  });
  const [restoringId, setRestoringId] = useState<string | null>(null);

  async function loadMore() {
    if (!query.data?.next_cursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const page = await api.memoryPage(undefined, query.data.next_cursor);
      queryClient.setQueryData(["memory-list", ME], { ...page, records: [...all, ...page.records] });
    } catch (err) {
      setActionError(errorLine(err, i18n._({ id: "Could not load more memories. Check your connection and try again.", message: "Could not load more memories. Check your connection and try again." })));
    } finally { setLoadingMore(false); }
  }

  async function handleSetAudience(id: string, value: "child_ok" | "teen_ok" | "adult_only") {
    setAudienceId(id);
    setActionError(null);
    try {
      await api.setAudience(id, value);
      await queryClient.invalidateQueries({ queryKey: ["memory-list", ME] });
    } catch (err) {
      setActionError(errorLine(err, i18n._({ id: "Could not change who may hear that memory. Check your connection and try again.", message: "Could not change who may hear that memory. Check your connection and try again." })));
    } finally {
      setAudienceId(null);
    }
  }

  function leaveSelectMode() {
    selectMode.exit();
    setConfirmingForget(null);
  }

  async function forgetIds(ids: string[]) {
    setBusy(true);
    setActionError(null);
    try {
      const { outcomes } = await api.batchForgetMemories(ids);
      // Partial success is reported, never swallowed (docs/UI.md > Batch
      // actions): one refused (a pinned or entity record, say) has to
      // say so, or a parent is left thinking everything selected is gone.
      const refused = outcomes.filter((o) => !o.deleted);
      if (refused.length > 0) {
        setActionError(i18n._({ id: "{count} of {total} could not be forgotten: {reason}", message: "{count} of {total} could not be forgotten: {reason}", values: { count: refused.length, total: ids.length, reason: refused[0]?.reason ?? i18n._({ id: "not allowed", message: "not allowed" }) } }));
      }
      leaveSelectMode();
      await queryClient.invalidateQueries({ queryKey: ["memory-list", ME] });
    } catch (err) {
      setActionError(errorLine(err, i18n._({ id: "Could not forget those memories. Check your connection and try again.", message: "Could not forget those memories. Check your connection and try again." })));
    } finally {
      setBusy(false);
    }
  }

  async function handleArchive(id: string) {
    setArchivingId(id);
    setActionError(null);
    try {
      await api.archiveMemory(id);
      await queryClient.invalidateQueries({ queryKey: ["memory-list", ME] });
    } catch (err) {
      setActionError(errorLine(err, i18n._({ id: "Could not archive that memory. Check your connection and try again.", message: "Could not archive that memory. Check your connection and try again." })));
    } finally {
      setArchivingId(null);
    }
  }

  async function handleEdit(id: string, text: string, hlc: string) {
    setActionError(null);
    try { await api.editMemory(id, text, hlc); await query.refetch(); }
    catch (err) { setActionError(errorLine(err, i18n._({ id: "Could not edit that memory. Check the text and try again.", message: "Could not edit that memory. Check the text and try again." }))); throw err; }
  }

  async function handleRestore(id: string) {
    setRestoringId(id);
    setActionError(null);
    try {
      await api.restoreMemory(id);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["memory-list", ME] }),
        queryClient.invalidateQueries({ queryKey: ["memory-list", ME, "faded"] }),
      ]);
    } catch (err) {
      setActionError(errorLine(err, i18n._({ id: "Could not restore that memory. Check your connection and try again.", message: "Could not restore that memory. Check your connection and try again." })));
    } finally { setRestoringId(null); }
  }

  return (
    <div className="flex flex-col gap-4">
      {!filterIds ? <MemoryReview /> : null}
      {actionError ? <StatusCard kind="problem" title={i18n._({ id: "That did not work", message: "That did not work" })} line={actionError} /> : null}
      <p>{i18n._({ id: "Showing {shown} of {total} memories", message: "Showing {shown} of {total} memories", values: { shown: all.length, total } })}{all.some((m) => (m as MemoryRecord & { ending?: boolean }).ending) ? ` · ${i18n._({ id: "Ending", message: "Ending" })}` : ""}</p>

      {!filterIds ? (
        <div className="flex flex-wrap items-center gap-2">
          {selectMode.active ? (
            <BatchBar count={selectMode.count} onExit={leaveSelectMode}>
              <Button variant="destructive" disabled={selectMode.count === 0} onClick={() => setConfirmingForget("batch")}>
                {i18n._({ id: "Forget selected", message: "Forget selected" })}
              </Button>
            </BatchBar>
          ) : (
            <SelectModeToggle label={i18n._({ id: "Select memories", message: "Select memories" })} onClick={selectMode.enter} />
          )}
          {!selectMode.active ? (
            <Button size="row" variant="ghost" disabled={all.length === 0} onClick={() => setConfirmingForget("clear")}>
              {i18n._({ id: "Clear all", message: "Clear all" })}
            </Button>
          ) : null}
        </div>
      ) : null}

      {confirmingForget === "batch" ? (
        <DestructiveConfirm
          message={i18n._({ id: "{count, plural, one {Forget # memory? This cannot be undone.} other {Forget # memories? This cannot be undone.}}", message: "{count, plural, one {Forget # memory? This cannot be undone.} other {Forget # memories? This cannot be undone.}}", values: { count: selectMode.count } })}
          confirmLabel={i18n._({ id: "Yes, forget {count}", message: "Yes, forget {count}", values: { count: selectMode.count } })}
          busyLabel={i18n._({ id: "Forgetting…", message: "Forgetting…" })}
          busy={busy}
          onConfirm={() => forgetIds([...selectMode.selected])}
          onCancel={() => setConfirmingForget(null)}
          cancelLabel={i18n._({ id: "Keep them", message: "Keep them" })}
        />
      ) : null}

      {confirmingForget === "clear" ? (
        <DestructiveConfirm
          message={i18n._({ id: "Forget all {total} memories, including those not loaded yet? This cannot be undone.", message: "Forget all {total} memories, including those not loaded yet? This cannot be undone.", values: { total: query.data?.total ?? all.length } })}
          confirmLabel={i18n._({ id: "Yes, forget all {total}", message: "Yes, forget all {total}", values: { total: query.data?.total ?? all.length } })}
          busyLabel={i18n._({ id: "Forgetting…", message: "Forgetting…" })}
          busy={busy}
          onConfirm={async () => {
            setBusy(true); setActionError(null);
            try {
              const { outcomes } = await api.forgetAllVisibleMemories();
              const refused = outcomes.filter((o) => !o.deleted);
              if (refused.length) setActionError(i18n._({ id: "{count} memories could not be forgotten: {reason}", message: "{count} memories could not be forgotten: {reason}", values: { count: refused.length, reason: refused[0]?.reason ?? "not allowed" } }));
              setConfirmingForget(null); await queryClient.invalidateQueries({ queryKey: ["memory-list", ME] });
            } catch (err) { setActionError(errorLine(err, i18n._({ id: "Could not forget those memories. Check your connection and try again.", message: "Could not forget those memories. Check your connection and try again." }))); }
            finally { setBusy(false); }
          }}
          onCancel={() => setConfirmingForget(null)}
          cancelLabel={i18n._({ id: "Keep them", message: "Keep them" })}
        />
      ) : null}

      <AsyncState
        data={all}
        error={query.isError}
        isFetching={query.isFetching}
        onRetry={() => query.refetch()}
        errorMessage={i18n._({ id: "Could not load your memories.", message: "Could not load your memories." })}
        isEmpty={() => records.length === 0}
        emptyIcon="brain"
        emptyText={i18n._({ id: "Nothing remembered yet.", message: "Nothing remembered yet." })}
        loadingLabel={i18n._({ id: "Loading memories", message: "Loading memories" })}
      >
        {() => (
          <MemoryGroups records={records}>
            {(rows) => (
              <MemoryRows
                records={rows}
                selectMode={selectMode.active}
                selected={selectMode.selected}
                onToggle={selectMode.toggle}
                onArchive={handleArchive}
                onEdit={handleEdit}
                archivingId={archivingId}
                actorIsAdult={actorIsAdult}
                audienceId={audienceId}
                onSetAudience={handleSetAudience}
                people={roster.data ?? []}
              />
            )}
          </MemoryGroups>
        )}
      </AsyncState>
      {query.data?.next_cursor ? <Button variant="secondary" disabled={loadingMore} onClick={loadMore}>{loadingMore ? i18n._({ id: "Loading…", message: "Loading…" }) : i18n._({ id: "Load more", message: "Load more" })}</Button> : null}
      {!filterIds ? (
        <section>
          <Button variant="ghost" aria-expanded={fadedOpen} onClick={() => setFadedOpen((open) => !open)}>
            {i18n._({ id: "Faded ({count})", message: "Faded ({count})", values: { count: fadedQuery.data?.total ?? 0 } })}
          </Button>
          {fadedOpen ? (
            <div className="flex flex-col gap-3">
              {fadedQuery.isLoading ? <p>{i18n._({ id: "Loading faded memories…", message: "Loading faded memories…" })}</p> : null}
              {fadedQuery.isError ? <p>{i18n._({ id: "Could not load faded memories. Check your connection and try again.", message: "Could not load faded memories. Check your connection and try again." })}</p> : null}
              {(fadedQuery.data?.records ?? []).map((memory) => (
                <div key={memory.id} className="flex flex-wrap items-center justify-between gap-2">
                  <p>{memory.text}</p>
                  <Button size="row" variant="secondary" disabled={restoringId === memory.id} onClick={() => handleRestore(memory.id)}>
                    {i18n._({ id: "Restore \"{text}\"", message: "Restore \"{text}\"", values: { text: memory.text } })}
                  </Button>
                </div>
              ))}
              {fadedQuery.data?.records.length === 0 ? <p>{i18n._({ id: "No faded memories.", message: "No faded memories." })}</p> : null}
            </div>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
