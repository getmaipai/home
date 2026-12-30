// Intent: demo Code sessions for Sage in the dev workbench, so the Code screens can be previewed with a full sidebar and transcripts.
// One paired computer ("Indigo Studio"), two projects on it, five sessions: active (needs you), done, failed, and two quiet ones.
// Rows are written straight into the hub database like seedComp18Errands; runs only under MAIPAI_DEV_SEED=1 and twice is the same as once.
import type { Database } from "bun:sqlite";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { mapTranscriptToTurns } from "../backend/src/lib/codingTranscriptTurns";
import { diffCounts, REPLAY_FILE_DIFFS, REPLAY_QUEUED_MESSAGES, REPLAY_SESSION_FILES } from "../backend/src/lib/codingReplayFixtures";
import { mapMessagesToTurnParts, type CodingMessageRow } from "../backend/src/lib/codingTurnParts";

const COMPUTER = "pcdemoindigo01";
const ENV = `cenv-${COMPUTER}`;
/** A session mid-turn or waiting on an answer reads as just started: its steps show seconds, never a long timer. */
const LIVE_STATES = new Set(["working", "needs_you"]);
const FOLDERS = ["bramble-notes", "clover-site", "willow-docs"];

type Part = Record<string, unknown>;
interface Demo { id: string; /** The environment the session runs in; a paired computer when left out. */ env?: string; title: string; folder: string; /** A hub project folder, so the sidebar row leads with its name. */ project?: string; parent?: string; agent?: string; state: string; mode: string; minutesAgo: number; changes: { files: number; additions: number; deletions: number }; messages: { role: "user" | "agent" | "system"; parts: Part[] }[] }

const DIFF = ["@@ -12,7 +12,7 @@ export function sortNotes(notes: Note[]): Note[] {", "   return [...notes]", "-    .sort((a, b) => a.createdAt - b.createdAt);", "+    .sort((a, b) => b.createdAt - a.createdAt);", " }"].join("\n");

const DEMOS: Demo[] = [
  { id: "csess-demoactive", title: "Sort the notes newest first", folder: "bramble-notes", state: "needs_you", mode: "ask", minutesAgo: 3, changes: { files: 2, additions: 14, deletions: 3 }, messages: [
    { role: "user", parts: [{ type: "text", text: "The notes page lists the oldest note first. Can you make it newest first and keep the tests green?" }] },
    { role: "agent", parts: [
      { type: "text", text: "I will find where the notes are sorted, change the comparison, and run the tests." },
      { type: "plan", items: [{ text: "Find where the notes are sorted", done: true }, { text: "Sort newest first", done: true }, { text: "Run the notes tests", done: false }, { text: "Check the pinned notes", done: false }] },
      { type: "search", pattern: "sortNotes", matches: 3 },
      { type: "tool", tool: "read", status: "done", summary: "src/notes/sortNotes.ts" },
      { type: "tool", tool: "read", status: "done", summary: "src/notes/NotesPage.tsx" },
      { type: "tool", tool: "read", status: "done", summary: "src/notes/sortNotes.test.ts" },
      { type: "tool", tool: "command", status: "done", summary: "git status --short", exit_code: 0, output: "" },
      { type: "tool", tool: "command", status: "failed", summary: "bun test notes", exit_code: 1, output: "notes sort > newest first\n  expected: [3, 2, 1]\n  received: [1, 2, 3]\n\n 0 pass\n 1 fail" },
      { type: "text", text: "The test confirms it: the list comes back oldest first. I changed the comparison in sortNotes.ts." },
      { type: "tool", tool: "file_write", status: "done", summary: "src/notes/sortNotes.ts", output: DIFF },
      { type: "tool", tool: "command", status: "running", summary: "bun test notes" },
      { type: "approval", request_id: "creq-demoapproval", effect: "command", status: "pending", detail: "bun add date-fns", session_scope: true },
      { type: "question", request_id: "creq-demoquestion", question: "Should pinned notes always stay above the newest ones?", options: ["Yes, pinned first", "No, sort everything by date"], suggested: 1 },
      { type: "changes", files: [{ path: "src/notes/sortNotes.ts", additions: 9, deletions: 3 }, { path: "src/notes/sortNotes.test.ts", additions: 5, deletions: 0 }], total: 2 },
    ] },
    { role: "agent", parts: [{ type: "text", text: "Side note from me: pinned notes are usually kept on top in apps like this, so your answer to the question matters for the sort.", author: { kind: "companion", id: "clover" } }] },
    { role: "agent", parts: [{ type: "image", src: "/chat-art/music.webp", alt: "A sketch of how the sorted notes list could look", author: { kind: "companion", id: "clover" }, action: "add_to_project" }] },
  ] },
  { id: "csess-demodone", title: "Add a dark theme to the site header", folder: "clover-site", state: "done", mode: "auto_edit", minutesAgo: 190, changes: { files: 3, additions: 41, deletions: 8 }, messages: [
    { role: "user", parts: [{ type: "text", text: "Add a dark theme to the header and keep the logo readable." }] },
    { role: "agent", parts: [
      { type: "text", text: "Done. The header now follows the system theme and the logo swaps to the light version in dark mode." },
      { type: "tool", tool: "command", status: "done", summary: "bun test header", exit_code: 0, output: " 6 pass\n 0 fail" },
      { type: "changes", files: [{ path: "src/header/Header.tsx", additions: 22, deletions: 5 }, { path: "src/header/header.css", additions: 17, deletions: 3 }, { path: "src/header/Header.test.tsx", additions: 2, deletions: 0 }], total: 3 },
    ] },
  ] },
  { id: "csess-demofailed", title: "Move the contact form to the new mail host", folder: "clover-site", project: "clover-site", state: "failed", mode: "ask", minutesAgo: 75, changes: { files: 0, additions: 0, deletions: 0 }, messages: [
    { role: "user", parts: [{ type: "text", text: "Point the contact form at the new mail host, mail.example.com." }] },
    { role: "agent", parts: [
      { type: "text", text: "I will check how the form sends its mail." },
      { type: "tool", tool: "command", status: "failed", summary: "bun run send-test", exit_code: 1, output: "connect ECONNREFUSED 192.0.2.25:587" },
      { type: "stopped", reason: "error", code: "agent_exit" },
    ] },
  ] },
  { id: "csess-demoidlea", title: "Rename the tags screen", folder: "bramble-notes", state: "idle", mode: "ask", minutesAgo: 1500, changes: { files: 1, additions: 4, deletions: 4 }, messages: [
    { role: "user", parts: [{ type: "text", text: "Rename the Tags screen to Labels everywhere." }] },
    { role: "agent", parts: [{ type: "text", text: "Renamed in the menu, the page title and the tests." }] },
  ] },
  { id: "csess-demoidleb", title: "Speed up the gallery images", folder: "clover-site", state: "done", mode: "plan", minutesAgo: 4300, changes: { files: 0, additions: 0, deletions: 0 }, messages: [
    { role: "user", parts: [{ type: "text", text: "Why are the gallery images slow to load?" }] },
    { role: "agent", parts: [{ type: "text", text: "They are full size. A plan: resize them to 1200 pixels on upload and serve the small copy in the grid." }, { type: "plan", items: [{ text: "Resize on upload", done: false }, { text: "Serve the small copy in the grid", done: false }] }] },
  ] },
  { id: "csess-demohandoff", title: "Fix the broken footer links", folder: "clover-site", state: "idle", mode: "ask", minutesAgo: 20, changes: { files: 1, additions: 3, deletions: 3 }, messages: [
    { role: "system", parts: [{ type: "notice", text: "Your companion handed this to a coding agent for the clover-site project." }] },
    { role: "user", parts: [{ type: "text", text: "The footer links on the site point to the old pages. Please fix them." }] },
    { role: "agent", parts: [
      { type: "text", text: "Found three footer links that still use the old /about-us paths. I updated them." },
      { type: "tool", tool: "file_write", status: "done", summary: "src/footer/Footer.tsx", output: ["@@ -8,3 +8,3 @@", "-  <a href=\"/about-us\">About</a>", "+  <a href=\"/about\">About</a>"].join("\n") },
      { type: "changes", files: [{ path: "src/footer/Footer.tsx", additions: 3, deletions: 3 }], total: 1 },
    ] },
  ] },
  { id: "csess-demopara", title: "Redo the gallery page", folder: "clover-site", parent: undefined, agent: "local", state: "working", mode: "ask", minutesAgo: 12, changes: { files: 1, additions: 6, deletions: 2 }, messages: [
    { role: "user", parts: [{ type: "text", text: "Redo the gallery page: faster images, a grid, and a dark theme." }] },
    { role: "agent", parts: [{ type: "text", text: "I split this into three parts and started a helper on each." }, { type: "plan", items: [{ text: "Resize the images", done: false }, { text: "Build the grid", done: false }, { text: "Dark theme pass", done: true }] }] },
  ] },
  { id: "csess-demopara1", title: "Resize the gallery images", folder: "clover-site", parent: "csess-demopara", agent: "codex", state: "working", mode: "ask", minutesAgo: 10, changes: { files: 1, additions: 6, deletions: 2 }, messages: [
    { role: "user", parts: [{ type: "text", text: "Resize every gallery image to 1200 pixels wide." }] },
    { role: "agent", parts: [{ type: "text", text: "Resizing the first batch now." }, { type: "tool", tool: "command", status: "running", summary: "bun run resize-gallery" }] },
  ] },
  { id: "csess-demopara2", title: "Build the gallery grid", folder: "clover-site", parent: "csess-demopara", agent: "claude_code", state: "needs_you", mode: "ask", minutesAgo: 9, changes: { files: 1, additions: 6, deletions: 2 }, messages: [
    { role: "user", parts: [{ type: "text", text: "Build a responsive grid for the gallery page." }] },
    { role: "agent", parts: [{ type: "text", text: "The grid is ready. I need to install one small package for the lightbox." }, { type: "approval", request_id: "creq-demopara2", effect: "command", status: "pending", detail: "bun add yet-another-lightbox" }] },
  ] },
  { id: "csess-demopara3", title: "Dark theme for the gallery", folder: "clover-site", parent: "csess-demopara", agent: "local", state: "done", mode: "ask", minutesAgo: 8, changes: { files: 1, additions: 6, deletions: 2 }, messages: [
    { role: "user", parts: [{ type: "text", text: "Add the dark theme to the gallery page." }] },
    { role: "agent", parts: [{ type: "text", text: "Done. The gallery follows the site theme now: the colors come from `--gallery-bg` in `src/gallery/gallery.css`." }, { type: "changes", files: [{ path: "src/gallery/gallery.css", additions: 6, deletions: 2 }], total: 1 }] },
  ] },
  { id: "csess-demoparb", title: "Prepare the notes release", folder: "bramble-notes", parent: undefined, agent: "claude_code", state: "working", mode: "ask", minutesAgo: 15, changes: { files: 1, additions: 6, deletions: 2 }, messages: [
    { role: "user", parts: [{ type: "text", text: "Get the notes app ready for a release: changelog, version bump and a smoke test." }] },
    { role: "agent", parts: [{ type: "text", text: "I will bump the version myself and hand the changelog and the smoke test to helpers." }] },
  ] },
  { id: "csess-demoparb1", title: "Write the notes changelog", folder: "bramble-notes", parent: "csess-demoparb", agent: "claude_helper", state: "working", mode: "ask", minutesAgo: 13, changes: { files: 1, additions: 6, deletions: 2 }, messages: [
    { role: "user", parts: [{ type: "text", text: "Write the changelog from the last twenty commits." }] },
    { role: "agent", parts: [{ type: "text", text: "Reading the commit list." }, { type: "tool", tool: "read", status: "done", summary: "CHANGELOG.md" }] },
  ] },
  { id: "csess-demoparb2", title: "Smoke test the notes app", folder: "bramble-notes", parent: "csess-demoparb", agent: "local", state: "done", mode: "ask", minutesAgo: 11, changes: { files: 1, additions: 6, deletions: 2 }, messages: [
    { role: "user", parts: [{ type: "text", text: "Run a smoke test of the notes app." }] },
    { role: "agent", parts: [{ type: "text", text: "All six checks passed." }, { type: "tool", tool: "command", status: "done", summary: "bun test smoke", exit_code: 0, output: " 6 pass\n 0 fail" }] },
  ] },
];

/** The hub's own project and worktree records for a demo session's folder, so the Projects screens read /api/code/projects. The folder is not on disk: a worktree answers `exists: false` and the screens say so. */
function seedDemoProject(db: Database, d: Demo, personId: string, now: number): void {
  const at = new Date(now).toISOString(); const hlc = `${now}:0:codedemo`;
  const projectId = `proj-demo${d.folder.split("-")[0]}`;
  db.query("INSERT OR IGNORE INTO coding_projects (id, person_id, computer_id, name, kind, path, remote_url, default_branch, created_at, provenance, hlc, updated_at) VALUES ($id, $p, NULL, $name, 'repo', $path, $remote, 'main', $at, 'Added in Home', $hlc, $at)")
    .run({ $id: projectId, $p: personId, $name: d.folder, $path: `projects/${d.folder}`, $remote: `https://example.com/example/${d.folder}.git`, $at: at, $hlc: hlc });
  const branch = `maipai/${d.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 30)}`;
  const finished = d.state === "done";
  db.query("INSERT OR IGNORE INTO coding_worktrees (id, project_id, person_id, session_id, branch, base_branch, state, checkpoints, created_at, finished_at, provenance, hlc, updated_at) VALUES ($id, $proj, $p, $s, $branch, 'main', $state, '[]', $at, $fin, 'Added in Home', $hlc, $at)")
    .run({ $id: `wtree-${d.id.slice(6)}`, $proj: projectId, $p: personId, $s: d.id, $branch: branch, $state: finished ? "finished" : "active", $at: new Date(now - d.minutesAgo * 60_000).toISOString(), $fin: finished ? at : null, $hlc: hlc });
}

/** The demo chat that starts as plain talk and turns into the coding session above, in the same thread. */
const HANDOFF_CHAT = { id: "conv-demohandoff", title: "The website footer", sessionId: "csess-demohandoff", turns: [
  { user: "The links at the bottom of the clover site feel out of date. What would you check?", reply: "I would look at where each link points first, then at the labels. Old page names are the usual cause." },
  { user: "Can you just fix them?", reply: "That is a job for a coding agent. I will hand it over now." },
] };

/** The session row of a demo session (the first seed makes it; a second changes nothing). */
function insertDemoSession(db: Database, d: Demo, personId: string, now: number): { changes: number } {
  const iso = (ms: number) => new Date(ms).toISOString(); const at = iso(now); const last = iso(now - d.minutesAgo * 60_000);
  return db.query("INSERT OR IGNORE INTO coding_sessions (id, person_id, title, repo, environment_id, computer_folder, mode, ledger, state, unattended_cycles, tier, network, usage, changes, tests, created_at, last_activity_at, last_opened_at, provenance, hlc, updated_at) VALUES ($id, $p, $title, $repo, $env, $folder, $mode, $ledger, $state, '[]', 'standard', $network, $usage, $changes, NULL, $created, $last, $opened, 'dev-seed', $hlc, $last)")
      .run({ $id: d.id, $p: personId, $title: d.title, $repo: JSON.stringify({ ...(d.project ? { kind: "hub_folder", path: `projects/${d.project}` } : { kind: "none" }), base_branch: "main", work_branch: "code/demo" }), $env: d.env ?? ENV, $folder: d.folder, $mode: d.mode, $ledger: JSON.stringify({ entries: [], parent_session_id: d.parent ?? null, agent_kind: d.agent ?? "local" }), $state: d.state, $network: JSON.stringify({ policy: "none", hosts: [] }), $usage: JSON.stringify({ input_tokens: 0, output_tokens: 0 }), $changes: JSON.stringify(changesOf(d.id, d.changes)), $created: iso(now - (d.minutesAgo + 30) * 60_000), $last: last, $opened: d.state === "done" || d.state === "idle" ? at : iso(now - (d.minutesAgo + 60) * 60_000), $hlc: `${now}:0:codedemo` });
}

/** The transcript rows of a demo session, message `from` up to (not including) `to`. */
function insertDemoMessages(db: Database, d: Demo, personId: string, now: number, from = 0, to = Infinity): void {
  const iso = (ms: number) => new Date(ms).toISOString();
  withChanges(d).forEach((m, i) => {
    if (i < from || i >= to) return;
    db.query("INSERT OR IGNORE INTO coding_messages (id, session_id, person_id, seq, role, parts, created_at, hlc) VALUES ($id, $s, $p, $seq, $role, $parts, $at, $hlc)")
      .run({ $id: messageId(d.id, i), $s: d.id, $p: personId, $seq: i + 1, $role: m.role, $parts: JSON.stringify(m.parts), $at: iso(now - (LIVE_STATES.has(d.state) ? (60 - i * 10) * 1000 : (d.minutesAgo + 5 - i) * 60_000)), $hlc: `${now}:${i}:codedemo` });
  });
}

export function seedCodeDemoSessions(db: Database, personId: string, companionId: string | null = null): void {
  if (process.env.MAIPAI_DEV_SEED !== "1") return;
  const now = Date.now(); const iso = (ms: number) => new Date(ms).toISOString(); const at = iso(now);
  db.query("INSERT OR IGNORE INTO coding_computers (id, paired_by_person_id, key_id, name, platform, ceiling, offered_folders, hub_host, created_at, last_seen_at, provenance, hlc, updated_at) VALUES ($id, $p, $key, $name, 'macos', 'folders', $folders, 0, $at, $at, 'dev-seed', $hlc, $at)")
    .run({ $id: COMPUTER, $p: personId, $key: "key-demo-indigo", $name: "Indigo Studio", $folders: JSON.stringify(FOLDERS), $at: at, $hlc: `${now}:0:codedemo` });
  db.query("INSERT OR IGNORE INTO computer_access (id, person_id, computer_id, level, folders, approval, hub_data, granted_by_person_id, valid_from, provenance, hlc, updated_at) VALUES ($id, $p, $c, 'folders', $folders, 'ask_each', 0, $p, $at, 'dev-seed', $hlc, $at)")
    .run({ $id: "cacc-demoindigo01", $p: personId, $c: COMPUTER, $folders: JSON.stringify(FOLDERS), $at: at, $hlc: `${now}:0:codedemo` });
  for (const d of DEMOS) {
    const made = insertDemoSession(db, d, personId, now);
    seedDemoProject(db, d, personId, now);
    if (made.changes === 0) continue;
    insertDemoMessages(db, d, personId, now);
    seedWorkspaceChat(db, d, personId, now, companionId);
  }
}

/** The chat row a session gets in the real flow (lib/codeWorkspaceConversations.ts: untrusted, same title), its turns (lib/codingTurnRows.ts, one per user message) and one turn-part row per message (lib/codingTurnParts.ts), so the thread renders from the session. */
/** The session's totals, from the same fixture files its Changes tab shows. A session with no fixture keeps the totals it was written with. */
function changesOf(id: string, fallback: { files: number; additions: number; deletions: number }): { files: number; additions: number; deletions: number } {
  const paths = REPLAY_SESSION_FILES[id];
  if (!paths) return fallback;
  const counts = paths.map((p) => diffCounts(REPLAY_FILE_DIFFS[p]!));
  return { files: paths.length, additions: counts.reduce((n, c) => n + c.additions, 0), deletions: counts.reduce((n, c) => n + c.deletions, 0) };
}
/** The messages of a demo session with its `changes` part built from the fixtures (the hand-written one, if any, is replaced). */
function withChanges(d: Demo): Demo["messages"] {
  const paths = REPLAY_SESSION_FILES[d.id];
  if (!paths) return d.messages;
  const part: Part = { type: "changes", files: paths.map((path) => ({ path, ...diffCounts(REPLAY_FILE_DIFFS[path]!) })), total: paths.length };
  const written = d.messages.findIndex((m) => m.parts.some((p) => p.type === "changes"));
  const lastAgent = written >= 0 ? written : d.messages.map((m) => m.role).lastIndexOf("agent");
  return d.messages.map((m, i) => i === lastAgent ? { ...m, parts: [...m.parts.filter((p) => p.type !== "changes"), part] } : m);
}

function seedWorkspaceChat(db: Database, d: Demo, personId: string, now: number, companionId: string | null): void {
  const iso = (ms: number) => new Date(ms).toISOString();
  const handoff = d.id === HANDOFF_CHAT.sessionId;
  const convId = handoff ? HANDOFF_CHAT.id : `conv-${d.id.slice(6)}`;
  if (handoff) seedHandoffChat(db, personId, now);
  else db.query("INSERT OR IGNORE INTO conversations (id, person_id, surface, placement, mode, coding_session_id, untrusted, title, status, source, hlc, created_at, updated_at) VALUES ($id, $p, 'chat', 'chat', 'chat', $s, 1, $title, 'open', 'hub', $hlc, $at, $at)")
    .run({ $id: convId, $p: personId, $s: d.id, $title: d.title, $hlc: `${now}:0:codedemo`, $at: iso(now - (d.minutesAgo + 30) * 60_000) });
  (REPLAY_QUEUED_MESSAGES[d.id] ?? []).forEach((text, i) => db.query("INSERT OR IGNORE INTO coding_queued_messages (id, session_id, person_id, position, text, created_at) VALUES ($id, $s, $p, $pos, $text, $at)")
    .run({ $id: `${d.id}-queued-${i + 1}`, $s: d.id, $p: personId, $pos: i + 1, $text: text, $at: iso(now - (2 - i * 0.1) * 60_000) }));
  if (companionId) db.query("UPDATE conversations SET companion_id = $c WHERE id = $id AND companion_id IS NULL").run({ $c: companionId, $id: convId });
  const rows: CodingMessageRow[] = withChanges(d).map((m, i) => ({ id: messageId(d.id, i), sessionId: d.id, personId, seq: i + 1, role: m.role, parts: m.parts, createdAt: iso(now - (d.minutesAgo + 5 - i) * 60_000), hlc: `${now}:${i}:codedemo` }));
  const drafts = mapTranscriptToTurns(d.id, rows.map((r) => ({ seq: r.seq, role: r.role, parts: r.parts as { type: string }[], created_at: r.createdAt })));
  for (const t of drafts) db.query("INSERT OR IGNORE INTO conversation_turns (id, person_id, surface, conversation_id, user_text, reply_text, source, safety_action, created_at, hlc, judge_status, status, branch_chosen) VALUES ($id, $p, 'chat', $c, $u, $r, 'model', 'allow', $at, $hlc, 'done', 'done', 1)")
    .run({ $id: t.key, $p: personId, $c: convId, $u: t.userText, $r: t.replyText, $at: t.createdAt, $hlc: `${now}:0:codedemo` });
  const placed = mapMessagesToTurnParts(d.id, rows, new Set(drafts.map((t) => t.key)), () => `${now}:0:codedemo`);
  for (const p of placed.parts) db.query("INSERT OR IGNORE INTO conversation_turn_parts (id, turn_id, message_id, seq, role, parts, message_created_at, source_hlc, hlc) VALUES ($id, $t, $m, $seq, $role, $parts, $at, $sh, $h)")
    .run({ $id: p.id, $t: p.turnId, $m: p.messageId, $seq: p.seq, $role: p.role, $parts: JSON.stringify(p.parts), $at: p.messageCreatedAt, $sh: p.sourceHlc, $h: p.hlc });
}
const messageId = (sessionId: string, i: number): string => `cmsg-${sessionId.slice(6)}${i}`;

function seedHandoffChat(db: Database, personId: string, now: number): void {
  const at = (minutesAgo: number) => new Date(now - minutesAgo * 60_000).toISOString();
  db.query("INSERT OR IGNORE INTO conversations (id, person_id, surface, placement, mode, coding_session_id, untrusted, title, title_source, status, source, hlc, created_at, updated_at) VALUES ($id, $p, 'chat', 'chat', 'chat', $s, 1, $title, 'user', 'open', 'hub', $hlc, $at, $at)")
    .run({ $id: HANDOFF_CHAT.id, $p: personId, $s: HANDOFF_CHAT.sessionId, $title: HANDOFF_CHAT.title, $hlc: `${now}:0:codedemo`, $at: at(30) });
  HANDOFF_CHAT.turns.forEach((t, i) => {
    db.query("INSERT OR IGNORE INTO conversation_turns (id, person_id, surface, conversation_id, user_text, reply_text, source, safety_action, created_at, hlc, judge_status, branch_chosen) VALUES ($id, $p, 'chat', $c, $u, $r, 'model', 'allow', $at, $hlc, 'done', 1)")
      .run({ $id: `turn-demohandoff${i}`, $p: personId, $c: HANDOFF_CHAT.id, $u: t.user, $r: t.reply, $at: at(28 - i * 2), $hlc: `${now}:${i}:codedemo` });
  });
}

/** Ordinary chats for the sidebar to mix with the Code ones: plain, picture, song and voice, over Today, Yesterday and Earlier, each answered by the companion. Marlow and Nova get plain chats only. */
export function seedDemoChats(db: Database, who: { sage: string; marlow: string; nova: string }, companion: { id: string; name: string } | null): void {
  if (process.env.MAIPAI_DEV_SEED !== "1") return;
  const now = Date.now();
  const iso = (hoursAgo: number) => new Date(now - hoursAgo * 3_600_000).toISOString();
  const answeredBy = companion ? JSON.stringify({ companion_id: companion.id, name: companion.name, look: null, via: "conversation" }) : null;
  const chats: { id: string; person: string; title: string; hoursAgo: number; user: string; reply: string; surface?: string; media?: object; audio?: object[]; music?: boolean; plugin?: string }[] = [
    { id: "conv-demochat1", person: who.sage, title: "Dishwasher research", hoursAgo: 2, user: "Which dishwasher is the quietest under 700 dollars?", reply: "Look for a rating of 44 decibels or lower. Two models in that range also have a third rack, which helps with the long pans." },
    { id: "conv-demochat2", person: who.sage, title: "Birthday card picture", hoursAgo: 5, user: "Make a picture for a birthday card: a small cake with three candles.", reply: "Here is a small cake with three candles, in soft colors.", media: { kind: "image", url: "/chat-art/family.webp", thumbnail: null, source: "companion" } },
    { id: "conv-demochat3", person: who.sage, title: "Weekend menu", hoursAgo: 27, user: "Plan a simple weekend menu for four.", reply: "Saturday: a big salad with grilled chicken. Sunday: a tray of roasted vegetables with rice and a lemon dressing." },
    { id: "conv-demochat4", person: who.sage, title: "A song about the lake", hoursAgo: 30, user: "Write me a short song about the lake in the morning.", reply: "I made a two-minute song with a slow guitar and a soft chorus about the lake at sunrise.", music: true },
    { id: "conv-demochat5", person: who.sage, title: "Voice note on the way home", hoursAgo: 120, user: "Remind me what we needed from the store.", reply: "You needed oat milk, lemons and a new sponge.", audio: [{ id: "aud-demovoice1", name: "voice-note.m4a", media_type: "audio/mp4", duration_ms: 7000 }] },
    { id: "conv-demochat6", person: who.sage, title: "Packing list for the trip", hoursAgo: 240, user: "Make a packing list for a three day trip to the coast.", reply: "Layers, a rain jacket, walking shoes, sunscreen, a charger and a small first aid kit." },
    { id: "conv-demochat9", person: who.sage, title: "Garden layout sketch", hoursAgo: 75, user: "Sketch a layout for a small vegetable garden, four beds.", reply: "Here is a layout with four raised beds and a path down the middle.", media: { kind: "image", url: "/chat-art/morning.webp", thumbnail: null, source: "companion" } },
    { id: "conv-demochat7", person: who.marlow, title: "Science project ideas", hoursAgo: 4, user: "I need an idea for a science project about plants.", reply: "Try growing the same seed in three light levels and measure the height each day for two weeks." },
    { id: "conv-demochat10", person: who.marlow, title: "Study plan for the quiz", hoursAgo: 28, user: "Help me plan studying for Friday's history quiz.", reply: "Two short sessions a day: one to read your notes, one to quiz yourself with five questions." },
    { id: "conv-demochat11", person: who.marlow, title: "Poster for the school fair", hoursAgo: 52, user: "Make a picture for a school fair poster with a big sun.", reply: "Here is a bright poster with a big sun and space for the date.", media: { kind: "image", url: "/chat-art/good-night.webp", thumbnail: null, source: "companion" } },
    { id: "conv-demochat12", person: who.marlow, title: "A song for the soccer team", hoursAgo: 100, user: "Write a short cheer song for our soccer team.", reply: "I made a one-minute cheer with a clapping beat and a chorus you can shout.", music: true },
    { id: "conv-demochat13", person: who.marlow, title: "Best pizza toppings", hoursAgo: 200, user: "What are good pizza toppings that are not boring?", reply: "Try pear with blue cheese, or corn with green chile, or sausage with honey." },
    { id: "conv-demochat8", person: who.nova, title: "Dinosaur facts", hoursAgo: 26, user: "What is the biggest dinosaur?", reply: "One of the biggest was Argentinosaurus. It was as long as three school buses." },
    { id: "conv-demochat14", person: who.nova, title: "Bedtime story about a fox", hoursAgo: 3, user: "Tell me a short story about a fox who is shy.", reply: "A shy fox named Pip found a lantern in the woods and made a friend of every firefly." },
    { id: "conv-demochat15", person: who.nova, title: "My rainbow drawing", hoursAgo: 50, user: "Draw a rainbow over a little house.", reply: "Here is a rainbow over a little house with a red door.", media: { kind: "image", url: "/chat-art/listening.webp", thumbnail: null, source: "companion" } },
    { id: "conv-demochat16", person: who.nova, title: "A short film about a snail", hoursAgo: 80, user: "Make a little movie about a snail going to school.", reply: "I made a short film of a snail crossing the playground. It has a happy ending.", plugin: "film" },
    { id: "conv-demochat17", person: who.nova, title: "Why is the sky blue", hoursAgo: 150, user: "Why is the sky blue?", reply: "Sunlight has every color in it. The air scatters blue light the most, so the sky looks blue." },
    { id: "conv-demochat18", person: who.nova, title: "Counting game", hoursAgo: 260, user: "Can we play a counting game?", reply: "Yes. I will say a number and you say the next two. Ready? Four." },
  ];
  for (const c of chats) {
    const at = iso(c.hoursAgo);
    db.query("INSERT OR IGNORE INTO conversations (id, person_id, surface, placement, mode, companion_id, title, title_source, status, source, hlc, created_at, updated_at) VALUES ($id, $p, $surface, 'chat', 'chat', $comp, $title, 'user', 'open', 'hub', $hlc, $at, $at)")
      .run({ $id: c.id, $p: c.person, $surface: c.surface ?? "chat", $comp: companion?.id ?? null, $title: c.title, $hlc: `${now}:0:chatdemo`, $at: at });
    const turnId = `turn-${c.id.slice(5)}`;
    db.query("INSERT OR IGNORE INTO conversation_turns (id, person_id, surface, conversation_id, user_text, reply_text, answered_by, media, audio, plugin_id, source, safety_action, created_at, hlc, judge_status, status, branch_chosen) VALUES ($id, $p, $surface, $c, $u, $r, $by, $media, $audio, $plugin, 'model', 'allow', $at, $hlc, 'done', 'done', 1)")
      .run({ $id: turnId, $p: c.person, $surface: c.surface ?? "chat", $c: c.id, $u: c.user, $r: c.reply, $by: answeredBy, $media: c.media ? JSON.stringify(c.media) : null, $audio: c.audio ? JSON.stringify(c.audio) : null, $plugin: c.plugin ?? null, $at: at, $hlc: `${now}:0:chatdemo` });
    if (c.music) db.query("INSERT OR IGNORE INTO music_jobs (id, person_id, conversation_id, turn_id, companion_id, task, request, state, progress, created_at, updated_at, hlc) VALUES ($id, $p, $c, $t, $comp, 'song', '{}', 'done', 1, $at, $at, $hlc)")
      .run({ $id: `mj-${c.id.slice(5)}`, $p: c.person, $c: c.id, $t: turnId, $comp: companion?.id ?? null, $at: at, $hlc: `${now}:0:chatdemo` });
  }
}

// ---------------------------------------------------------------- a project with real worktrees to sync

const PROJECT_ID = "proj-demobramble";
const SYNC_WORKTREES = [
  { id: "wtree-democlean", branch: "maipai/demo-tags", title: "Add tag counts" },
  { id: "wtree-democonflict", branch: "maipai/demo-sort-order", title: "Reword the sort note" },
] as const;
const GIT_DATE = "2026-01-05T10:00:00Z";

/** Plain git with the machine's config left out and fixed dates, so the same seed makes the same commits. No network, no hooks. */
function demoGit(cwd: string, args: string[]): string {
  const run = Bun.spawnSync(["git", "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", "-c", "init.defaultBranch=main", ...args], {
    cwd, stdout: "pipe", stderr: "pipe",
    env: { PATH: process.env.PATH ?? "", HOME: cwd, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0",
      GIT_AUTHOR_NAME: "Sage", GIT_AUTHOR_EMAIL: "sage@example.com", GIT_COMMITTER_NAME: "Sage", GIT_COMMITTER_EMAIL: "sage@example.com", GIT_AUTHOR_DATE: GIT_DATE, GIT_COMMITTER_DATE: GIT_DATE },
  });
  if (run.exitCode !== 0) throw new Error(`git ${args[0]} failed in the demo project: ${run.stderr.toString().trim()}`);
  return run.stdout.toString();
}

/** Writes the demo repository and its two worktrees under the coding folder of this data folder. A coding folder outside the data folder seeds nothing. */
function buildDemoRepo(projectsRoot: string, worktreesRoot: string): void {
  const repo = join(projectsRoot, "bramble-notes");
  if (existsSync(join(repo, ".git"))) return;
  mkdirSync(repo, { recursive: true });
  const put = (dir: string, file: string, text: string) => writeFileSync(join(dir, file), text);
  demoGit(repo, ["init", "-q", "-b", "main"]);
  put(repo, "sortNotes.txt", "Notes are sorted by date, oldest first.\nPinned notes stay on top.\n"); put(repo, "README.txt", "Bramble notes: a small notes app.\n");
  demoGit(repo, ["add", "-A"]); demoGit(repo, ["commit", "-q", "-m", "Start the notes app"]);
  demoGit(repo, ["remote", "add", "origin", "https://example.com/bramble/notes.git"]);
  for (const w of SYNC_WORKTREES) { mkdirSync(join(worktreesRoot), { recursive: true }); demoGit(repo, ["worktree", "add", "-q", "-b", w.branch, join(worktreesRoot, w.id), "main"]); }
  // The base branch moves on by two commits, one of them on the line the conflicting worktree also changes.
  put(repo, "sortNotes.txt", "Notes are sorted by date, newest first.\nPinned notes stay on top.\n"); demoGit(repo, ["commit", "-q", "-am", "Sort newest first"]);
  put(repo, "CHANGELOG.txt", "Newest notes come first.\n"); demoGit(repo, ["add", "-A"]); demoGit(repo, ["commit", "-q", "-m", "Add a changelog"]);
  const clean = join(worktreesRoot, SYNC_WORKTREES[0].id); const conflict = join(worktreesRoot, SYNC_WORKTREES[1].id);
  put(clean, "tags.txt", "work: 4\nhome: 7\n"); demoGit(clean, ["add", "-A"]); demoGit(clean, ["commit", "-q", "-m", "Count the notes under each tag"]);
  put(conflict, "sortNotes.txt", "Notes are shown in the order you wrote them.\nPinned notes stay on top.\n"); demoGit(conflict, ["commit", "-q", "-am", "Describe the order in plain words"]);
}

/** The coding folder of this data folder (the hub's own, MAIPAI_CODING_ROOT when set inside it); null for anything outside the data folder, which seeds nothing. */
function demoCodingRoot(dataDir: string): string | null {
  const data = resolve(dataDir); const codingRoot = resolve(process.env.MAIPAI_CODING_ROOT?.trim() || process.env.STACK_CODING_ROOT?.trim() || join(data, "coding"));
  return codingRoot !== data && !codingRoot.startsWith(data + sep) ? null : codingRoot;
}

/** The project `proj-demobramble` and two real worktrees: one 1 ahead and 2 behind its base with a clean update, one whose update from base conflicts in one file. Folders live only under the
 * data folder's coding folder (the hub's own, MAIPAI_CODING_ROOT when set inside it); anything else seeds nothing. */
export function seedCodeDemoProject(db: Database, personId: string, dataDir: string): void {
  if (process.env.MAIPAI_DEV_SEED !== "1") return;
  const codingRoot = demoCodingRoot(dataDir);
  if (!codingRoot) return;
  const personRoot = join(codingRoot, personId);
  buildDemoRepo(join(personRoot, "projects"), join(personRoot, "worktrees", PROJECT_ID));
  const at = new Date().toISOString(); const hlc = `${Date.now()}:0:codedemo`;
  db.query("INSERT OR IGNORE INTO coding_projects (id, person_id, computer_id, name, kind, path, remote_url, default_branch, created_at, provenance, hlc, updated_at) VALUES ($id, $p, NULL, 'bramble-notes', 'repo', 'projects/bramble-notes', 'https://example.com/bramble/notes.git', 'main', $at, 'dev-seed', $hlc, $at)")
    .run({ $id: PROJECT_ID, $p: personId, $at: at, $hlc: hlc });
  for (const w of SYNC_WORKTREES) {
    db.query("INSERT OR IGNORE INTO coding_worktrees (id, project_id, person_id, session_id, branch, base_branch, state, checkpoints, created_at, provenance, hlc, updated_at) VALUES ($id, $proj, $p, NULL, $branch, 'main', 'active', '[]', $at, 'dev-seed', $hlc, $at)")
      .run({ $id: w.id, $proj: PROJECT_ID, $p: personId, $branch: w.branch, $at: at, $hlc: hlc });
  }
}

// ---------------------------------------------------------------- a pull request with checks, and a session to rewind

const PR_SESSION = "csess-demopr";
const REWIND_SESSION = "csess-demorewind";
const PR_URL = "https://example.com/bramble/notes/pull/42";
const PR_HEAD = "3f9c1d7a2b84e65f0a1c9d3e7b5a4f2c8e6d1b09";
const PR_DEMO: Demo = { id: PR_SESSION, title: "Count the notes under each tag", folder: "bramble-notes", state: "needs_you", mode: "ask", minutesAgo: 9, changes: { files: 2, additions: 14, deletions: 3 }, messages: [
  { role: "user", parts: [{ type: "text", text: "Show how many notes sit under each tag on the tags screen, then open a pull request." }] },
  { role: "agent", parts: [{ type: "text", text: "Each tag now shows its note count. I pushed the branch and opened pull request 42. The checks are running; two have finished." }] },
] };
const REWIND_DEMO: Demo = { id: REWIND_SESSION, title: "Reword the sort note", folder: "bramble-notes", env: "cenv-demohub01", state: "idle", mode: "ask", minutesAgo: 14, changes: { files: 3, additions: 5, deletions: 2 }, messages: [
  { role: "user", parts: [{ type: "text", text: "Reword the sort note in plain words and add a tags file." }] },
  { role: "agent", parts: [{ type: "text", text: "I reworded the sort note and added tags.txt with the first two counts." }] },
  { role: "user", parts: [{ type: "text", text: "Now add a changelog entry and finish the tag counts." }] },
  { role: "agent", parts: [{ type: "text", text: "Done: the changelog says newest notes come first, and tags.txt has all three counts." }] },
] };

/** A hub-side stand-in for the sandbox: runs a checkpoint's git script in one real folder, as the sandbox would in its /workspace. Only the checkpoint lib calls it. */
export function demoCheckpointSandbox(root: string): { exec: (i: { argv: string[]; env?: Record<string, string> }) => AsyncIterable<{ stream: "stdout" | "stderr"; text: string } | { exit: number }> } {
  return { exec: (i) => (async function* () {
    const run = Bun.spawn(i.argv, { cwd: root, stdout: "pipe", stderr: "pipe", env: { PATH: process.env.PATH ?? "", HOME: root, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0", ...(i.env ?? {}) } });
    const out = await new Response(run.stdout).text(); const exit = await run.exited;
    if (out) yield { stream: "stdout" as const, text: out };
    yield { exit };
  })() };
}

// The few hub library calls seedCodeChangesDemo makes. The modules are loaded by a built path on purpose: a literal import would pull the whole backend into the scripts
// typecheck (scripts/tsconfig.json), which checks it against the browser's library types and fails.
type HubLibs = {
  db: { db: { select(): { from(table: unknown): { all(): { id: string }[] } } } };
  schema: { people: unknown };
  store: { upsertPullRequest(person: { id: string }, value: Record<string, unknown>): unknown };
  watch: { partFor(row: unknown, headSha: string, state: string, stage: string, items: unknown): unknown };
  transcript: { listCodingMessages(personId: string, sessionId: string): { parts: { type: string }[] }[]; appendCodingMessage(value: { sessionId: string; personId: string; role: "system"; parts: unknown[] }): unknown };
  checkpoints: { listCheckpoints(sessionId: string): unknown[]; bindCheckpointSeam(sandbox: unknown, gateway: () => null): void; recordTurnCheckpoint(sessionId: string, personId: string, turnKey: string): Promise<unknown> };
};

/** Sage's two sessions for the pull request and rewind screens, written through the hub's own stores so the shapes cannot drift: one session with a stored pull request and a checks card
 * (one passed, one failed, one running), and one hub session whose folder is a real git repository with two turn checkpoints. Dev seed only; a second run changes nothing. The checkpoint
 * seam stays bound to the demo folder afterwards, so run it in the seeding process, not inside a serving hub. */
export async function seedCodeChangesDemo(db: Database, personId: string, dataDir: string): Promise<void> {
  if (process.env.MAIPAI_DEV_SEED !== "1") return;
  const codingRoot = demoCodingRoot(dataDir);
  if (!codingRoot) return;
  // The hub's libraries open the hub database named by the environment; the seeding process names this data folder before it loads them.
  process.env.MAIPAI_DATA_DIR ||= resolve(dataDir);
  const load = <T>(name: string) => import(`../backend/src/${name}`) as Promise<T>;
  const [{ db: hub }, { people }, store, watch, transcript, checkpoints] = await Promise.all([
    load<HubLibs["db"]>("db"), load<HubLibs["schema"]>("db/schema"), load<HubLibs["store"]>("lib/codingPullRequestStore"),
    load<HubLibs["watch"]>("lib/codingChecksWatch"), load<HubLibs["transcript"]>("lib/codingTranscript"), load<HubLibs["checkpoints"]>("lib/codingCheckpoints"),
  ]);
  const person = hub.select().from(people).all().find((p) => p.id === personId);
  if (!person) return;
  const now = Date.now();

  // 1. The pull request session: its stored pull request, then the checks card the watcher writes when a check fails.
  if (insertDemoSession(db, PR_DEMO, personId, now).changes > 0) {
    seedDemoProject(db, PR_DEMO, personId, now); insertDemoMessages(db, PR_DEMO, personId, now); seedWorkspaceChat(db, PR_DEMO, personId, now, null);
  }
  const items = [
    { name: "Unit tests", state: "passing" as const, link: null },
    { name: "Lint", state: "failing" as const, link: "https://example.com/bramble/notes/runs/1", detail: { title: "Lint found 2 problems", summary: "src/tags/TagsScreen.tsx has an unused import and a missing key.", annotations: [] } },
    { name: "Build", state: "pending" as const, link: null },
  ];
  const row = store.upsertPullRequest(person, { sessionId: PR_SESSION, connectionId: "gconn-demo", hostKind: "github", number: 42, url: PR_URL, draft: false, state: "open", headSha: PR_HEAD,
    checks: { state: "failing", items: items.map((i) => ({ name: i.name, state: i.state, ...(i.link ? { link: i.link } : {}) })) }, checkedAt: new Date(now).toISOString() });
  const written = transcript.listCodingMessages(personId, PR_SESSION).some((m) => m.parts.some((p) => p.type === "checks"));
  if (!written) transcript.appendCodingMessage({ sessionId: PR_SESSION, personId, role: "system", parts: [watch.partFor(row, PR_HEAD, "failing", "waiting", items)] });

  // 2. The rewind session: a hub session (no paired computer) in a real folder, two user turns, a checkpoint after each through the checkpoint library.
  if (checkpoints.listCheckpoints(REWIND_SESSION).length > 0) return;
  const folder = join(codingRoot, personId, "worktrees", "proj-demobramble", REWIND_SESSION);
  if (!existsSync(join(folder, ".git"))) {
    mkdirSync(folder, { recursive: true });
    demoGit(folder, ["init", "-q", "-b", "main"]);
    writeFileSync(join(folder, "sortNotes.txt"), "Notes are sorted by date, oldest first.\nPinned notes stay on top.\n"); writeFileSync(join(folder, "README.txt"), "Bramble notes: a small notes app.\n");
    demoGit(folder, ["add", "-A"]); demoGit(folder, ["commit", "-q", "-m", "Start the notes app"]);
  }
  checkpoints.bindCheckpointSeam(demoCheckpointSandbox(folder), () => null);
  const iso = (ms: number) => new Date(ms).toISOString();
  const rows: CodingMessageRow[] = REWIND_DEMO.messages.map((m, i) => ({ id: messageId(REWIND_SESSION, i), sessionId: REWIND_SESSION, personId, seq: i + 1, role: m.role, parts: m.parts, createdAt: iso(now - (REWIND_DEMO.minutesAgo + 5 - i) * 60_000), hlc: `${now}:${i}:codedemo` }));
  const turns = mapTranscriptToTurns(REWIND_SESSION, rows.map((r) => ({ seq: r.seq, role: r.role, parts: r.parts as { type: string }[], created_at: r.createdAt })));
  insertDemoSession(db, REWIND_DEMO, personId, now);
  seedDemoProject(db, REWIND_DEMO, personId, now);
  const put = (file: string, text: string) => writeFileSync(join(folder, file), text);
  insertDemoMessages(db, REWIND_DEMO, personId, now, 0, 2);
  put("sortNotes.txt", "Notes are shown newest first.\nPinned notes stay on top.\n"); put("tags.txt", "work: 4\nhome: 7\n");
  await checkpoints.recordTurnCheckpoint(REWIND_SESSION, personId, turns[0]!.key);
  insertDemoMessages(db, REWIND_DEMO, personId, now, 2, 4);
  put("CHANGELOG.txt", "Newest notes come first.\n"); put("tags.txt", "work: 4\nhome: 7\nschool: 2\n"); put("README.txt", "Bramble notes: a small notes app with tags.\n");
  await checkpoints.recordTurnCheckpoint(REWIND_SESSION, personId, turns[1]!.key);
  seedWorkspaceChat(db, REWIND_DEMO, personId, now, null);
}
