// One plain sidebar list (decisions 19, 23, 24, 25): each row leads with one small kind icon and shows its title only (PREP-46: no preview, no project line),
// waiting rows pin under "Needs you", sub-sessions nest under their parent and a child that needs you lifts the parent. Pure, so the rules are tested without a page.
import { i18n } from "@lingui/core";
import type { ThreadListRowInfo } from "@maipai/ui/src/elements/thread-list.aui";
import type { CodeSession } from "@/apps/code/codeApi";
import { waitsOnOwner } from "@/apps/code/codeList";
import { whereWords } from "@/apps/code/SessionRow";
import { computerOf, type CodeComputer } from "@/apps/code/codeComputers";
import { workerIconOfKind } from "@/shell/composer/workerIcons";

export type RowKind = "chat" | "code" | "picture" | "video" | "song" | "voice";
/** The kit icon for the kind of the last activity. */
export const KIND_ICON: Record<RowKind, string> = { chat: "message-circle", code: "code", picture: "image", video: "film", song: "music-2", voice: "mic" };

/** The hub's last-activity kind, in the words it may use, as a row kind; anything else is a plain chat. */
export function kindFromHub(value: string | null | undefined): SidebarThread["lastKind"] {
  const v = (value ?? "").toLowerCase();
  if (v === "picture" || v === "image" || v === "images") return "picture";
  if (v === "video" || v === "film") return "video";
  if (v === "song" || v === "music" || v === "audio_song") return "song";
  if (v === "voice" || v === "speech" || v === "audio") return "voice";
  return undefined;
}

export interface SidebarThread {
  id: string;
  codingSessionId?: string | null;
  /** The chat project (folder) it sits in, when any. */
  projectName?: string | null;
  /** The kind of the last activity when the hub says; a plain chat otherwise. */
  lastKind?: Exclude<RowKind, "code" | "chat"> | undefined;
  companion?: { name: string; src?: string | undefined } | undefined;
}

/** "11m", "2h", "3d": how long a row has waited. */
export function compactWaited(since: string, now: Date = new Date()): string {
  const minutes = Math.max(0, Math.floor((now.getTime() - Date.parse(since)) / 60_000));
  if (minutes < 1) return i18n._({ id: "now", message: "now" });
  if (minutes < 60) return i18n._({ id: "{n}m", message: "{n}m", values: { n: minutes } });
  if (minutes < 1440) return i18n._({ id: "{n}h", message: "{n}h", values: { n: Math.floor(minutes / 60) } });
  return i18n._({ id: "{n}d", message: "{n}d", values: { n: Math.floor(minutes / 1440) } });
}

const running = (s: CodeSession) => s.state === "working" || s.state === "starting" || s.state === "queued";
const failed = (s: CodeSession) => s.state === "failed" || s.state === "blocked";

export function buildSidebarRows({ threads, sessions, codingOn, computers, now = new Date() }: { threads: readonly SidebarThread[]; sessions: readonly CodeSession[]; codingOn: boolean; computers?: readonly CodeComputer[] | undefined; now?: Date }): Record<string, ThreadListRowInfo> {
  const out: Record<string, ThreadListRowInfo> = {};
  const byId = new Map(sessions.map((s) => [s.id, s] as const));
  const threadOf = new Map<string, string>();
  if (codingOn) for (const t of threads) if (t.codingSessionId && byId.has(t.codingSessionId)) threadOf.set(t.codingSessionId, t.id);
  const kids = new Map<string, CodeSession[]>();
  if (codingOn) for (const s of sessions) if (s.parent_session_id && !s.archived_at && threadOf.has(s.parent_session_id) && threadOf.has(s.id)) kids.set(s.parent_session_id, [...(kids.get(s.parent_session_id) ?? []), s]);
  // The helper count takes every live session under a row, whether or not it has a chat of its own.
  const under = new Map<string, CodeSession[]>();
  if (codingOn) for (const s of sessions) if (s.parent_session_id && !s.archived_at) under.set(s.parent_session_id, [...(under.get(s.parent_session_id) ?? []), s]);
  for (const t of threads) {
    const s = codingOn && t.codingSessionId ? byId.get(t.codingSessionId) : undefined;
    if (!s) {
      const kind: RowKind = t.lastKind ?? "chat";
      // The author chip shows only when a row's turns have more than one author kind; the hub does not report that yet, so no row carries it.
      out[t.id] = { icon: KIND_ICON[kind] };
      continue;
    }
    const helpers = kids.get(s.id) ?? [];
    const working = under.get(s.id) ?? [];
    const waitingKids = helpers.filter(waitsOnOwner);
    const own = waitsOnOwner(s);
    const lifted = own || waitingKids.length > 0;
    const parentThread = s.parent_session_id ? threadOf.get(s.parent_session_id) : undefined;
    const nested = parentThread !== undefined && kids.get(s.parent_session_id!)?.some((k) => k.id === s.id) === true;
    // The time waited is the one short fact beside a needs-you row: the longest wait among the session and its waiting helpers.
    const since = [s, ...waitingKids].filter(waitsOnOwner).map((x) => x.last_activity_at).sort((a, b) => Date.parse(a) - Date.parse(b))[0];
    const computer = computerOf(s.environment_id, computers);
    out[t.id] = {
      icon: workerIconOfKind(s.agent_kind),
      ...(computer ? { line: computer.name } : {}),
      ...(working.length ? { helpers: { count: working.length, running: working.some(running) } } : {}),
      ...(running(s) ? { running: true } : {}),
      ...(lifted ? { badge: "needs_you" as const } : failed(s) ? { badge: "failed" as const } : s.state === "done" ? { badge: "done" as const } : {}),
      ...(lifted && since ? { waited: compactWaited(since, now) } : {}),
      ...(lifted && !nested ? { attention: true } : {}),
      ...(nested && parentThread ? { parentId: parentThread } : {}),
    };
  }
  // Labeled sections of the one list, only when it holds both kinds; otherwise the day groups stay.
  const coding = new Set(threadOf.values());
  if (coding.size > 0 && coding.size < threads.length) {
    const chats = { label: i18n._({ id: "Chats", message: "Chats" }), icon: KIND_ICON.chat, order: 0 };
    const code = { label: i18n._({ id: "Coding", message: "Coding" }), icon: KIND_ICON.code, order: 1 };
    for (const [id, row] of Object.entries(out)) row.section = coding.has(id) ? code : chats;
  }
  return out;
}

export type RowState = "needs_you" | "working" | "failed" | "done" | "idle";
export interface RowFacet { kind: RowKind; project: string | null; state: RowState; parentId: string | null; computer?: { environmentId: string; name: string } }
export interface RowFilter { kind?: RowKind; project?: string; state?: RowState; computer?: string }

/** What the filter menu narrows on, per thread: kind, project, state, computer. A child's facets are its own; it also shows when its parent does. */
export function rowFacets({ threads, sessions, codingOn, computers }: { threads: readonly SidebarThread[]; sessions: readonly CodeSession[]; codingOn: boolean; computers?: readonly CodeComputer[] | undefined }): Record<string, RowFacet> {
  const rows = buildSidebarRows({ threads, sessions, codingOn, computers });
  const byId = new Map(sessions.map((s) => [s.id, s] as const));
  const out: Record<string, RowFacet> = {};
  for (const t of threads) {
    const s = codingOn && t.codingSessionId ? byId.get(t.codingSessionId) : undefined;
    const info = rows[t.id];
    if (!s) { out[t.id] = { kind: t.lastKind ?? "chat", project: codingOn ? t.projectName ?? null : null, state: "idle", parentId: null }; continue; }
    const state: RowState = info?.badge === "needs_you" ? "needs_you" : failed(s) ? "failed" : running(s) ? "working" : s.state === "done" ? "done" : "idle";
    const computer = computerOf(s.environment_id, computers);
    out[t.id] = { kind: "code", project: whereWords(s.repo) || null, state, parentId: info?.parentId ?? null, ...(computer ? { computer } : {}) };
  }
  return out;
}

/** The thread ids a filter keeps. A nested child follows its parent: shown when either one matches. */
export function visibleThreadIds(facets: Record<string, RowFacet>, filter: RowFilter): Set<string> {
  const match = (f: RowFacet) => (!filter.kind || f.kind === filter.kind) && (!filter.project || f.project === filter.project) && (!filter.state || f.state === filter.state) && (!filter.computer || f.computer?.environmentId === filter.computer);
  const keep = new Set<string>();
  for (const [id, f] of Object.entries(facets)) if (match(f)) { keep.add(id); if (f.parentId) keep.add(f.parentId); }
  for (const [id, f] of Object.entries(facets)) if (f.parentId && keep.has(f.parentId)) keep.add(id);
  return keep;
}

const kindWords = (): Record<RowKind, string> => ({
  chat: i18n._({ id: "Chat", message: "Chat" }), code: i18n._({ id: "Code", message: "Code" }), picture: i18n._({ id: "Pictures", message: "Pictures" }),
  video: i18n._({ id: "Videos", message: "Videos" }), song: i18n._({ id: "Songs", message: "Songs" }), voice: i18n._({ id: "Voice", message: "Voice" }),
});
const stateWords = (): Record<Exclude<RowState, "idle">, string> => ({
  needs_you: i18n._({ id: "Needs you", message: "Needs you" }), working: i18n._({ id: "Working", message: "Working" }),
  failed: i18n._({ id: "Failed", message: "Failed" }), done: i18n._({ id: "Done", message: "Done" }),
});

/** The filter menu's groups (kind, computer, project, state), listing only what the conversations actually have. */
export function filterGroups(facets: Record<string, RowFacet>, filter: RowFilter): { id: string; label: string; value: string | undefined; options: { value: string; label: string }[] }[] {
  const all = Object.values(facets);
  const kinds = (Object.keys(kindWords()) as RowKind[]).filter((k) => all.some((f) => f.kind === k));
  const projects = [...new Set(all.flatMap((f) => (f.project ? [f.project] : [])))].sort();
  const states = (Object.keys(stateWords()) as Exclude<RowState, "idle">[]).filter((s) => all.some((f) => f.state === s));
  const computers = [...new Map(all.flatMap((f) => (f.computer ? [[f.computer.environmentId, f.computer.name] as const] : []))).entries()].sort((a, b) => a[1].localeCompare(b[1]));
  return [
    { id: "kind", label: i18n._({ id: "Kind", message: "Kind" }), value: filter.kind, options: kinds.map((k) => ({ value: k, label: kindWords()[k] })) },
    { id: "computer", label: i18n._({ id: "Computer", message: "Computer" }), value: filter.computer, options: computers.map(([value, label]) => ({ value, label })) },
    { id: "project", label: i18n._({ id: "Project", message: "Project" }), value: filter.project, options: projects.map((p) => ({ value: p, label: p })) },
    { id: "state", label: i18n._({ id: "State", message: "State" }), value: filter.state, options: states.map((s) => ({ value: s, label: stateWords()[s] })) },
  ];
}

export function changeFilter(filter: RowFilter, groupId: string, value: string | undefined): RowFilter {
  const next: Record<string, string> = { ...filter };
  if (value === undefined) delete next[groupId]; else next[groupId] = value;
  return next as RowFilter;
}
