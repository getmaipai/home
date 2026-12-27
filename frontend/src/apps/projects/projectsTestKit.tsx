// Shared fixtures for the Projects screen tests: a small fake of the hub's /api/code/projects routes, as plain data, with every call recorded.
import { mock } from "bun:test";
import type { ReactElement } from "react";
import { render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { TooltipProvider } from "@maipai/ui/src/ui/tooltip";
import type { Roster } from "@/lib/api";
import type { CodeSession } from "@/apps/code/codeApi";
import type { ProjectWire, WorktreeWire } from "./projectsApi";

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
export const session = (id: string, title: string, state: CodeSession["state"], minutes: number, files = 0): CodeSession => ({
  id, title, state, environment_id: "cenv-pcdemoindigo01", mode: "ask", repo: { kind: "none", base_branch: "main", work_branch: "code/demo" },
  changes: { files, additions: files * 4, deletions: files }, last_activity_at: minutesAgo(minutes),
});
export const SESSIONS: CodeSession[] = [
  session("csess-demoactive", "Sort the notes newest first", "needs_you", 3, 2),
  session("csess-demodone", "Add a dark theme to the site header", "done", 190, 3),
  session("csess-demofailed", "Move the contact form to the new mail host", "failed", 75),
];
const project = (id: string, name: string, kind: ProjectWire["kind"], remote: string | null): ProjectWire => ({ id, name, kind, computer_id: null, computer_name: "Home Hub", path: `projects/${name}`, remote_url: remote, default_branch: "main", current_branch: kind === "repo" ? "main" : null, created_at: "2026-12-01T00:00:00.000Z" });
export const PROJECTS: ProjectWire[] = [
  project("proj-bramble", "bramble-notes", "repo", "https://example.com/example/bramble-notes.git"),
  project("proj-clover", "clover-site", "repo", "https://example.com/example/clover-site.git"),
  project("proj-plain", "plain-folder", "folder", null),
];
export const worktree = (id: string, projectId: string, sessionId: string | null, branch: string, over: Partial<WorktreeWire> = {}): WorktreeWire => ({
  id, project_id: projectId, session_id: sessionId, branch, base_branch: "main", state: "active", exists: true, checkpoints: [], pushed_at: null, created_at: minutesAgo(200), finished_at: null, ...over,
});
export const WORKTREES: WorktreeWire[] = [
  worktree("wtree-a", "proj-bramble", "csess-demoactive", "maipai/sort-the-notes-newest-first"),
  worktree("wtree-b", "proj-clover", "csess-demodone", "maipai/add-a-dark-theme-to-the-site-h", { state: "finished", exists: false }),
  worktree("wtree-c", "proj-clover", "csess-demofailed", "maipai/move-the-contact-form-to-the-new", { exists: false }),
];
export const person = (): Roster => ({ id: "person-sage", display_name: "Sage", nickname: null, role: "owner", avatar_seed: "person-sage", source: "hub", local_only: false, created_at: "2026-09-04T00:00:00.000Z", updated_at: "2026-09-04T00:00:00.000Z", deleted_at: null, enabled: true, guest_expires_at: null, controls: null, memorialized_at: null, hlc: "1788000000000:0:test", hasSecret: true, age_band: "adult" } as Roster);

export interface Call { method: string; path: string; body: Record<string, unknown> | null }
export interface FakeHub { fetch: typeof fetch; calls: Call[]; reply: (match: string, status: number, body: unknown) => void }

/** The hub as the screens see it. `allowed: false` is a person whose Coding is off. `reply("POST /api/code/projects/proj-bramble/cleanup", 409, {...})` overrides one route. */
export function fakeHub(allowed = true, projects: ProjectWire[] = PROJECTS, worktrees: WorktreeWire[] = WORKTREES): FakeHub {
  const calls: Call[] = []; const overrides = new Map<string, { status: number; body: unknown }>();
  const live = { projects: [...projects] };
  const fetcher = mock(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(typeof input === "string" ? input : input.toString(), "http://hub.example.com").pathname;
    const method = (init?.method ?? "GET").toUpperCase();
    const body = typeof init?.body === "string" ? JSON.parse(init.body) as Record<string, unknown> : null;
    calls.push({ method, path, body });
    const forced = overrides.get(`${method} ${path}`);
    if (forced) return Response.json(forced.body, { status: forced.status });
    if (path === "/api/settings/coding-access") return Response.json({ allowed, can_create: allowed });
    if (!allowed) return Response.json({ error: "Not allowed" }, { status: 403 });
    if (path === "/api/code/sessions") return Response.json(SESSIONS);
    if (path === "/api/code/projects" && method === "GET") return Response.json({ projects: live.projects });
    if (path === "/api/code/projects" && method === "POST") {
      const made = project("proj-new", String(body?.name ?? body?.path), body?.init ? "repo" : "folder", null); live.projects.push(made); return Response.json(made, { status: 201 });
    }
    if (path === "/api/code/projects/clone" && method === "POST") {
      const made = project("proj-cloned", String(body?.name ?? "garden-log"), "repo", String(body?.url)); live.projects.push(made); return Response.json(made, { status: 201 });
    }
    const m = /^\/api\/code\/projects\/([^/]+)(?:\/(.*))?$/.exec(path);
    if (m) {
      const [, id, rest = ""] = m;
      if (rest === "worktrees") return Response.json({ worktrees: worktrees.filter((w) => w.project_id === id) });
      if (rest === "branches") return Response.json({ branches: [{ name: "main", current: true, sha: "a1b2c3d", ahead: 0, behind: 0, worktree_id: null }, { name: "maipai/sort-the-notes-newest-first", current: false, sha: "d4e5f6a", ahead: 2, behind: 0, worktree_id: "wtree-a" }] });
      if (rest === "cleanup") return Response.json({ removed: ["wtree-b"], kept: [{ id: "wtree-c", reason: "It has changes that are not committed." }], branches_kept: [] });
      if (/^worktrees\/[^/]+\/changes$/.test(rest)) return Response.json({ files: [{ path: "src/notes.ts", status: "modified", additions: 8, deletions: 2, binary: false }], additions: 8, deletions: 2 });
      if (/^worktrees\/[^/]+\/commit$/.test(rest)) return Response.json({ sha: "abc1234" });
      if (/^worktrees\/[^/]+\/checkpoints$/.test(rest) && method === "POST") return Response.json({ id: "cp-1", at: new Date().toISOString(), label: "Checkpoint", files: 1 }, { status: 201 });
      if (/^worktrees\/[^/]+\/undo\/preview/.test(rest)) return Response.json({ files: ["src/notes.ts"], count: 1, commits: 1 });
      if (/^worktrees\/[^/]+\/(undo|push|finish)$/.test(rest)) return Response.json({});
      if (rest === "" && method === "GET") { const found = live.projects.find((p) => p.id === id); return found ? Response.json(found) : Response.json({ error: "That project was not found. It may have been removed." }, { status: 404 }); }
    }
    return Response.json({});
  }) as unknown as typeof fetch;
  return { fetch: fetcher, calls, reply: (match, status, body) => { overrides.set(match, { status, body }); } };
}

export function renderAt(ui: ReactElement, path: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><TooltipProvider><MemoryRouter initialEntries={[path]}>{ui}</MemoryRouter></TooltipProvider></QueryClientProvider>);
}
