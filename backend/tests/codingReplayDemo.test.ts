// P1-DEMO-01 and P1-DEMO-02: a replay agent that plays scripted events with no engine, and the demo Code sessions the dev workbench seeds for Sage.
import { afterEach, describe, expect, test } from "bun:test";
import { sqlite } from "@/db";
import { codingSessionRefusal, createCodingSession, listCodingEnvironments, listCodingSessions, settleSessionsAtStartup } from "@/lib/codingSessions";
import { setCodingRuntime, submitTurn, turnFinished, __resetCodingTurnsForTests } from "@/lib/codingTurns";
import { answerHostRequest, pendingRequestsFor } from "@/lib/codingBridge";
import { listCodingMessages } from "@/lib/codingTranscript";
import { createReplayAgent, markReplayServing } from "@/lib/codingReplay";
import { ensureWorkspaceConversationsFor } from "@/lib/codeWorkspaceConversations";
import { listConversationPage, listConversationTurnsPage } from "@/lib/conversationHistory";
import { seedCodeDemoSessions, seedDemoChats } from "../../scripts/seedCodeDemo";
import { fakeSandbox } from "./codingFakes";
import { input, owner, person, settled, startRig } from "./codingRig";

let rig: ReturnType<typeof startRig>;
afterEach(() => { rig?.restore(); delete process.env.MAIPAI_DEV_SEED; markReplayServing(false); });

describe("the replay coding agent", () => {
  test("plays prose, a search, commands, a file change, a plan and a question, then holds on the approval until it is answered", async () => {
    rig = startRig();
    setCodingRuntime({ agent: createReplayAgent(), sandbox: fakeSandbox().sandbox });
    const a = owner(); const s = createCodingSession(a, input({ mode: "ask" }));
    const sent = submitTurn(a, s.id, "tidy the notes page"); await settled();
    const pending = pendingRequestsFor(a.id, s.id);
    expect(pending.length).toBe(1);
    answerHostRequest(a, s.id, pending[0]!.request_id, "allow");
    await turnFinished(sent.turn_id);
    const parts = listCodingMessages(a.id, s.id).flatMap((m) => m.parts);
    const types = new Set(parts.map((p) => p.type));
    for (const t of ["text", "plan", "search", "tool", "approval", "question"]) expect(types.has(t as never)).toBe(true);
    expect(parts.filter((p) => p.type === "tool").length).toBeGreaterThanOrEqual(3);
    expect(JSON.stringify(parts)).not.toMatch(/\/Users\/|\/home\/[a-z]/);
  });
  test("the same script plays the same parts every time", async () => {
    const run = async () => {
      rig = startRig(); setCodingRuntime({ agent: createReplayAgent(), sandbox: fakeSandbox().sandbox });
      const a = owner(); const s = createCodingSession(a, input({ mode: "auto_edit", confirm: "allow" }));
      const sent = submitTurn(a, s.id, "go"); await settled(); await turnFinished(sent.turn_id);
      const out = listCodingMessages(a.id, s.id).filter((m) => m.role === "agent").flatMap((m) => m.parts).map((p) => p.type);
      rig.restore(); return out;
    };
    expect(await run()).toEqual(await run());
  });
});

describe("the demo Code sessions", () => {
  test("seed nothing without the dev seed flag; with it, an active, a done and a failed session for Sage, in two projects on one computer", () => {
    rig = startRig(); const sage = owner();
    delete process.env.MAIPAI_DEV_SEED;
    seedCodeDemoSessions(sqlite, sage.id);
    expect(listCodingSessions(sage)).toEqual([]);
    process.env.MAIPAI_DEV_SEED = "1";
    seedCodeDemoSessions(sqlite, sage.id); seedCodeDemoSessions(sqlite, sage.id);
    const sessions = listCodingSessions(sage);
    expect(sessions.length).toBeGreaterThanOrEqual(6);
    const states = sessions.map((x) => x.state);
    expect(states).toContain("needs_you"); expect(states).toContain("done"); expect(states).toContain("failed");
    const rows = sqlite.query("SELECT environment_id AS env, computer_folder AS folder FROM coding_sessions WHERE person_id = ?").all(sage.id) as { env: string; folder: string }[];
    expect(new Set(rows.map((r) => r.env)).size).toBe(1);
    expect(new Set(rows.map((r) => r.folder)).size).toBe(2);
    const active = sessions.find((x) => x.state === "needs_you")!;
    const parts = listCodingMessages(sage.id, active.id).flatMap((m) => m.parts);
    const types = new Set(parts.map((p) => p.type));
    for (const t of ["text", "tool", "approval", "question", "plan", "changes"]) expect(types.has(t as never)).toBe(true);
    expect(parts.some((p) => p.type === "text" && p.author?.kind === "companion")).toBe(true);
    expect(parts.some((p) => p.type === "image" && p.author?.kind === "companion" && p.action === "add_to_project" && p.src.startsWith("/chat-art/"))).toBe(true);
    expect(parts.some((p) => p.type === "tool" && p.tool === "file_write" && /^[-+@]/m.test(p.output ?? ""))).toBe(true);
    const chat = sqlite.query("SELECT id, title FROM conversations WHERE coding_session_id = ?").get("csess-demohandoff") as { id: string; title: string } | null;
    expect(chat?.id).toBe("conv-demohandoff");
    expect((sqlite.query("SELECT count(*) AS n FROM conversation_turns WHERE conversation_id = ?").get(chat!.id) as { n: number }).n).toBe(3);
    expect(JSON.stringify(listCodingMessages(sage.id, "csess-demohandoff"))).toContain("handed this to a coding agent");
    const failed = sessions.find((x) => x.state === "failed")!;
    expect(listCodingMessages(sage.id, failed.id).flatMap((m) => m.parts).some((p) => p.type === "stopped")).toBe(true);
    expect(JSON.stringify([sessions, parts])).not.toMatch(/\/Users\/|\/home\/[a-z]/);
  });
});

describe("who sees coding in the demo", () => {
  test("only an adult has Code; a teen and a child are refused, and the demo writes nothing for them", () => {
    rig = startRig(); const sage = owner(); const teen = person("teen"); const kid = person("child");
    process.env.MAIPAI_DEV_SEED = "1"; seedCodeDemoSessions(sqlite, sage.id);
    expect(codingSessionRefusal(sage)).toBeNull();
    expect(codingSessionRefusal(teen)).not.toBeNull(); expect(codingSessionRefusal(kid)).not.toBeNull();
    expect(listCodingSessions(teen)).toEqual([]); expect(listCodingSessions(kid)).toEqual([]);
  });
});

describe("the demo sub-sessions", () => {
  test("two parents: a local one with three children (Codex working, Claude Code needing approval, local done) and a Claude Code one with a native helper and a local child", () => {
    rig = startRig(); const sage = owner(); process.env.MAIPAI_DEV_SEED = "1";
    seedCodeDemoSessions(sqlite, sage.id); seedCodeDemoSessions(sqlite, sage.id);
    const all = listCodingSessions(sage) as unknown as { id: string; state: string; parent_session_id: string | null; agent_kind: string }[];
    const kids = (parent: string) => all.filter((s) => s.parent_session_id === parent);
    const a = all.find((s) => s.id === "csess-demopara")!; const b = all.find((s) => s.id === "csess-demoparb")!;
    expect([a.parent_session_id, a.agent_kind]).toEqual([null, "local"]); expect([b.parent_session_id, b.agent_kind]).toEqual([null, "claude_code"]);
    expect(kids(a.id).map((s) => [s.agent_kind, s.state]).sort()).toEqual([["claude_code", "needs_you"], ["codex", "working"], ["local", "done"]]);
    expect(kids(b.id).map((s) => s.agent_kind).sort()).toEqual(["claude_helper", "local"]);
    expect(all.filter((s) => !s.parent_session_id && !["csess-demopara", "csess-demoparb"].includes(s.id)).every((s) => s.agent_kind === "local")).toBe(true);
    expect(sqlite.query("SELECT count(*) AS n FROM coding_sessions WHERE person_id != ?").get(sage.id)).toEqual({ n: 0 });
  });
});

describe("the demo sessions as chat rows", () => {
  test("every demo session has exactly one workspace chat with the companion, its turns, and one turn-part row per message; nothing is left for the lazy creator", () => {
    rig = startRig(); const sage = owner(); process.env.MAIPAI_DEV_SEED = "1";
    seedCodeDemoSessions(sqlite, sage.id, "clover"); seedCodeDemoSessions(sqlite, sage.id, "clover");
    const ids = (sqlite.query("SELECT id FROM coding_sessions WHERE person_id = ?").all(sage.id) as { id: string }[]).map((r) => r.id);
    expect(ids.length).toBe(13);
    for (const id of ids) {
      const chats = sqlite.query("SELECT id, companion_id AS c, untrusted AS u FROM conversations WHERE coding_session_id = ?").all(id) as { id: string; c: string; u: number }[];
      expect(chats.length).toBe(1); expect(chats[0]!.c).toBe("clover"); expect(chats[0]!.u).toBe(1);
      const messages = (sqlite.query("SELECT count(*) AS n FROM coding_messages WHERE session_id = ?").get(id) as { n: number }).n;
      const parts = (sqlite.query("SELECT count(*) AS n FROM conversation_turn_parts WHERE turn_id IN (SELECT id FROM conversation_turns WHERE conversation_id = ?)").get(chats[0]!.id) as { n: number }).n;
      expect(parts).toBe(messages);
    }
    expect(ensureWorkspaceConversationsFor(sage)).toBe(0);
  });
});

describe("the demo states survive a restart", () => {
  const EXPECTED: Record<string, string> = {
    "csess-demoactive": "needs_you", "csess-demopara": "working", "csess-demoparb": "working", "csess-demopara1": "working", "csess-demopara2": "needs_you",
    "csess-demoparb1": "working", "csess-demofailed": "failed", "csess-demodone": "done", "csess-demoidlea": "idle", "csess-demoidleb": "done", "csess-demohandoff": "idle",
    "csess-demopara3": "done", "csess-demoparb2": "done",
  };
  test("the list reports the seeded states, and a hub start does not settle a demo session; a real busy session still settles", () => {
    rig = startRig(); const sage = owner(); process.env.MAIPAI_DEV_SEED = "1";
    seedCodeDemoSessions(sqlite, sage.id, "clover");
    const real = createCodingSession(sage, input({ mode: "ask" }));
    sqlite.query("UPDATE coding_sessions SET state = 'working' WHERE id = ?").run(real.id);
    const read = () => Object.fromEntries(listCodingSessions(sage).map((x) => [x.id, x.state]));
    expect(read()).toMatchObject(EXPECTED);
    settleSessionsAtStartup(); settleSessionsAtStartup();
    expect(read()).toMatchObject(EXPECTED);
    expect(read()[real.id]).toBe("idle");
  });
});

describe("the demo ordinary chats", () => {
  test("Sage's list mixes plain, picture, song and voice chats with the code ones, over three days; the teen and the child get ordinary chats only", () => {
    rig = startRig(); const sage = owner(); const teen = person("teen"); const kid = person("child"); process.env.MAIPAI_DEV_SEED = "1";
    seedCodeDemoSessions(sqlite, sage.id, "clover");
    seedDemoChats(sqlite, { sage: sage.id, marlow: teen.id, nova: kid.id }, { id: "clover", name: "Clover" });
    seedDemoChats(sqlite, { sage: sage.id, marlow: teen.id, nova: kid.id }, { id: "clover", name: "Clover" });
    const items = listConversationPage(sage, undefined, undefined, {}).items as unknown as { title: string; last_kind: string; created_at: string; companion_id: string | null; last_turn_at: string | null }[];
    const byTitle = Object.fromEntries(items.map((i) => [i.title, i.last_kind]));
    expect(byTitle["Dishwasher research"]).toBe("chat"); expect(byTitle["Weekend menu"]).toBe("chat"); expect(byTitle["Birthday card picture"]).toBe("picture");
    expect(byTitle["A song about the lake"]).toBe("song"); expect(byTitle["Voice note on the way home"]).toBe("voice"); expect(byTitle["Sort the notes newest first"]).toBe("code");
    expect(items.filter((i) => i.title === "Dishwasher research").length).toBe(1);
    expect(items.filter((i) => i.last_kind === "picture").length).toBeGreaterThanOrEqual(2);
    const days = new Set(items.filter((i) => i.last_kind !== "code").map((i) => (i.last_turn_at ?? "").slice(0, 10)));
    expect(days.size).toBeGreaterThanOrEqual(3);
    for (const who of [teen, kid]) {
      const own = listConversationPage(who, undefined, undefined, {}).items as unknown as { last_kind: string; coding_session_id: string | null }[];
      expect(own.length).toBeGreaterThanOrEqual(5); expect(own.every((i) => i.coding_session_id === null)).toBe(true);
      const kinds = own.map((i) => i.last_kind);
      expect(kinds.filter((k) => k === "chat").length).toBeGreaterThanOrEqual(3); expect(kinds).toContain("picture"); expect(kinds.some((k) => k === "song" || k === "video")).toBe(true);
    }
    const turn = sqlite.query("SELECT answered_by FROM conversation_turns WHERE conversation_id IN (SELECT id FROM conversations WHERE title = 'Dishwasher research')").get() as { answered_by: string };
    expect(JSON.parse(turn.answered_by).companion_id).toBe("clover");
  });
});

describe("the demo conversation ids are stable", () => {
  test("seeding into two fresh hubs, and again on top, gives the same conversation ids: none is random", () => {
    const seedAll = () => {
      rig = startRig(); const sage = owner(); const teen = person("teen"); const kid = person("child"); process.env.MAIPAI_DEV_SEED = "1";
      const run = () => { seedCodeDemoSessions(sqlite, sage.id, "clover"); seedDemoChats(sqlite, { sage: sage.id, marlow: teen.id, nova: kid.id }, { id: "clover", name: "Clover" }); };
      run(); run();
      const ids = (sqlite.query("SELECT id FROM conversations ORDER BY id").all() as { id: string }[]).map((r) => r.id);
      rig.restore(); return ids;
    };
    const first = seedAll(); const second = seedAll();
    expect(first.length).toBeGreaterThanOrEqual(13 + 14);
    expect(second).toEqual(first);
    expect(first.every((id) => /^conv-demo[a-z0-9]+$/.test(id))).toBe(true);
  });
});

describe("the demo sessions' Changes tab", () => {
  test("the changes route answers for a demo session on another computer with per-file counts and the unified diff; a real computer session never gets the demo answer", async () => {
    rig = startRig(); const sage = owner(); process.env.MAIPAI_DEV_SEED = "1"; markReplayServing();
    seedCodeDemoSessions(sqlite, sage.id, "clover");
    const { OpenAPIHono } = await import("@hono/zod-openapi"); const { codingSessionsRoutes } = await import("@/routes/codingSessions"); const { createHash } = await import("node:crypto");
    const { sessions } = await import("@/db/schema"); const { db } = await import("@/db");
    db.insert(sessions).values({ id: "auth-demo", personId: sage.id, tokenHash: createHash("sha256").update("tok-demo").digest("hex"), expiresAt: new Date(Date.now() + 3_600_000).toISOString(), createdAt: new Date().toISOString(), lastSeenAt: new Date().toISOString() } as never).run();
    const app = new OpenAPIHono(); app.route("/api/code/sessions", codingSessionsRoutes);
    const get = (id: string) => app.request(`/api/code/sessions/${id}/changes`, { headers: { cookie: "session=tok-demo" } });
    const res = await get("csess-demoactive"); expect(res.status).toBe(200);
    const body = await res.json() as { available: boolean; files: { path: string; additions: number; deletions: number }[]; diff: string };
    expect(body.available).toBe(true);
    expect(body.files.find((f) => f.path === "src/notes/sortNotes.ts")).toMatchObject({ additions: 1, deletions: 1 });
    expect(body.diff).toContain("-    .sort((a, b) => a.createdAt - b.createdAt);");
    expect(body.diff).toContain("+    .sort((a, b) => b.createdAt - a.createdAt);");
    for (const id of ["csess-demopara1", "csess-demopara2", "csess-demoparb1", "csess-demoparb2"]) {
      const r = await (await get(id)).json() as { files: { additions: number; deletions: number }[]; diff: string };
      expect(r.files.length).toBeGreaterThan(0); expect(r.diff.length).toBeGreaterThan(0);
    }
    const stored = JSON.parse((sqlite.query("SELECT changes FROM coding_sessions WHERE id = 'csess-demoactive'").get() as { changes: string }).changes) as { files: number; additions: number; deletions: number };
    expect(stored.files).toBe(body.files.length); expect(stored.additions).toBe(body.files.reduce((n, f) => n + f.additions, 0));
    sqlite.query("UPDATE coding_sessions SET provenance = 'real' WHERE id = 'csess-demodone'").run();
    const real = await get("csess-demodone"); expect(real.status).toBe(200); // computer sessions have their own change list now; with no recorded turns there is nothing to show
    expect(await real.json()).toEqual({ available: false, files: [], diff: "", truncated: false });
    expect((await app.request("/api/code/sessions/csess-demodone/files", { headers: { cookie: "session=tok-demo" } })).status).toBe(409);
  });
});

describe("the demo projects behind the New screen's project row", () => {
  test("the environments answer lists Sage's demo computer online with three folders; the teen and the child get none; without the replay agent it stays offline", () => {
    rig = startRig(); const sage = owner(); const teen = person("teen"); const kid = person("child"); process.env.MAIPAI_DEV_SEED = "1";
    seedCodeDemoSessions(sqlite, sage.id, "clover");
    const computerOf = (p: { id: string }) => (listCodingEnvironments(p).find((e) => e.id.startsWith("computer:")) as { computer: string; online?: boolean; folders?: string[] } | undefined);
    expect(computerOf(sage)).toBeUndefined();
    markReplayServing();
    const mine = computerOf(sage)!;
    expect(mine.computer).toBe("Indigo Studio"); expect(mine.online).toBe(true);
    expect(mine.folders).toEqual(["bramble-notes", "clover-site", "willow-docs"]);
    expect(computerOf(teen)).toBeUndefined(); expect(computerOf(kid)).toBeUndefined();
  });
});

describe("the demo running steps' clocks", () => {
  test("no working or needs-you demo session has a user message older than five minutes at seed or after a hub start hours later", () => {
    rig = startRig(); const sage = owner(); process.env.MAIPAI_DEV_SEED = "1";
    seedCodeDemoSessions(sqlite, sage.id, "clover");
    const worstAge = () => {
      const rows = sqlite.query("SELECT m.created_at AS at FROM coding_messages m JOIN coding_sessions s ON s.id = m.session_id WHERE s.provenance = 'dev-seed' AND s.state IN ('working','needs_you') AND m.role = 'user'").all() as { at: string }[];
      expect(rows.length).toBeGreaterThan(0);
      return Math.max(...rows.map((r) => Date.now() - Date.parse(r.at)));
    };
    expect(worstAge()).toBeLessThan(5 * 60_000);
    const stale = new Date(Date.now() - 25 * 60_000).toISOString();
    sqlite.query("UPDATE coding_messages SET created_at = ? WHERE session_id LIKE 'csess-demo%'").run(stale);
    settleSessionsAtStartup();
    expect(worstAge()).toBeLessThan(5 * 60_000);
    const states = (sqlite.query("SELECT DISTINCT state FROM coding_sessions WHERE provenance = 'dev-seed'").all() as { state: string }[]).map((r) => r.state);
    expect(states).toContain("working");
  });
});

describe("the demo project with real worktrees to sync", () => {
  test("proj-demobramble has a clean-update worktree (1 ahead, 2 behind) and a conflicting one, both real git folders under the data folder; seeding twice changes nothing", async () => {
    const { mkdtempSync, existsSync, realpathSync } = await import("node:fs"); const { tmpdir } = await import("node:os"); const { join, sep } = await import("node:path");
    const { seedCodeDemoProject } = await import("../../scripts/seedCodeDemo");
    const { worktreeSyncStatus, updateWorktreeFromBase, listWorktrees, worktreeDirFor } = await import("@/lib/codingProjects");
    rig = startRig(); const sage = owner(); process.env.MAIPAI_DEV_SEED = "1";
    const dataDir = realpathSync(mkdtempSync(join(tmpdir(), "maipai-demo-proj-"))); const saved = process.env.MAIPAI_CODING_ROOT; process.env.MAIPAI_CODING_ROOT = join(dataDir, "coding");
    try {
      seedCodeDemoProject(sqlite, sage.id, dataDir); seedCodeDemoProject(sqlite, sage.id, dataDir);
      const list = await listWorktrees(sage, "proj-demobramble");
      expect(list.map((w) => w.id).sort()).toEqual(["wtree-democlean", "wtree-democonflict"]);
      for (const w of list) { expect(w.exists).toBe(true); expect(worktreeDirFor(sage, "proj-demobramble", w.id).startsWith(dataDir + sep)).toBe(true); expect(existsSync(worktreeDirFor(sage, "proj-demobramble", w.id))).toBe(true); }
      const clean = await worktreeSyncStatus(sage, "proj-demobramble", "wtree-democlean");
      expect(clean).toMatchObject({ base_branch: "main", ahead: 1, behind: 2, uncommitted: false, in_progress: null });
      const bad = await updateWorktreeFromBase(sage, "proj-demobramble", "wtree-democonflict", {});
      expect(bad.result).toBe("conflicts"); expect(bad.files).toEqual(["sortNotes.txt"]); expect(bad.aborted).toBe(true);
      const ok = await updateWorktreeFromBase(sage, "proj-demobramble", "wtree-democlean", {});
      expect(ok.result).toBe("updated");
      expect(await worktreeSyncStatus(sage, "proj-demobramble", "wtree-democlean")).toMatchObject({ behind: 0 });
      expect((sqlite.query("SELECT count(*) AS n FROM coding_worktrees WHERE project_id = 'proj-demobramble'").get() as { n: number }).n).toBe(2);
    } finally { if (saved === undefined) delete process.env.MAIPAI_CODING_ROOT; else process.env.MAIPAI_CODING_ROOT = saved; }
  }, 60_000);
  test("a coding root outside the data folder seeds nothing", async () => {
    const { mkdtempSync, realpathSync } = await import("node:fs"); const { tmpdir } = await import("node:os"); const { join } = await import("node:path");
    const { seedCodeDemoProject } = await import("../../scripts/seedCodeDemo");
    rig = startRig(); const sage = owner(); process.env.MAIPAI_DEV_SEED = "1";
    const dataDir = realpathSync(mkdtempSync(join(tmpdir(), "maipai-demo-proj-"))); const other = realpathSync(mkdtempSync(join(tmpdir(), "maipai-elsewhere-")));
    const saved = process.env.MAIPAI_CODING_ROOT; process.env.MAIPAI_CODING_ROOT = other;
    try { seedCodeDemoProject(sqlite, sage.id, dataDir); expect((sqlite.query("SELECT count(*) AS n FROM coding_projects").get() as { n: number }).n).toBe(0); }
    finally { if (saved === undefined) delete process.env.MAIPAI_CODING_ROOT; else process.env.MAIPAI_CODING_ROOT = saved; }
  });
});

describe("the demo chats open", () => {
  test("every seeded chat's turns route answers 200 with its seeded turns for its own person, with no engine (the film chat has none by design)", async () => {
    rig = startRig(); const sage = owner(); const teen = person("teen"); const kid = person("child"); process.env.MAIPAI_DEV_SEED = "1";
    seedCodeDemoSessions(sqlite, sage.id, "clover");
    seedDemoChats(sqlite, { sage: sage.id, marlow: teen.id, nova: kid.id }, { id: "clover", name: "Clover" });
    const { OpenAPIHono } = await import("@hono/zod-openapi"); const { conversationsRoutes } = await import("@/routes/conversations"); const { createHash } = await import("node:crypto");
    const { sessions } = await import("@/db/schema"); const { db } = await import("@/db");
    const app = new OpenAPIHono(); app.route("/api/conversations", conversationsRoutes);
    const chats = sqlite.query("SELECT id, person_id AS p FROM conversations WHERE id LIKE 'conv-demochat%'").all() as { id: string; p: string }[];
    expect(chats.length).toBeGreaterThanOrEqual(15);
    for (const who of [sage, teen, kid]) db.insert(sessions).values({ id: `auth-${who.id}`, personId: who.id, tokenHash: createHash("sha256").update(`tok-${who.id}`).digest("hex"), expiresAt: new Date(Date.now() + 3_600_000).toISOString(), createdAt: new Date().toISOString(), lastSeenAt: new Date().toISOString() } as never).run();
    for (const chat of chats) {
      const res = await app.request(`/api/conversations/${chat.id}/turns?limit=50`, { headers: { cookie: `session=tok-${chat.p}` } });
      const body = await res.text();
      expect([chat.id, res.status, res.status === 200 ? "" : body]).toEqual([chat.id, 200, ""]);
      const turns = (JSON.parse(body) as { turns: unknown[] }).turns;
      const film = (sqlite.query("SELECT count(*) AS n FROM conversation_turns WHERE conversation_id = ? AND plugin_id = 'film'").get(chat.id) as { n: number }).n > 0;
      if (!film) expect(turns.length).toBeGreaterThan(0);
    }
  });
});

describe("the demo pull request session and the rewind session", () => {
  test("one session has a stored pull request and a checks part (passed, failed, running); one hub session has two real checkpoints and a restore preview that lists files; a second seed adds nothing", async () => {
    const { mkdtempSync, realpathSync } = await import("node:fs"); const { tmpdir } = await import("node:os"); const { join } = await import("node:path");
    const { seedCodeDemoProject, seedCodeChangesDemo } = await import("../../scripts/seedCodeDemo");
    const { pullRequestWireForSession } = await import("@/lib/codingPullRequestStore");
    const { listCheckpoints, previewRestore } = await import("@/lib/codingCheckpoints");
    rig = startRig(); const sage = owner(); process.env.MAIPAI_DEV_SEED = "1";
    const dataDir = realpathSync(mkdtempSync(join(tmpdir(), "maipai-demo-chg-"))); const saved = process.env.MAIPAI_CODING_ROOT; process.env.MAIPAI_CODING_ROOT = join(dataDir, "coding");
    try {
      seedCodeDemoSessions(sqlite, sage.id); seedCodeDemoProject(sqlite, sage.id, dataDir);
      await seedCodeChangesDemo(sqlite, sage.id, dataDir); await seedCodeChangesDemo(sqlite, sage.id, dataDir);
      const pr = pullRequestWireForSession(sage.id, "csess-demopr");
      expect(pr).toMatchObject({ number: 42, draft: false, state: "open" });
      expect(pr!.url.startsWith("https://example.com/")).toBe(true);
      expect(pr!.checks!.items.map((i) => i.state).sort()).toEqual(["failing", "passing", "pending"]);
      expect((sqlite.query("SELECT count(*) AS n FROM coding_pull_requests").get() as { n: number }).n).toBe(1);
      const parts = listCodingMessages(sage.id, "csess-demopr").flatMap((m) => m.parts).filter((p) => p.type === "checks");
      expect(parts).toHaveLength(1);
      expect(parts[0]).toMatchObject({ type: "checks", status: "waiting", state: "failing", pull_request: 42 });
      expect((parts[0] as { items: { state: string }[] }).items.map((i) => i.state).sort()).toEqual(["failing", "passing", "pending"]);
      const session = sqlite.query("SELECT environment_id AS e FROM coding_sessions WHERE id = 'csess-demorewind'").get() as { e: string };
      expect(session.e.startsWith("cenv-pc")).toBe(false);
      const marks = listCheckpoints("csess-demorewind");
      expect(marks.length).toBeGreaterThanOrEqual(2);
      expect(new Set(marks.map((c) => c.message_id)).size).toBe(marks.length);
      const preview = await previewRestore("csess-demorewind", marks[0]!.id);
      expect(preview.files.length).toBeGreaterThanOrEqual(1);
      // The session wire (spec shape: environment id pattern, checkpoint list) accepts both sessions, so the Code list and the session route answer instead of failing with a ZodError.
      const listed = listCodingSessions(sage).map((x) => x.id);
      expect(listed).toContain("csess-demopr"); expect(listed).toContain("csess-demorewind");
      const users = listCodingMessages(sage.id, "csess-demorewind").filter((m) => m.role === "user");
      expect(users).toHaveLength(2);
    } finally { if (saved === undefined) delete process.env.MAIPAI_CODING_ROOT; else process.env.MAIPAI_CODING_ROOT = saved; }
  }, 60_000);
});
