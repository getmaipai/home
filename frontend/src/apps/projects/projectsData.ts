// What the Projects screens read: the hub's own project and worktree records (/api/code/projects) joined to the person's coding sessions. A session belongs to a
// project through the worktree it works in. `groupProjects` is pure: the screens and the tests call it with plain data.
import { useMemo } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { codeApi, type CodeSession, type CodeState } from "@/apps/code/codeApi";
import type { PullRequestLike } from "@/apps/code/pullRequestShared";
import { projectsApi, type ProjectWire, type SyncWire, type WorktreeWire } from "./projectsApi";

export interface ProjectWorktree extends WorktreeWire { title: string | null; sessionState: CodeState | null; sessionChanges: CodeSession["changes"] | null; pullRequest: PullRequestLike | null }
export interface ProjectSessionRow { id: string; title: string; state: CodeState; changes: CodeSession["changes"]; lastActivityAt: string; branch: string }
export interface Project {
  id: string;
  name: string;
  kind: ProjectWire["kind"];
  computerId: string | null;
  computerName: string;
  /** "owner/name" of the remote, or null for a folder with no remote. */
  repo: string | null;
  baseBranch: string;
  currentBranch: string | null;
  worktrees: ProjectWorktree[];
  sessions: ProjectSessionRow[];
  lastActivityAt: string | null;
}
export interface ComputerGroup { id: string; name: string; projects: Project[] }

/** "owner/name" from a remote address, whatever the host; null when the project has no remote. */
export const repoOf = (remote: string | null): string | null => remote ? remote.trim().replace(/^[a-z+]+:\/\/[^/]+\//i, "").replace(/\.git$/, "") || null : null;

export function groupProjects(projects: ProjectWire[], worktreesOf: Record<string, WorktreeWire[]>, sessions: CodeSession[]): ComputerGroup[] {
  const byId = new Map(sessions.filter((s) => !s.archived_at && s.state !== "archived").map((s) => [s.id, s]));
  const groups = new Map<string, ComputerGroup>();
  for (const wire of projects) {
    const trees = (worktreesOf[wire.id] ?? []).filter((w) => w.state !== "removed");
    const worktrees = trees.map((w): ProjectWorktree => { const s = w.session_id ? byId.get(w.session_id) : undefined; return { ...w, title: s?.title ?? null, sessionState: s?.state ?? null, sessionChanges: s?.changes ?? null, pullRequest: s?.pull_request ?? null }; });
    const rows = trees.flatMap((w) => { const s = w.session_id ? byId.get(w.session_id) : undefined; return s ? [{ id: s.id, title: s.title, state: s.state, changes: s.changes, lastActivityAt: s.last_activity_at, branch: w.branch }] : []; })
      .sort((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt));
    const project: Project = { id: wire.id, name: wire.name, kind: wire.kind, computerId: wire.computer_id, computerName: wire.computer_name, repo: repoOf(wire.remote_url), baseBranch: wire.default_branch, currentBranch: wire.current_branch, worktrees, sessions: rows, lastActivityAt: rows[0]?.lastActivityAt ?? null };
    const key = wire.computer_id ?? "hub";
    const group = groups.get(key) ?? { id: key, name: wire.computer_name, projects: [] };
    group.projects.push(project); groups.set(key, group);
  }
  for (const group of groups.values()) group.projects.sort((a, b) => (b.lastActivityAt ?? "").localeCompare(a.lastActivityAt ?? "") || a.name.localeCompare(b.name));
  return [...groups.values()];
}

export const PROJECTS_KEY = ["projects"] as const;

export function useProjects() {
  const projects = useQuery({ queryKey: PROJECTS_KEY, queryFn: projectsApi.list, retry: false });
  const sessions = useQuery({ queryKey: ["projects-sessions"], queryFn: codeApi.list, retry: false });
  const trees = useQueries({ queries: (projects.data ?? []).map((p) => ({ queryKey: ["projects", p.id, "worktrees"], queryFn: () => projectsApi.worktrees(p.id), retry: false })) });
  const treesLoading = trees.some((t) => t.isPending);
  const treesKey = trees.map((t) => t.dataUpdatedAt).join(",");
  const groups = useMemo(() => {
    const byProject: Record<string, WorktreeWire[]> = {};
    (projects.data ?? []).forEach((p, i) => { byProject[p.id] = trees[i]?.data ?? []; });
    return groupProjects(projects.data ?? [], byProject, Array.isArray(sessions.data) ? sessions.data : []);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projects.data, sessions.data, treesKey]);
  const refetchAll = () => { void projects.refetch(); void sessions.refetch(); trees.forEach((t) => void t.refetch()); };
  return { groups, loading: projects.isPending || treesLoading || sessions.isPending, error: projects.isError || trees.some((t) => t.isError), retry: refetchAll };
}

/** How far one worktree is from its base branch. Read once when the row mounts and again after each action (the row's actions invalidate ["projects", id]); no polling. */
export function useWorktreeSync(projectId: string, worktreeId: string, enabled: boolean): SyncWire | null {
  const sync = useQuery({ queryKey: ["projects", projectId, "worktrees", worktreeId, "sync"], queryFn: () => projectsApi.sync(projectId, worktreeId), enabled, retry: false });
  return sync.data && typeof sync.data.ahead === "number" ? sync.data : null;
}
