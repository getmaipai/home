// One plain sidebar list (decisions 19, 23, 24, 25): each row leads with one small kind icon, line two says where and what now (or the last line said),
// waiting rows pin under "Needs you", sub-sessions nest under their parent and a child that needs you lifts the parent. Pure, so the rules are tested without a page.
import { i18n } from "@lingui/core";
import type { ThreadListRowInfo } from "@maipai/ui/src/elements/thread-list.aui";
import type { CodeSession } from "@/apps/code/codeApi";
import { waitsOnOwner } from "@/apps/code/codeList";
import { whereWords } from "@/apps/code/SessionRow";
import { stateWord } from "@/apps/code/codeTranscript";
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
  /** The row's title, so line two never repeats it. */
  title?: string | null;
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

const running = (s: CodeSession) => s.state === "working" || s.state === "starting" || s.state === "queued";
const failed = (s: CodeSession) => s.state === "failed" || s.state === "blocked";

/** The one fact on line two of a coding row, at most four words A row that needs you leaves the word to its tag (the question lives in the chat); who works shows as the icon, not words. */
function rowLine(s: CodeSession, helpers: number): string {
  if (failed(s)) return stateWord(s.state);
  if (running(s)) return helpers > 0 ? i18n._({ id: "{count, plural, one {# helper working} other {# helpers working}}", message: "{count, plural, one {# helper working} other {# helpers working}}", values: { count: helpers } }) : stateWord(s.state);
  if (s.changes.files > 0) return i18n._({ id: "{count, plural, one {# file changed} other {# files changed}}", message: "{count, plural, one {# file changed} other {# files changed}}", values: { count: s.changes.files } });
  return stateWord(s.state);
}

/** Line two never repeats the title: the line equal to the title (ignoring case and end punctuation) is empty, and a line that starts with the title and then punctuation keeps only what follows. */
export function withoutTitle(line: string | null | undefined, title: string | null | undefined): string {
  const text = (line ?? "").trim();
  const head = (title ?? "").trim().replace(/[\s.!?:;,\-–—]+$/u, "");
  if (!text || !head) return text;
  const lower = text.toLowerCase();
  if (!lower.startsWith(head.toLowerCase())) return text;
  const rest = text.slice(head.length);
  if (/^[\s.!?:;,\-–—]*$/u.test(rest)) return "";
  if (!/^\s*[:;,\-–—.]/u.test(rest) && !/^[.!?]/u.test(rest)) return text;
  const tail = rest.replace(/^[\s.!?:;,\-–—]+/u, "");
  return tail.charAt(0).toUpperCase() + tail.slice(1);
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
    if (!s) {
      const kind: RowKind = t.lastKind ?? "chat";
      const line = join(codingOn && t.projectName, withoutTitle(t.preview, t.title));
      // The author chip shows only when a row's turns have more than one author kind; the hub does not report that yet, so no row carries it.
      out[t.id] = { icon: KIND_ICON[kind], ...(line ? { line } : {}) };
      continue;
    }
    const helpers = kids.get(s.id) ?? [];
    const waitingKids = helpers.filter(waitsOnOwner);
    const own = waitsOnOwner(s);
    const lifted = own || waitingKids.length > 0;
    const parentThread = s.parent_session_id ? threadOf.get(s.parent_session_id) : undefined;
    const nested = parentThread !== undefined && kids.get(s.parent_session_id!)?.some((k) => k.id === s.id) === true;
    // A row that needs you says so once, in its tag. Its line is the short ask (what the agent wants, never the word "Needs you"), else the last thing said, else nothing.
    const ask = withoutTitle([s, ...waitingKids].find((x) => waitsOnOwner(x) && x.waiting_reason?.trim())?.waiting_reason, t.title);
    const said = withoutTitle(t.preview, t.title);
    // Nothing useful left after the title is stripped: the file-count fact, else "Paused" (it waits on you); never the word "Needs you" twice.
    const waitFact = s.changes.files > 0 ? rowLine({ ...s, state: "idle" }, 0) : stateWord("paused");
    const activity = withoutTitle(rowLine(s, helpers.length), t.title) || rowLine(s, helpers.length);
    // Both branches lead with the project, then the one short fact; a nested helper sits under its parent, so the project would only repeat.
    // A row that needs you names the chat project it sits in; other rows may fall back to the session's own folder name.
    const project = !nested && (lifted ? t.projectName : whereWords(s.repo) || t.projectName);
    const line = lifted ? join(project, ask || said || waitFact) : join(project, activity);
    // The time waited is the one short fact beside a needs-you row: the longest wait among the session and its waiting helpers.
    const since = [s, ...waitingKids].filter(waitsOnOwner).map((x) => x.last_activity_at).sort((a, b) => Date.parse(a) - Date.parse(b))[0];
    out[t.id] = {
      icon: workerIconOfKind(s.agent_kind),
      ...(line ? { line } : {}),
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
