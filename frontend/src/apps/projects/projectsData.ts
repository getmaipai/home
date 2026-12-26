// Phase 1 of the Projects screens: UI against what the hub already answers (the coding environments a person may use, with each paired computer's
// folders, and the person's coding sessions) plus a clearly stubbed layer where no record exists yet. The hub has no project, repository or worktree
// records, and a session's view does not name its folder, so those three come from `PROJECT_STUB` below. Phase 2 replaces `PROJECT_STUB` and
// `addProject` with the hub's own records; the screens read only the `Project` shape.
import { useMemo, useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";
import { codeApi, type CodeEnvironment, type CodeSession, type CodeState } from "@/apps/code/codeApi";

export interface ProjectWorktree { branch: string; sessionId: string; title: string; state: CodeState; changes: CodeSession["changes"] }
export interface ProjectSessionRow { id: string; title: string; state: CodeState; changes: CodeSession["changes"]; lastActivityAt: string; branch: string }
export interface Project {
  id: string;
  name: string;
  computerId: string;
  computerName: string;
  online: boolean;
  /** "owner/name" of the remote, or null for a folder with no remote. */
  repo: string | null;
  baseBranch: string;
  worktrees: ProjectWorktree[];
  sessions: ProjectSessionRow[];
  lastActivityAt: string | null;
  /** A project added in this screen that the computer has not confirmed yet (Phase 1: every added one). */
  pending: boolean;
}
export interface ComputerGroup { id: string; name: string; online: boolean; projects: Project[] }
export interface AddProjectInput { computerId: string; kind: "folder" | "clone"; name: string; repoUrl?: string; branch?: string }

/** Stub until the hub keeps project records: the remote and base branch of each demo folder, and which folder each demo session works in. */
const PROJECT_STUB: { repos: Record<string, { repo: string; baseBranch: string }>; folderOfSession: Record<string, string> } = {
  repos: {
    "bramble-notes": { repo: "example/bramble-notes", baseBranch: "main" },
    "clover-site": { repo: "example/clover-site", baseBranch: "main" },
  },
  folderOfSession: {
    "csess-demoactive": "bramble-notes", "csess-demoidlea": "bramble-notes",
    "csess-demodone": "clover-site", "csess-demofailed": "clover-site", "csess-demoidleb": "clover-site", "csess-demohandoff": "clover-site",
  },
};

const slug = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 30) || "session";
/** One key for a computer whether a session names it `cenv-<id>` or an environment lists it as `computer:<id>`. */
const computerKey = (environmentId: string): string => environmentId.replace(/^(cenv-|computer:)/, "");
export const projectId = (computerId: string, name: string): string => `${computerId}.${name}`;
const branchOf = (session: CodeSession): string => (session.repo.kind === "none" ? `maipai/${slug(session.title)}` : session.repo.work_branch);

/** Paired computers and their folders, from the environments the person may use. The hub itself is not a computer here. */
export function computersOf(environments: CodeEnvironment[]): { id: string; name: string; online: boolean; folders: string[] }[] {
  return environments.filter((env) => env.id.startsWith("computer:")).map((env) => ({ id: computerKey(env.id), name: env.computer, online: env.online !== false, folders: env.folders ?? [] }));
}

function folderOf(session: CodeSession, folders: string[]): string | null {
  const stub = PROJECT_STUB.folderOfSession[session.id];
  if (stub && folders.includes(stub)) return stub;
  return folders.length === 1 ? folders[0]! : null;
}

/** The projects a person has, grouped by computer, most recently used first. Pure: the screens and the tests call it with plain data. */
export function groupProjects(environments: CodeEnvironment[], sessions: CodeSession[], added: Project[] = []): ComputerGroup[] {
  const computers = computersOf(environments);
  const live = sessions.filter((session) => !session.archived_at && session.state !== "archived");
  const groups: ComputerGroup[] = computers.map((computer) => {
    const projects = computer.folders.map((folder): Project => {
      const mine = live.filter((session) => session.environment_id && computerKey(session.environment_id) === computer.id && folderOf(session, computer.folders) === folder)
        .sort((a, b) => b.last_activity_at.localeCompare(a.last_activity_at));
      const remote = PROJECT_STUB.repos[folder];
      return {
        id: projectId(computer.id, folder), name: folder, computerId: computer.id, computerName: computer.name, online: computer.online,
        repo: remote?.repo ?? null, baseBranch: remote?.baseBranch ?? "main",
        worktrees: mine.map((s) => ({ branch: branchOf(s), sessionId: s.id, title: s.title, state: s.state, changes: s.changes })),
        sessions: mine.map((s) => ({ id: s.id, title: s.title, state: s.state, changes: s.changes, lastActivityAt: s.last_activity_at, branch: branchOf(s) })),
        lastActivityAt: mine[0]?.last_activity_at ?? null, pending: false,
      };
    });
    return { id: computer.id, name: computer.name, online: computer.online, projects };
  });
  for (const project of added) {
    const group = groups.find((entry) => entry.id === project.computerId);
    if (group && !group.projects.some((entry) => entry.id === project.id)) group.projects.push(project);
  }
  for (const group of groups) group.projects.sort((a, b) => (b.lastActivityAt ?? "").localeCompare(a.lastActivityAt ?? "") || a.name.localeCompare(b.name));
  return groups;
}

// Projects added on this screen live in this tab only (Phase 1, no git backend): one small store both screens read.
let added: Project[] = [];
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const snapshot = () => added;

/** The stubbed add or clone call: records the project as pending on its computer. Phase 2 sends it to the hub and the computer. */
export function addProject(input: AddProjectInput, computers: { id: string; name: string; online: boolean }[]): Project {
  const computer = computers.find((entry) => entry.id === input.computerId);
  const repo = input.kind === "clone" ? (input.repoUrl ?? "").trim().replace(/^https?:\/\/[^/]+\//, "").replace(/\.git$/, "") || null : null;
  const project: Project = {
    id: projectId(input.computerId, input.name.trim()), name: input.name.trim(), computerId: input.computerId, computerName: computer?.name ?? input.computerId, online: computer?.online ?? false,
    repo, baseBranch: input.branch?.trim() || "main", worktrees: [], sessions: [], lastActivityAt: null, pending: true,
  };
  added = [...added.filter((entry) => entry.id !== project.id), project];
  listeners.forEach((listener) => listener());
  return project;
}
export function resetAddedProjects(): void { added = []; listeners.forEach((listener) => listener()); }

export function useProjects() {
  const environments = useQuery({ queryKey: ["projects-environments"], queryFn: codeApi.environments, retry: false });
  const sessions = useQuery({ queryKey: ["projects-sessions"], queryFn: codeApi.list, retry: false });
  const local = useSyncExternalStore(subscribe, snapshot, snapshot);
  const computers = useMemo(() => computersOf(environments.data?.environments ?? []), [environments.data]);
  const groups = useMemo(() => groupProjects(environments.data?.environments ?? [], Array.isArray(sessions.data) ? sessions.data : [], local), [environments.data, sessions.data, local]);
  return { groups, computers, loading: environments.isPending || sessions.isPending, error: environments.isError || sessions.isError, retry: () => { void environments.refetch(); void sessions.refetch(); } };
}
