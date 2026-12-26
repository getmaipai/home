// One plain sidebar list (decisions 19, 23, 24, 25): each row leads with one small kind icon, line two says where and what now (or the last line said),
// waiting rows pin under "Needs you", sub-sessions nest under their parent and a child that needs you lifts the parent. Pure, so the rules are tested without a page.
import { i18n } from "@lingui/core";
import type { ThreadListRowInfo } from "@maipai/ui/src/elements/thread-list.aui";
import type { CodeSession } from "@/apps/code/codeApi";
import { waitsOnOwner } from "@/apps/code/codeList";
import { whereWords } from "@/apps/code/SessionRow";
import { stateWord } from "@/apps/code/codeTranscript";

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
  /** The last line said in the conversation (the hub's read-time preview). */
  preview?: string | null;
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

const agentName = (kind: CodeSession["agent_kind"]): string => ({
  local: i18n._({ id: "Local", message: "Local" }),
  codex: i18n._({ id: "Codex", message: "Codex" }),
  claude_code: i18n._({ id: "Claude Code", message: "Claude Code" }),
  claude_helper: i18n._({ id: "Claude Code helper", message: "Claude Code helper" }),
})[kind ?? "local"];

const running = (s: CodeSession) => s.state === "working" || s.state === "starting" || s.state === "queued";
const failed = (s: CodeSession) => s.state === "failed" || s.state === "blocked";

/** What the session is doing now, in a few plain words. */
function activity(s: CodeSession): string {
  if (s.state === "needs_you") return s.waiting_reason ?? i18n._({ id: "needs you", message: "needs you" });
  if (failed(s)) return s.failure ?? stateWord(s.state);
  if (s.state === "working") return i18n._({ id: "working", message: "working" });
  if (s.state === "starting") return i18n._({ id: "starting", message: "starting" });
  if (s.state === "queued") return i18n._({ id: "waiting its turn", message: "waiting its turn" });
  if (s.changes.files > 0) return i18n._({ id: "{count, plural, one {# file changed} other {# files changed}}", message: "{count, plural, one {# file changed} other {# files changed}}", values: { count: s.changes.files } });
  return stateWord(s.state);
}

const join = (...parts: (string | null | undefined | false)[]): string => parts.filter((p): p is string => Boolean(p)).join(" · ");

export function buildSidebarRows({ threads, sessions, codingOn, now = new Date() }: { threads: readonly SidebarThread[]; sessions: readonly CodeSession[]; codingOn: boolean; now?: Date }): Record<string, ThreadListRowInfo> {
  const out: Record<string, ThreadListRowInfo> = {};
  const byId = new Map(sessions.map((s) => [s.id, s] as const));
  const threadOf = new Map<string, string>();
  if (codingOn) for (const t of threads) if (t.codingSessionId && byId.has(t.codingSessionId)) threadOf.set(t.codingSessionId, t.id);
  const kids = new Map<string, CodeSession[]>();
  if (codingOn) for (const s of sessions) if (s.parent_session_id && !s.archived_at && threadOf.has(s.parent_session_id) && threadOf.has(s.id)) kids.set(s.parent_session_id, [...(kids.get(s.parent_session_id) ?? []), s]);
  for (const t of threads) {
    const s = codingOn && t.codingSessionId ? byId.get(t.codingSessionId) : undefined;
    const avatar = t.companion ? { ...(t.companion.src ? { src: t.companion.src } : {}), initial: t.companion.name.trim().charAt(0).toUpperCase() || "?" } : undefined;
    if (!s) {
      const kind: RowKind = t.lastKind ?? "chat";
      const line = join(codingOn && t.projectName, t.preview);
      out[t.id] = { icon: KIND_ICON[kind], ...(line ? { line } : {}), ...(avatar ? { lineAvatar: avatar } : {}) };
      continue;
    }
    const helpers = kids.get(s.id) ?? [];
    const waitingKids = helpers.filter(waitsOnOwner);
    const own = waitsOnOwner(s);
    const lifted = own || waitingKids.length > 0;
    const parentThread = s.parent_session_id ? threadOf.get(s.parent_session_id) : undefined;
    const nested = parentThread !== undefined && kids.get(s.parent_session_id!)?.some((k) => k.id === s.id) === true;
    const waitSince = [...(own ? [s] : []), ...waitingKids].map((w) => w.last_activity_at).sort()[0];
    const helpersWord = helpers.length > 0 ? i18n._({ id: "{count, plural, one {# helper} other {# helpers}}", message: "{count, plural, one {# helper} other {# helpers}}", values: { count: helpers.length } }) : "";
    // A child names its worker; a parent says where and who works, then counts its helpers; a finished or waiting one just says what happened.
    const line = nested
      ? join(agentName(s.agent_kind), activity(s))
      : own || failed(s) || s.state === "done" || s.state === "idle"
        ? join(whereWords(s.repo), activity(s), helpersWord)
        : join(whereWords(s.repo), [`${agentName(s.agent_kind)} ${activity(s)}`, helpersWord].filter(Boolean).join(", "));
    out[t.id] = {
      icon: KIND_ICON.code,
      line,
      ...(running(s) ? { running: true } : {}),
      ...(lifted ? { badge: "needs_you" as const } : failed(s) ? { badge: "failed" as const } : {}),
      ...(lifted && !nested ? { attention: true } : {}),
      ...(lifted && waitSince ? { waited: compactWaited(waitSince, now) } : {}),
      ...(nested && parentThread ? { parentId: parentThread } : {}),
    };
  }
  return out;
}

export type RowState = "needs_you" | "working" | "failed" | "done" | "idle";
export interface RowFacet { kind: RowKind; project: string | null; state: RowState; parentId: string | null }
export interface RowFilter { kind?: RowKind; project?: string; state?: RowState }

/** What the filter menu narrows on, per thread: kind, project, state. A child's facets are its own; it also shows when its parent does. */
export function rowFacets({ threads, sessions, codingOn }: { threads: readonly SidebarThread[]; sessions: readonly CodeSession[]; codingOn: boolean }): Record<string, RowFacet> {
  const rows = buildSidebarRows({ threads, sessions, codingOn });
  const byId = new Map(sessions.map((s) => [s.id, s] as const));
  const out: Record<string, RowFacet> = {};
  for (const t of threads) {
    const s = codingOn && t.codingSessionId ? byId.get(t.codingSessionId) : undefined;
    const info = rows[t.id];
    if (!s) { out[t.id] = { kind: t.lastKind ?? "chat", project: codingOn ? t.projectName ?? null : null, state: "idle", parentId: null }; continue; }
    const state: RowState = info?.badge === "needs_you" ? "needs_you" : failed(s) ? "failed" : running(s) ? "working" : s.state === "done" ? "done" : "idle";
    out[t.id] = { kind: "code", project: whereWords(s.repo) || null, state, parentId: info?.parentId ?? null };
  }
  return out;
}

/** The thread ids a filter keeps. A nested child follows its parent: shown when either one matches. */
export function visibleThreadIds(facets: Record<string, RowFacet>, filter: RowFilter): Set<string> {
  const match = (f: RowFacet) => (!filter.kind || f.kind === filter.kind) && (!filter.project || f.project === filter.project) && (!filter.state || f.state === filter.state);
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

/** The filter menu's groups (kind, project, state), listing only what the conversations actually have. */
export function filterGroups(facets: Record<string, RowFacet>, filter: RowFilter): { id: string; label: string; value: string | undefined; options: { value: string; label: string }[] }[] {
  const all = Object.values(facets);
  const kinds = (Object.keys(kindWords()) as RowKind[]).filter((k) => all.some((f) => f.kind === k));
  const projects = [...new Set(all.flatMap((f) => (f.project ? [f.project] : [])))].sort();
  const states = (Object.keys(stateWords()) as Exclude<RowState, "idle">[]).filter((s) => all.some((f) => f.state === s));
  return [
    { id: "kind", label: i18n._({ id: "Kind", message: "Kind" }), value: filter.kind, options: kinds.map((k) => ({ value: k, label: kindWords()[k] })) },
    { id: "project", label: i18n._({ id: "Project", message: "Project" }), value: filter.project, options: projects.map((p) => ({ value: p, label: p })) },
    { id: "state", label: i18n._({ id: "State", message: "State" }), value: filter.state, options: states.map((s) => ({ value: s, label: stateWords()[s] })) },
  ];
}

export function changeFilter(filter: RowFilter, groupId: string, value: string | undefined): RowFilter {
  const next: Record<string, string> = { ...filter };
  if (value === undefined) delete next[groupId]; else next[groupId] = value;
  return next as RowFilter;
}
