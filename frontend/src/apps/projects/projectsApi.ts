// The Projects screens' calls to /api/code/projects (backend/src/routes/codingProjects.ts). Thin: every rule and every plain-sentence refusal lives on the hub.
import { request } from "@/lib/api";

export interface ProjectWire { id: string; name: string; kind: "repo" | "folder"; computer_id: string | null; computer_name: string; path: string; remote_url: string | null; default_branch: string; current_branch: string | null; created_at: string }
export interface CheckpointWire { id: string; at: string; label: string; files: number }
export interface WorktreeWire { id: string; project_id: string; session_id: string | null; branch: string; base_branch: string; state: "active" | "finished" | "removed"; exists: boolean; checkpoints: CheckpointWire[]; pushed_at: string | null; created_at: string; finished_at: string | null }
export interface BranchWire { name: string; current: boolean; sha: string; ahead: number; behind: number; worktree_id: string | null }
export interface ChangesWire { files: { path: string; status: "added" | "modified" | "deleted"; additions: number; deletions: number; binary: boolean }[]; additions: number; deletions: number }
export interface SyncWire { base_branch: string; ahead: number; behind: number; has_remote: boolean; fetched: boolean; remote_ahead: number | null; remote_behind: number | null; uncommitted: boolean; in_progress: "merge" | "rebase" | null; conflict_files: string[] }
export interface SyncUpdateWire { result: "updated" | "already_up_to_date" | "conflicts"; strategy: "merge" | "rebase"; source: "base" | "remote"; files: string[]; aborted: boolean; head: string }
export interface CleanupWire { removed: string[]; kept: { id: string; reason: string }[]; branches_kept: string[] }

const base = "/api/code/projects";
const enc = encodeURIComponent;
const tree = (projectId: string, id: string) => `${base}/${enc(projectId)}/worktrees/${enc(id)}`;
const post = <T,>(path: string, body: unknown = {}) => request<T>(path, { method: "POST", body: JSON.stringify(body) });

export const projectsApi = {
  list: () => request<{ projects: ProjectWire[] }>(base).then((r) => r.projects),
  add: (input: { path: string; name?: string; init?: boolean }) => post<ProjectWire>(base, input),
  clone: (input: { url: string; name?: string }) => post<ProjectWire>(`${base}/clone`, input),
  branches: (projectId: string) => request<{ branches: BranchWire[] }>(`${base}/${enc(projectId)}/branches`).then((r) => r.branches),
  worktrees: (projectId: string) => request<{ worktrees: WorktreeWire[] }>(`${base}/${enc(projectId)}/worktrees`).then((r) => r.worktrees),
  changes: (projectId: string, id: string) => request<ChangesWire>(`${tree(projectId, id)}/changes`),
  checkpoint: (projectId: string, id: string, label?: string) => post<CheckpointWire>(`${tree(projectId, id)}/checkpoints`, label ? { label } : {}),
  undoPreview: (projectId: string, id: string, checkpointId: string) => request<{ files: string[]; count: number; commits: number }>(`${tree(projectId, id)}/undo/preview?checkpoint_id=${encodeURIComponent(checkpointId)}`),
  undo: (projectId: string, id: string, checkpointId: string) => post<unknown>(`${tree(projectId, id)}/undo`, { checkpoint_id: checkpointId }),
  commit: (projectId: string, id: string, message: string) => post<{ sha: string }>(`${tree(projectId, id)}/commit`, { message }),
  push: (projectId: string, id: string) => post<unknown>(`${tree(projectId, id)}/push`, { confirm: true }),
  finish: (projectId: string, id: string) => post<WorktreeWire>(`${tree(projectId, id)}/finish`),
  sync: (projectId: string, id: string) => request<SyncWire>(`${tree(projectId, id)}/sync`),
  syncFetch: (projectId: string, id: string) => post<SyncWire>(`${tree(projectId, id)}/sync/fetch`, { confirm: true }),
  syncUpdate: (projectId: string, id: string, input: { source: "base" | "remote"; keep_conflicts: boolean }) => post<SyncUpdateWire>(`${tree(projectId, id)}/sync/update`, input),
  syncAbort: (projectId: string, id: string) => post<SyncWire>(`${tree(projectId, id)}/sync/abort`),
  cleanup: (projectId: string) => post<CleanupWire>(`${base}/${enc(projectId)}/cleanup`),
};
