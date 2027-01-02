// Sidebar rows: one plain list, each row a kind icon and the title only, nesting for sub-sessions.
import { describe, expect, test } from "bun:test";
import { buildSidebarRows, compactWaited, type SidebarThread } from "./sidebarRows";
import type { CodeSession } from "@/apps/code/codeApi";

const now = new Date("2026-12-25T12:00:00Z");
const ago = (m: number) => new Date(now.getTime() - m * 60_000).toISOString();
const session = (id: string, over: Partial<CodeSession> = {}): CodeSession => ({ id, title: id, repo: { kind: "hub_folder", path: "projects/clover-site", base_branch: "main", work_branch: "w" }, mode: "ask", state: "idle", changes: { files: 0, additions: 0, deletions: 0 }, last_activity_at: ago(5), agent_kind: "local", ...over });
// Tests still hand the builder a title and a last line said, to show neither reaches a row.
const thread = (id: string, over: Partial<SidebarThread> & { title?: string; preview?: string } = {}): SidebarThread => ({ id, ...over });

describe("compactWaited", () => {
  test("minutes, hours and days", () => {
    expect(compactWaited(ago(11), now)).toBe("11m");
    expect(compactWaited(ago(150), now)).toBe("2h");
    expect(compactWaited(ago(3000), now)).toBe("2d");
    expect(compactWaited(ago(0), now)).toBe("now");
  });
});

describe("plain chats", () => {
  test("a chat leads with the chat icon and shows no last line said", () => {
    const rows = buildSidebarRows({ threads: [thread("t1", { preview: "What is a good name for the cat?" })], sessions: [], codingOn: false, now });
    expect(rows.t1).toEqual({ icon: "message-circle" });
  });
  test("a kind from the last activity picks the icon", () => {
    const kinds = { picture: "image", video: "film", song: "music-2", voice: "mic" } as const;
    for (const [kind, icon] of Object.entries(kinds)) expect(buildSidebarRows({ threads: [thread("t", { lastKind: kind as keyof typeof kinds })], sessions: [], codingOn: true, now }).t?.icon).toBe(icon);
  });
  test("a chat in a project shows no project line", () => {
    const on = buildSidebarRows({ threads: [thread("t", { preview: "Hello", projectName: "Trip" })], sessions: [], codingOn: true, now });
    expect(on.t?.line).toBeUndefined();
  });
  test("a plain chat never carries the author chip: one author kind, nothing to tell apart", () => {
    const rows = buildSidebarRows({ threads: [thread("t", { preview: "Hi", companion: { name: "Iris", src: "/i.png" } }), thread("u", { preview: "Hi", companion: { name: "Nova" } })], sessions: [], codingOn: true, now });
    expect(rows.t?.lineAvatar).toBeUndefined();
    expect(rows.u?.lineAvatar).toBeUndefined();
  });
  test("a coding row carries no author chip either (one author kind per row until the hub reports mixed turns)", () => {
    const rows = buildSidebarRows({ threads: [thread("t", { codingSessionId: "s1", companion: { name: "Iris", src: "/i.png" } })], sessions: [session("s1")], codingOn: true, now });
    expect(rows.t?.lineAvatar).toBeUndefined();
  });
});

describe("a row has no line two, whatever was said or asked", () => {
  const title = "Redo the gallery page";
  test("an ask that starts with the title shows no line", () => {
    const rows = buildSidebarRows({ threads: [thread("t", { title, codingSessionId: "s1" })], sessions: [session("s1", { state: "needs_you", waiting_reason: `${title}: faster images, a grid, and a dark theme.` })], codingOn: true, now });
    expect(rows.t?.line).toBeUndefined();
  });
  test("a last line that is only the title shows no line", () => {
    const rows = buildSidebarRows({ threads: [thread("t", { title, codingSessionId: "s1", preview: title })], sessions: [session("s1", { state: "needs_you" })], codingOn: true, now });
    expect(rows.t?.line).toBeUndefined();
    const withFiles = buildSidebarRows({ threads: [thread("t", { title, codingSessionId: "s1", preview: `${title}.` })], sessions: [session("s1", { state: "needs_you", changes: { files: 2, additions: 1, deletions: 0 } })], codingOn: true, now });
    expect(withFiles.t?.line).toBeUndefined();
  });
  test("a line that only shares words with the title is not shown either", () => {
    const rows = buildSidebarRows({ threads: [thread("t", { title, codingSessionId: "s1" })], sessions: [session("s1", { state: "needs_you", waiting_reason: "Redo the gallery pages too?" })], codingOn: true, now });
    expect(rows.t?.line).toBeUndefined();
  });
  test("a chat whose last line is its own title (with a question mark) shows no second line", () => {
    const rows = buildSidebarRows({ threads: [thread("t", { title: "Why is the sky blue", preview: "Why is the sky blue?" })], sessions: [], codingOn: false, now });
    expect(rows.t?.line).toBeUndefined();
  });
  test("a plain chat with its title repeated shows no line", () => {
    const rows = buildSidebarRows({ threads: [thread("t", { title: "Dishwasher research", preview: "Dishwasher research - which is quietest?" })], sessions: [], codingOn: false, now });
    expect(rows.t?.line).toBeUndefined();
  });
});

describe("coding off", () => {
  test("never a code icon, a project or a coding word, even when the thread carries a session", () => {
    const rows = buildSidebarRows({ threads: [thread("t", { codingSessionId: "s1", preview: "Fix the footer", projectName: "clover-site" })], sessions: [session("s1", { state: "needs_you", waiting_reason: "Install a package?" })], codingOn: false, now });
    expect(rows.t).toEqual({ icon: "message-circle" });
  });
});

describe("coding rows", () => {
  test("a row that needs you says it once, in the tag: it has no line", () => {
    const rows = buildSidebarRows({ threads: [thread("t", { codingSessionId: "s1", preview: "Can I install it?" })], sessions: [session("s1", { state: "needs_you" })], codingOn: true, now });
    expect(rows.t).toMatchObject({ badge: "needs_you" });
    expect(rows.t?.line).toBeUndefined();
  });
  test("the worker shows as its own icon, never as words", () => {
    const icon = (kind: CodeSession["agent_kind"]) => buildSidebarRows({ threads: [thread("t", { codingSessionId: "s" })], sessions: [session("s", { agent_kind: kind })], codingOn: true, now }).t;
    expect(icon("claude_code")?.icon).toBe("terminal");
    expect(icon("codex")?.icon).toBe("code");
    expect(icon("local")?.line).toBeUndefined();
  });
  test("a working session shows the activity glyph and no words", () => {
    const rows = buildSidebarRows({ threads: [thread("t", { codingSessionId: "s1" })], sessions: [session("s1", { state: "working" })], codingOn: true, now });
    expect(rows.t).toMatchObject({ icon: "cpu", running: true });
    expect(rows.t?.line).toBeUndefined();
  });
  test("a waiting session pins to Needs you with an amber badge and no time or question", () => {
    const rows = buildSidebarRows({ threads: [thread("t", { codingSessionId: "s1" })], sessions: [session("s1", { state: "needs_you", agent_kind: "claude_code", waiting_reason: "Asks to install a package", last_activity_at: ago(11) })], codingOn: true, now });
    expect(rows.t).toMatchObject({ icon: "terminal", badge: "needs_you", attention: true });
    expect(rows.t?.line).toBeUndefined();
    expect(rows.t?.waited).toBe("11m");
  });
  test("a top-level session row has no project or activity line", () => {
    const rows = buildSidebarRows({ threads: [thread("t", { codingSessionId: "s1" })], sessions: [session("s1", { state: "done", changes: { files: 2, additions: 1, deletions: 1 } })], codingOn: true, now });
    expect(rows.t?.line).toBeUndefined();
  });
  test("a session with no folder of its own shows no chat project line", () => {
    const rows = buildSidebarRows({ threads: [thread("t", { codingSessionId: "s1", projectName: "notes-app" })], sessions: [session("s1", { state: "done", repo: { kind: "none", base_branch: "main", work_branch: "w" }, changes: { files: 2, additions: 1, deletions: 1 } })], codingOn: true, now });
    expect(rows.t?.line).toBeUndefined();
  });
  test("a needs-you row with no ask shows no line", () => {
    const rows = buildSidebarRows({ threads: [thread("t", { codingSessionId: "s1", preview: "Can I install it?" })], sessions: [session("s1", { state: "needs_you" })], codingOn: true, now });
    expect(rows.t?.line).toBeUndefined();
  });
  test("a failed session gets the red badge and no line", () => {
    const rows = buildSidebarRows({ threads: [thread("t", { codingSessionId: "s1" })], sessions: [session("s1", { state: "failed", failure: "The mail host refused the login." })], codingOn: true, now });
    expect(rows.t).toMatchObject({ badge: "failed" });
    expect(rows.t?.line).toBeUndefined();
    expect(rows.t?.attention).toBeUndefined();
  });
  test("a finished session shows no file count line", () => {
    const rows = buildSidebarRows({ threads: [thread("t", { codingSessionId: "s1" })], sessions: [session("s1", { state: "done", changes: { files: 3, additions: 1, deletions: 1 } })], codingOn: true, now });
    expect(rows.t?.line).toBeUndefined();
  });
});

describe("sub-sessions", () => {
  const sessions = [
    session("p", { state: "working" }),
    session("c1", { state: "working", parent_session_id: "p", agent_kind: "codex" }),
    session("c2", { state: "needs_you", parent_session_id: "p", agent_kind: "claude_code", waiting_reason: "Asks to install a package", last_activity_at: ago(2) }),
    session("c3", { state: "done", parent_session_id: "p", changes: { files: 1, additions: 1, deletions: 0 } }),
  ];
  const threads = [thread("tp", { codingSessionId: "p" }), thread("t1", { codingSessionId: "c1" }), thread("t2", { codingSessionId: "c2" }), thread("t3", { codingSessionId: "c3" })];
  const rows = buildSidebarRows({ threads, sessions, codingOn: true, now });
  test("children nest under the parent row and are never pinned themselves", () => {
    for (const id of ["t1", "t2", "t3"]) { expect(rows[id]?.parentId).toBe("tp"); expect(rows[id]?.attention).toBeUndefined(); }
    expect(rows.tp?.parentId).toBeUndefined();
  });
  test("neither the parent nor a helper carries a line", () => {
    const calm = buildSidebarRows({ threads: [thread("tp", { codingSessionId: "p" }), thread("t1", { codingSessionId: "c1" }), thread("t3", { codingSessionId: "c3" })], sessions: sessions.filter((x) => x.id !== "c2"), codingOn: true, now });
    expect(calm.tp?.line).toBeUndefined();
    expect(rows.t1?.line).toBeUndefined();
  });
  test("a child's needs-you bubbles to the parent: badge, Needs you pin and the child's wait", () => {
    expect(rows.t2).toMatchObject({ badge: "needs_you" });
    expect(rows.t2?.line).toBeUndefined();
    expect(rows.t2?.waited).toBe("2m");
    expect(rows.tp).toMatchObject({ badge: "needs_you", attention: true });
    expect(rows.tp?.line).toBeUndefined();
    expect(rows.tp?.waited).toBe("2m");
  });
  test("a child whose parent has no row stands on its own", () => {
    const alone = buildSidebarRows({ threads: [thread("t1", { codingSessionId: "c1" })], sessions, codingOn: true, now });
    expect(alone.t1?.parentId).toBeUndefined();
  });
});

import { rowFacets, visibleThreadIds, type RowFilter } from "./sidebarRows";

describe("the filter (kind, project, state)", () => {
  const sessions = [session("s1", { state: "needs_you", waiting_reason: "ok?" }), session("s2", { state: "working", repo: { kind: "hub_folder", path: "projects/bramble-notes", base_branch: "m", work_branch: "w" } })];
  const threads = [thread("a", { preview: "hi" }), thread("b", { codingSessionId: "s1" }), thread("c", { codingSessionId: "s2" }), thread("d", { lastKind: "picture", projectName: "Trip" })];
  const facets = rowFacets({ threads, sessions, codingOn: true });
  const ids = (f: RowFilter) => [...visibleThreadIds(facets, f)].sort();
  test("no filter shows everything", () => expect(ids({})).toEqual(["a", "b", "c", "d"]));
  test("by kind", () => { expect(ids({ kind: "code" })).toEqual(["b", "c"]); expect(ids({ kind: "picture" })).toEqual(["d"]); });
  test("by project", () => { expect(ids({ project: "bramble-notes" })).toEqual(["c"]); expect(ids({ project: "Trip" })).toEqual(["d"]); });
  test("by state", () => { expect(ids({ state: "needs_you" })).toEqual(["b"]); expect(ids({ state: "working" })).toEqual(["c"]); });
  test("a child stays visible when its parent matches, and is hidden with it", () => {
    const kids = rowFacets({ threads: [thread("p", { codingSessionId: "p" }), thread("k", { codingSessionId: "k" })], sessions: [session("p", { state: "working" }), session("k", { state: "done", parent_session_id: "p" })], codingOn: true });
    expect(ids({}).length).toBe(4);
    expect([...visibleThreadIds(kids, { state: "working" })].sort()).toEqual(["k", "p"]);
  });
  test("coding off has no code facets", () => {
    const off = rowFacets({ threads: [thread("b", { codingSessionId: "s1" })], sessions, codingOn: false });
    expect(off.b).toEqual({ kind: "chat", project: null, state: "idle", parentId: null });
  });
});

import { changeFilter, filterGroups } from "./sidebarRows";
describe("filter menu groups", () => {
  const facets = rowFacets({ threads: [thread("a", { preview: "hi" }), thread("b", { codingSessionId: "s1" })], sessions: [session("s1", { state: "needs_you" })], codingOn: true });
  test("lists only the kinds, projects and states the conversations have", () => {
    const groups = filterGroups(facets, {});
    expect(groups.find((g) => g.id === "kind")?.options.map((o) => o.value)).toEqual(["chat", "code"]);
    expect(groups.find((g) => g.id === "project")?.options.map((o) => o.value)).toEqual(["clover-site"]);
    expect(groups.find((g) => g.id === "state")?.options.map((o) => o.value)).toEqual(["needs_you"]);
  });
  test("choosing sets a group and All clears it", () => {
    expect(changeFilter({}, "kind", "code")).toEqual({ kind: "code" });
    expect(changeFilter({ kind: "code", state: "working" }, "kind", undefined)).toEqual({ state: "working" });
  });
});

import { kindFromHub } from "./sidebarRows";
describe("last-activity kind from the hub", () => {
  test("maps the hub's words to a row kind and ignores the rest", () => {
    expect(["picture", "image", "video", "song", "music", "voice", "speech", "chat", "code", null, "weird"].map(kindFromHub)).toEqual(["picture", "picture", "video", "song", "song", "voice", "voice", undefined, undefined, undefined, undefined]);
  });
});

describe("top-level rows are title only", () => {
  test("neither a coding row nor a plain chat has a line", () => {
    const rows = buildSidebarRows({ threads: [thread("t", { codingSessionId: "s" }), thread("u", { preview: "Plan the trip" })], sessions: [session("s", { state: "idle", changes: { files: 2, additions: 1, deletions: 1 } })], codingOn: true, now });
    expect(rows.t?.line).toBeUndefined();
    expect(rows.u?.line).toBeUndefined();
  });
});

describe("S10: a coding row is title only", () => {
  test("a row that needs you keeps its marker and shows no project or ask", () => {
    const rows = buildSidebarRows({ threads: [thread("t", { codingSessionId: "s1", projectName: "clover-site" })], sessions: [session("s1", { state: "needs_you", waiting_reason: "Install a package?", repo: { kind: "none", base_branch: "main", work_branch: "w" } })], codingOn: true, now });
    expect(rows.t).toMatchObject({ badge: "needs_you", attention: true });
    expect(rows.t?.line).toBeUndefined();
  });
});

describe("the helper count", () => {
  const threads = [thread("t1", { codingSessionId: "p" }), thread("t2")];
  test("counts the sessions under a row, with or without chats of their own, and says when one runs", () => {
    const sessions = [session("p"), session("a", { parent_session_id: "p", state: "working" }), session("b", { parent_session_id: "p", state: "done" }), session("gone", { parent_session_id: "p", archived_at: ago(1) })];
    const rows = buildSidebarRows({ threads, sessions, codingOn: true, now });
    expect(rows.t1?.helpers).toEqual({ count: 2, running: true });
    expect(rows.t2?.helpers).toBeUndefined();
  });
  test("none under a row shows nothing, and with coding off nothing is counted", () => {
    expect(buildSidebarRows({ threads, sessions: [session("p")], codingOn: true, now }).t1?.helpers).toBeUndefined();
    expect(buildSidebarRows({ threads, sessions: [session("p"), session("a", { parent_session_id: "p" })], codingOn: false, now }).t1?.helpers).toBeUndefined();
  });
});

describe("which computer a coding session runs on", () => {
  const computers = [
    { environmentId: "cenv-default", name: "This computer", state: "online" as const },
    { environmentId: "cenv-pcaaaaaa", name: "Study desktop", state: "offline" as const },
  ];
  const sessions = [session("s1", { environment_id: "cenv-default" }), session("s2", { environment_id: "cenv-pcaaaaaa" })];
  const threads = [thread("t1", { codingSessionId: "s1" }), thread("t2", { codingSessionId: "s2" }), thread("t3")];
  test("each coding row says its computer; a plain chat says nothing", () => {
    const rows = buildSidebarRows({ threads, sessions, codingOn: true, computers, now });
    expect(rows.t1?.line).toBe("This computer");
    expect(rows.t2?.line).toBe("Study desktop");
    expect(rows.t3?.line).toBeUndefined();
  });
  test("the filter offers the computers in use and keeps only the chosen one's rows", () => {
    const facets = rowFacets({ threads, sessions, codingOn: true, computers });
    const group = filterGroups(facets, {}).find((g) => g.id === "computer")!;
    expect(group.options).toEqual([{ value: "cenv-pcaaaaaa", label: "Study desktop" }, { value: "cenv-default", label: "This computer" }]);
    expect([...visibleThreadIds(facets, { computer: "cenv-pcaaaaaa" })]).toEqual(["t2"]);
  });
  test("the computer group sits right under the kind, so it shows without scrolling", () => {
    expect(filterGroups(rowFacets({ threads, sessions, codingOn: true, computers }), {}).map((g) => g.id)).toEqual(["kind", "computer", "project", "state"]);
  });
  test("with one computer there is no computer group", () => {
    const facets = rowFacets({ threads, sessions: sessions.slice(0, 1), codingOn: true, computers: computers.slice(0, 1) });
    expect(filterGroups(facets, {}).find((g) => g.id === "computer")?.options).toEqual([]);
  });
});
