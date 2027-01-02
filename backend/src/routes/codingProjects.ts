// CODE-PROJECT-01 (Phase 2 track 7, decision 13): /api/code/projects. Thin: every rule lives in lib/codingProjects.ts (access, folders, git). Each route needs a
// signed-in person and reads only that person's own projects; an unknown or foreign id is the same not-found. A refusal says what went wrong and what to do.
import { createRoute, z, type RouteConfig } from "@hono/zod-openapi";
import { sharedRead } from "@/lib/sharedRead";
import { apiRouter, errorResponses } from "@/lib/openapi";
import { requireAuth } from "@/middleware/auth";
import { CodingSessionError } from "@/lib/codingSessions";
import { noteBranchPushed } from "@/lib/codingChecksWatch"; // CODE-PR-05: a push starts the checks watch
import {
  addCheckpoint, addProject, cleanupProject, cloneProject, commitWorktree, createWorktree, createWorktreePullRequest, finishWorktree, getProject, getWorktree, listCheckpoints, listProjects, listWorktrees,
  abortWorktreeSync, fetchWorktreeBase, projectBranches, pushWorktree, updateWorktreeFromBase, worktreeSyncStatus, removeProject, removeWorktreeFor, undoToCheckpoint, previewUndo, worktreeChanges, worktreeForSession,
} from "@/lib/codingProjects";

export const codingProjectsRoutes = apiRouter();

const STATUS = { not_allowed: 403, not_found: 404, bad_input: 400, busy: 409 } as const;
const failure = (e: unknown): { status: 400 | 403 | 404 | 409; error: string } | null => (e instanceof CodingSessionError ? { status: STATUS[e.code], error: e.message } : null);
const errors = { 400: "The request is not valid", 401: "Not signed in", 403: "Not allowed", 404: "Not found", 409: "Not possible right now (the error says why and what to do)" };
const projectId = z.string().regex(/^proj-[a-z0-9]{6,}$/);
const wtreeId = z.string().regex(/^wtree-[a-z0-9]{6,}$/);
const P = z.object({ id: projectId });
const W = z.object({ id: projectId, wid: wtreeId });
const Project = z.object({ id: z.string(), name: z.string(), kind: z.enum(["folder", "repo"]), computer_id: z.string().nullable(), computer_name: z.string(), path: z.string(), remote_url: z.string().nullable(), default_branch: z.string(), current_branch: z.string().nullable(), created_at: z.string() });
const Checkpoint = z.object({ id: z.string(), at: z.string(), label: z.string(), files: z.number() });
const Worktree = z.object({ id: z.string(), project_id: z.string(), session_id: z.string().nullable(), branch: z.string(), base_branch: z.string(), state: z.enum(["active", "finished", "removed"]), exists: z.boolean(), checkpoints: z.array(Checkpoint), pushed_at: z.string().nullable(), created_at: z.string(), finished_at: z.string().nullable() });
const ChangeFile = z.object({ path: z.string(), status: z.enum(["added", "modified", "deleted"]), additions: z.number(), deletions: z.number(), binary: z.boolean() });
const Changes = z.object({ files: z.array(ChangeFile), additions: z.number(), deletions: z.number() });
const FileDiff = z.object({ path: z.string(), diff: z.string(), truncated: z.boolean() });
const ok = z.object({ ok: z.literal(true) });
const json = <T extends z.ZodType>(schema: T) => ({ content: { "application/json": { schema } } });
const body = <T extends z.ZodType>(schema: T) => ({ body: { content: { "application/json": { schema } } } });
const route = <M extends "get" | "post" | "delete", Pth extends string, R extends NonNullable<RouteConfig["request"]>, S extends RouteConfig["responses"]>(method: M, path: Pth, summary: string, request: R, responses: S) =>
  createRoute({ method, path, tags: ["Code"], summary, middleware: [requireAuth] as const, request, responses: { ...responses, ...errorResponses(errors) } });
async function run<T, A, B>(work: () => Promise<T>, send: (v: T) => A, fail: (f: { error: string }, status: 400 | 403 | 404 | 409) => B): Promise<A | B> {
  try { return send(await work()); } catch (e) { const f = failure(e); if (f) return fail({ error: f.error }, f.status); throw e; }
}

const listR = route("get", "/", "The person's projects", {}, { 200: { content: json(z.object({ projects: z.array(Project) })).content, description: "Projects." } });
codingProjectsRoutes.openapi(listR, (c) => run(async () => ({ projects: await sharedRead(`code-projects:${c.get("person").id}`, 10_000, () => listProjects(c.get("person"))) }), (v) => c.json(v, 200), (f, s) => c.json(f, s)));

const addR = route("post", "/", "Add a folder or repository from the projects folder as a project (on this hub)",
  body(z.object({ path: z.string().min(1).max(1024), name: z.string().min(1).max(100).optional(), init: z.boolean().optional(), computer_id: z.string().nullable().optional() }).strict()),
  { 201: { content: json(Project).content, description: "Added." } });
codingProjectsRoutes.openapi(addR, (c) => run(() => addProject(c.get("person"), c.req.valid("json")), (v) => c.json(v, 201), (f, s) => c.json(f, s)));

const cloneR = route("post", "/clone", "Clone a repository from a connected git host into the projects folder as a project",
  body(z.object({ url: z.string().min(1).max(1024), name: z.string().min(1).max(100).optional(), connection_id: z.string().optional() }).strict()),
  { 201: { content: json(Project).content, description: "Cloned." } });
codingProjectsRoutes.openapi(cloneR, (c) => run(() => cloneProject(c.get("person"), c.req.valid("json")), (v) => c.json(v, 201), (f, s) => c.json(f, s)));

const getR = route("get", "/{id}", "One project", { params: P }, { 200: { content: json(Project).content, description: "The project." } });
codingProjectsRoutes.openapi(getR, (c) => run(() => getProject(c.get("person"), c.req.valid("param").id), (v) => c.json(v, 200), (f, s) => c.json(f, s)));

const delR = route("delete", "/{id}", "Forget a project (its folder stays)", { params: P }, { 200: { content: json(ok).content, description: "Forgotten." } });
codingProjectsRoutes.openapi(delR, (c) => run(async () => { await removeProject(c.get("person"), c.req.valid("param").id); return { ok: true as const }; }, (v) => c.json(v, 200), (f, s) => c.json(f, s)));

const branchesR = route("get", "/{id}/branches", "A project's local branches", { params: P },
  { 200: { content: json(z.object({ branches: z.array(z.object({ name: z.string(), current: z.boolean(), sha: z.string(), ahead: z.number(), behind: z.number(), worktree_id: z.string().nullable() })) })).content, description: "Branches." } });
codingProjectsRoutes.openapi(branchesR, (c) => run(async () => ({ branches: await projectBranches(c.get("person"), c.req.valid("param").id) }), (v) => c.json(v, 200), (f, s) => c.json(f, s)));

const cleanupR = route("post", "/{id}/cleanup", "Remove the project's finished worktrees that hold nothing uncommitted", { params: P },
  { 200: { content: json(z.object({ removed: z.array(z.string()), kept: z.array(z.object({ id: z.string(), reason: z.string() })), branches_kept: z.array(z.string()) })).content, description: "What was removed and what was kept." } });
codingProjectsRoutes.openapi(cleanupR, (c) => run(() => cleanupProject(c.get("person"), c.req.valid("param").id), (v) => c.json(v, 200), (f, s) => c.json(f, s)));

const wtListR = route("get", "/{id}/worktrees", "A project's worktrees (removed ones are left out)", { params: P }, { 200: { content: json(z.object({ worktrees: z.array(Worktree) })).content, description: "Worktrees." } });
codingProjectsRoutes.openapi(wtListR, (c) => run(async () => ({ worktrees: await listWorktrees(c.get("person"), c.req.valid("param").id) }), (v) => c.json(v, 200), (f, s) => c.json(f, s)));

const wtNewR = route("post", "/{id}/worktrees", "Give a session (or a name) its own worktree and branch", { params: P,
  ...body(z.object({ session_id: z.string().regex(/^csess-[a-z0-9]{6,}$/).optional(), name: z.string().min(1).max(100).optional(), base: z.string().min(1).max(128).optional() }).strict()) },
  { 201: { content: json(Worktree).content, description: "Created." } });
codingProjectsRoutes.openapi(wtNewR, (c) => run(() => createWorktree(c.get("person"), c.req.valid("param").id, c.req.valid("json")), (v) => c.json(v, 201), (f, s) => c.json(f, s)));

const wtBySessionR = route("get", "/{id}/worktrees/by-session/{session}", "The worktree a session works in, or null", { params: z.object({ id: projectId, session: z.string().regex(/^csess-[a-z0-9]{6,}$/) }) },
  { 200: { content: json(z.object({ worktree: Worktree.nullable() })).content, description: "The worktree." } });
codingProjectsRoutes.openapi(wtBySessionR, (c) => run(async () => { const p = c.req.valid("param") as { id: string; session: string }; return { worktree: await worktreeForSession(c.get("person"), p.id, p.session) }; }, (v) => c.json(v, 200), (f, s) => c.json(f, s)));

const wtGetR = route("get", "/{id}/worktrees/{wid}", "One worktree", { params: W }, { 200: { content: json(Worktree).content, description: "The worktree." } });
codingProjectsRoutes.openapi(wtGetR, (c) => run(() => { const p = c.req.valid("param"); return getWorktree(c.get("person"), p.id, p.wid); }, (v) => c.json(v, 200), (f, s) => c.json(f, s)));

const wtDelR = route("delete", "/{id}/worktrees/{wid}", "Remove a worktree (refused with uncommitted work unless force=true)",
  { params: W, query: z.object({ force: z.enum(["true", "false"]).optional() }) }, { 200: { content: json(z.object({ ok: z.literal(true), branch_kept: z.boolean() })).content, description: "Removed." } });
codingProjectsRoutes.openapi(wtDelR, (c) => run(async () => { const p = c.req.valid("param"); const q = c.req.valid("query") as { force?: string }; return { ok: true as const, ...(await removeWorktreeFor(c.get("person"), p.id, p.wid, q.force === "true")) }; }, (v) => c.json(v, 200), (f, s) => c.json(f, s)));

const changesR = route("get", "/{id}/worktrees/{wid}/changes", "The worktree's changes, or one file's diff with ?path=", { params: W, query: z.object({ path: z.string().max(1024).optional() }) },
  { 200: { content: json(z.union([Changes, FileDiff])).content, description: "Changes or one file's diff." } });
codingProjectsRoutes.openapi(changesR, (c) => run(() => { const p = c.req.valid("param"); return worktreeChanges(c.get("person"), p.id, p.wid, (c.req.valid("query") as { path?: string }).path); }, (v) => c.json(v as never, 200), (f, s) => c.json(f, s)));

const cpListR = route("get", "/{id}/worktrees/{wid}/checkpoints", "The worktree's checkpoints, newest last", { params: W }, { 200: { content: json(z.object({ checkpoints: z.array(Checkpoint) })).content, description: "Checkpoints." } });
codingProjectsRoutes.openapi(cpListR, (c) => run(async () => { const p = c.req.valid("param"); return { checkpoints: await listCheckpoints(c.get("person"), p.id, p.wid) }; }, (v) => c.json(v, 200), (f, s) => c.json(f, s)));

const cpNewR = route("post", "/{id}/worktrees/{wid}/checkpoints", "Checkpoint the worktree (files, new files too; the branch and staging area are untouched)", { params: W, ...body(z.object({ label: z.string().max(120).optional() }).strict()) },
  { 201: { content: json(Checkpoint).content, description: "Created." } });
codingProjectsRoutes.openapi(cpNewR, (c) => run(() => { const p = c.req.valid("param"); return addCheckpoint(c.get("person"), p.id, p.wid, (c.req.valid("json") as { label?: string }).label); }, (v) => c.json(v, 201), (f, s) => c.json(f, s)));

const undoR = route("post", "/{id}/worktrees/{wid}/undo", "Put the worktree back as a checkpoint held it (later edits and commits are undone)", { params: W, ...body(z.object({ checkpoint_id: z.string().regex(/^cp-[a-z0-9]{6,}$/) }).strict()) },
  { 200: { content: json(ok).content, description: "Restored." } });
codingProjectsRoutes.openapi(undoR, (c) => run(async () => { const p = c.req.valid("param"); await undoToCheckpoint(c.get("person"), p.id, p.wid, (c.req.valid("json") as { checkpoint_id: string }).checkpoint_id); return { ok: true as const }; }, (v) => c.json(v, 200), (f, s) => c.json(f, s)));

const undoPreviewR = route("get", "/{id}/worktrees/{wid}/undo/preview", "What going back to a checkpoint would change; nothing is touched", { params: W, query: z.object({ checkpoint_id: z.string().regex(/^cp-[a-z0-9]{6,}$/) }) },
  { 200: { content: json(z.object({ files: z.array(z.string()), count: z.number(), commits: z.number() })).content, description: "The files and commits." } });
codingProjectsRoutes.openapi(undoPreviewR, (c) => run(() => { const p = c.req.valid("param"); return previewUndo(c.get("person"), p.id, p.wid, (c.req.valid("query") as { checkpoint_id: string }).checkpoint_id); }, (v) => c.json(v, 200), (f, s) => c.json(f, s)));

const commitR = route("post", "/{id}/worktrees/{wid}/commit", "Commit everything in the worktree (hooks never run)", { params: W, ...body(z.object({ message: z.string().max(4000) }).strict()) },
  { 200: { content: json(z.object({ sha: z.string() })).content, description: "Committed." } });
codingProjectsRoutes.openapi(commitR, (c) => run(() => { const p = c.req.valid("param"); return commitWorktree(c.get("person"), p.id, p.wid, (c.req.valid("json") as { message: string }).message); }, (v) => c.json(v, 200), (f, s) => c.json(f, s)));

const pushR = route("post", "/{id}/worktrees/{wid}/push", "Push the worktree's own branch to the repository's remote after the secret check (the person's confirmation)", { params: W, ...body(z.object({ confirm: z.boolean().optional() }).strict()) },
  { 200: { content: json(ok).content, description: "Pushed." } });
codingProjectsRoutes.openapi(pushR, (c) => run(async () => { const p = c.req.valid("param"); await pushWorktree(c.get("person"), p.id, p.wid, (c.req.valid("json") as { confirm?: boolean }).confirm === true); noteBranchPushed(c.get("person"), { worktreeId: p.wid }); return { ok: true as const }; }, (v) => c.json(v, 200), (f, s) => c.json(f, s)));

const prR = route("post", "/{id}/worktrees/{wid}/pull-request", "Open a pull request for the worktree's branch (the person's confirmation; the push and secret check run first; adults only)",
  { params: W, ...body(z.object({ confirm: z.boolean().optional(), title: z.string().trim().min(1).max(200).optional(), draft: z.boolean().optional() }).strict()) },
  { 201: { content: json(z.object({ url: z.string(), number: z.number(), draft: z.boolean() })).content, description: "The pull request (the one already open for this branch, when there is one)." } });
codingProjectsRoutes.openapi(prR, (c) => run(async () => { const p = c.req.valid("param"); const b = c.req.valid("json") as { confirm?: boolean; title?: string; draft?: boolean }; const made = await createWorktreePullRequest(c.get("person"), p.id, p.wid, { confirm: b.confirm === true, title: b.title, draft: b.draft }); noteBranchPushed(c.get("person"), { worktreeId: p.wid }); return made; }, (v) => c.json(v, 201), (f, s) => c.json(f, s)));

const Sync = z.object({ base_branch: z.string(), ahead: z.number(), behind: z.number(), has_remote: z.boolean(), fetched: z.boolean(), remote_ahead: z.number().nullable(), remote_behind: z.number().nullable(),
  uncommitted: z.boolean(), in_progress: z.enum(["merge", "rebase"]).nullable(), conflict_files: z.array(z.string()) });
const SyncUpdate = z.object({ result: z.enum(["updated", "already_up_to_date", "conflicts"]), strategy: z.enum(["merge", "rebase"]), source: z.enum(["base", "remote"]), files: z.array(z.string()), aborted: z.boolean(), head: z.string() });

const syncR = route("get", "/{id}/worktrees/{wid}/sync", "Ahead and behind versus the base branch, and any merge waiting to be resolved (reads the local repository only)", { params: W }, { 200: { content: json(Sync).content, description: "Sync state." } });
codingProjectsRoutes.openapi(syncR, (c) => run(() => { const p = c.req.valid("param"); return worktreeSyncStatus(c.get("person"), p.id, p.wid); }, (v) => c.json(v, 200), (f, s) => c.json(f, s)));

const fetchR = route("post", "/{id}/worktrees/{wid}/sync/fetch", "Fetch the base branch from the repository's own remote (the person's confirmation, like a push)", { params: W, ...body(z.object({ confirm: z.boolean().optional() }).strict()) },
  { 200: { content: json(Sync).content, description: "Fetched; the new sync state." } });
codingProjectsRoutes.openapi(fetchR, (c) => run(() => { const p = c.req.valid("param"); return fetchWorktreeBase(c.get("person"), p.id, p.wid, (c.req.valid("json") as { confirm?: boolean }).confirm === true); }, (v) => c.json(v, 200), (f, s) => c.json(f, s)));

const updateR = route("post", "/{id}/worktrees/{wid}/sync/update", "Bring the base branch into the worktree branch: merge by default, rebase only when asked; conflicts are listed and aborted unless keep_conflicts is set (merge only)",
  { params: W, ...body(z.object({ strategy: z.enum(["merge", "rebase"]).optional(), source: z.enum(["base", "remote"]).optional(), keep_conflicts: z.boolean().optional() }).strict()) },
  { 200: { content: json(SyncUpdate).content, description: "Updated, already up to date, or conflicts." } });
codingProjectsRoutes.openapi(updateR, (c) => run(() => { const p = c.req.valid("param"); const b = c.req.valid("json") as { strategy?: "merge" | "rebase"; source?: "base" | "remote"; keep_conflicts?: boolean };
  return updateWorktreeFromBase(c.get("person"), p.id, p.wid, { ...(b.strategy ? { strategy: b.strategy } : {}), ...(b.source ? { source: b.source } : {}), keepConflicts: b.keep_conflicts === true }); }, (v) => c.json(v, 200), (f, s) => c.json(f, s)));

const abortR = route("post", "/{id}/worktrees/{wid}/sync/abort", "Abandon a kept merge or stopped rebase and put the worktree back as it was", { params: W }, { 200: { content: json(Sync).content, description: "Aborted; the new sync state." } });
codingProjectsRoutes.openapi(abortR, (c) => run(() => { const p = c.req.valid("param"); return abortWorktreeSync(c.get("person"), p.id, p.wid); }, (v) => c.json(v, 200), (f, s) => c.json(f, s)));

const finishR = route("post", "/{id}/worktrees/{wid}/finish", "Mark the worktree finished, so cleanup may remove it", { params: W }, { 200: { content: json(Worktree).content, description: "Finished." } });
codingProjectsRoutes.openapi(finishR, (c) => run(() => { const p = c.req.valid("param"); return finishWorktree(c.get("person"), p.id, p.wid); }, (v) => c.json(v, 200), (f, s) => c.json(f, s)));
