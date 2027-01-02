// CODE-APP-01: the Code app's calls to /api/code/sessions (backend/src/routes/codingSessions.ts). Thin: every rule lives on the hub.
import type { ApprovalChange } from "@maipai/ui/src/elements/approval-card";
import { ApiError, request } from "@/lib/api";

export type CodeTier = "standard" | "boost" | "max";
export type CodeState = "queued" | "starting" | "working" | "needs_you" | "idle" | "paused" | "done" | "failed" | "blocked" | "archived";

export interface CodeSession {
  id: string;
  /** Decision 26: the session that started this one as a helper; the parent's thread shows it as a card. */
  parent_session_id?: string | null;
  /** Decision 26: which worker runs it. */
  agent_kind?: "local" | "codex" | "claude_code" | "claude_helper" | "claude_api";
  model?: string | null;
  effort?: string | null;
  /** `cenv-pc...` for a session on another computer. */
  environment_id?: string;
  title: string;
  repo: { kind: "github" | "gitea" | "hub_folder" | "none"; full_name?: string; path?: string; base_branch: string; work_branch: string };
  mode: "plan" | "ask" | "auto_edit" | "full_access" | "unattended" | "measure_first";
  state: CodeState;
  tier?: CodeTier;
  changes: { files: number; additions: number; deletions: number };
  pull_request?: { url: string; number: number; draft: boolean } | null;
  checkpoints?: { id: string; at: string; label: string; files: number }[];
  last_activity_at: string;
  /** CODE-UX-01: the owner's list state, kept on the hub. */
  pinned_at?: string | null;
  archived_at?: string | null;
  /** The session settled (done, failed or asked for you) after the owner last opened it. */
  unread?: boolean;
  /** CODE-FIX-01: why the last turn stopped, as a plain sentence with the next step. Set on a failed session and on one settled to idle with the reason kept. Retry is offered while it is set. */
  failure?: string | null;
  /** W2-H: why the session waits on the owner, set while it reads needs_you: the question's own text, else the plain line for the held effect. */
  waiting_reason?: string | null;
  /** W2-I: how many reviews the agent asked for and the owner has not marked reviewed yet. It counts whatever state the session is in. */
  reviews_waiting?: number;
  /** The unattended run's recent test cycles, oldest first. */
  /** CODE-14: the measure-first ledger and the fixes nothing proved. */
  ledger?: { entries: { n: number; verb: "measure" | "fix" | "verify" | "note"; text: string; evidence?: string; fixes?: number[] }[] };
  not_verified?: { n: number; text: string; reason: string }[];
  unattended_cycles?: { passed: boolean; reason?: string }[];
  /** CODE-02: the last test run the harness made after an edit (exit 0 passed), or null before one. */
  tests?: { exit: number; summary: string; command: string } | null;
}

export interface CodeView {
  session: CodeSession;
  coding_notice: string | null;
  /** An outside agent's own report of how full its context is; null until it says. */
  context_meter?: { used: number; size: number } | null;
  waiting: { turn_id: string; line: string | null; offers_standard: boolean } | null;
  requests: { request_id: string; effect: string }[];
  /** Summary rows: a worker's own helpers and the first answer of each helper session. */
  helpers?: { helper_id: string; child_session_id: string | null; state: "running" | "done" | "failed" | "cancelled"; summary: string | null }[];
  queued_messages: string[];
  /** W3-F: whether this person may open the live terminal. */
  terminal_allowed?: boolean;
  /** CODE-UI-04: the computer the session runs on and its workspace branch (null when the workspace is not a git repository). */
  runs_on?: { computer: string; branch: string | null };
  /** The held messages with their text, so the queue can show what waits (beside queued_messages). */
  queued: { id: string; text: string }[];
  /** W2-B: who the session speaks as: the person's own companion (the plain default when companions are off) and its voice. */
  speaker?: { name: string; voice_id: string | null };
}

/** Decision 22: who made a part, when it was not the coding agent (the companion's side answer or picture). No author means the agent. */
export type CodePartAuthor = { kind: "companion"; id: string };
export type OutsideHelper = "claude-code" | "codex" | "claude-api";
export type CodePart =
  /** The agent's own thinking, folded above its reply. */
  | { type: "reasoning"; text: string }
  | { type: "text"; text: string; author?: CodePartAuthor }
  /** Decision 22: a picture the companion made in this thread. Nothing enters the project until the person presses "Add to project". */
  /** What the person sent with a message: a name (and where the file went), never picture bytes. */
  | { type: "attachment"; kind: "image" | "file"; name: string; mime?: string; bytes?: number; path?: string; sent_to: string | null }
  | { type: "image"; src: string; alt: string; author?: CodePartAuthor; action?: "add_to_project" }
  | { type: "plan"; items: { text: string; done: boolean }[] }
  | { type: "compaction"; label: string; text: string; keep_from_seq: number }
  | { type: "search"; pattern: string; matches: number }
  | { type: "subagent"; task: string; ok: boolean; steps: number }
  | { type: "tool"; tool: "command" | "file_write" | "read" | "fetch"; status: "running" | "done" | "failed"; summary: string; exit_code?: number; output?: string }
  | { type: "approval"; request_id: string; effect: string; status: "pending" | "allowed" | "denied" | "dismissed"; detail?: string; session_scope?: boolean; change?: ApprovalChange; instead?: string; plan_approval?: boolean; where?: { computer: string; level: "look" | "folders" | "machine"; folder: string }; start_helper?: OutsideHelper }
  /** W2-A: one numbered question from the agent; `answered` holds the person's words once they answer. AV3: `suggested` is the 1-based number of the option the agent would pick, when it named one. */
  | { type: "question"; request_id: string; question: string; options: string[]; answered?: string; suggested?: number }
  /** W2-I: a look the agent asked for while it kept working; `done` is set once the owner marks it reviewed. */
  | { type: "review"; request_id: string; summary: string; done?: boolean }
  | { type: "stopped"; reason: "user" | "wall_clock" | "error" | "denied"; code?: string }
  | { type: "usage"; input: number; output: number }
  | { type: "notice"; text: string }
  | { type: "changes"; files: { path: string; additions: number; deletions: number }[]; total: number };

export interface CodeMessage { id: string; seq: number; role: "user" | "agent" | "system"; parts: CodePart[]; created_at: string }

/** Environments and git connections have no picker yet; a session starts in the household's default environment with no repository. */
export interface ChangedFile { path: string; additions: number; deletions: number; binary: boolean }
export interface CodeCommit { id: string; subject: string; author: string; at: string }
export interface CodeChanges { available: boolean; files: ChangedFile[]; diff: string; truncated: boolean }
export interface TreeEntry { path: string; name: string; depth: number; kind: "folder" | "file" }
export interface GitConnection { id: string; kind: "github" | "gitea"; host: string; account: string; status: string }
export interface RepoChoice { connectionId: string; fullName: string; baseBranch: string }
/** H3: a session on one of the household's projects folders. `path` is relative to the projects folder, such as "thermostat". */
export interface HubFolderChoice { kind: "hub_folder"; path: string; baseBranch?: string }
/** H3: GET /api/code/sessions/{id}/apply: the three lists plus whether a finished apply already sits behind them. */
export interface ApplyPlan { added: string[]; modified: string[]; deleted: string[]; applied: boolean }
/** GET /api/code/import/browse: the subfolders of a projects path. An empty `path` lists the projects folder itself. */
export interface CodeProjectBrowse { host_id: string; path: string; folders: { name: string; has_git: boolean }[] }
/** POST /api/code/import/upload: where the upload landed and what it holds. */
export interface CodeProjectUpload { host_id: string; path: string; files: number; bytes: number; skipped: number; scan: string }

/** `model_name`: the Stack's words for the running coding model (CODE-UI-04); null or absent when it names none. */
/** CODE-09 usage ring: GET /api/code/storage, the bytes the person's coding workspaces hold and their cap (adults who may use Code only). */
export interface CodeStorage { held_bytes: number; cap_bytes: number }
/** S12: one file added to a message; `path` is what the upload route returned. */
export interface CodeAttachment { kind: "file"; name: string; path: string }
export interface CodeContext { used_tokens: number; window_tokens: number | null; source: "engine" | "estimate"; model_name?: string | null }
/** W3-G: one thing this session already allows. `detail` is the command or path, with credentials removed. */
export interface CodeAllowance { id: string; effect: string; detail: string }
/** CODE-FIX-02: GET /api/code/readiness. `line` is the plain sentence with the next step (the owner's or admin's detail when `can_fix`); `reason` is a code for tests, never shown. */
/** CODE-UI-04: `computer` is where a new session runs (this hub); `model_name` the Stack's words for the running coding model (null when it names none). */
/** CODE-09: `checks` names the engine and model, the workspace folder and the sandbox; `line` on a check is the fix, for an owner or admin only. Absent from an older Home. */
export interface CodeReadinessCheck { id: "engine_model" | "workspace" | "sandbox"; ok: boolean; line: string | null }
export interface CodeReadiness { ready: boolean; reason: string; line: string | null; can_fix: boolean; checks?: CodeReadinessCheck[]; computer?: string; model_name?: string | null }
export interface CodeReady { items?: { id: string; ok: boolean; say: string }[]; ready: boolean; first_missing: { id: string; say: string; who: string } | null; /** CODE-03: additive; absent from an older Home. */ network_allowlist?: { hosts: string[]; state: "none" | "enforced" | "not_enforced" | "unknown"; say: string } }

/** CODE-UX-02 (N1): one coding environment a session may start in, and the computer it runs on. A list, so a paired computer's environments can join later. */
export interface CodeEnvironment { id: string; name: string; computer: string; folders?: string[]; online?: boolean; level?: "look" | "folders" | "machine" }
export interface CodeEvent { id: string; at: string; kind: string; detail: Record<string, unknown> }
export interface PairedComputer { id: string; name: string; online: boolean; folders: string[] }
export type ComputerLevel = "look" | "folders" | "machine";
/** An admin's row of GET /api/code/computers: `folders` is what the computer offers, `ceiling` the most that was set on it. */
export interface AdminComputer extends PairedComputer { platform: string; ceiling: ComputerLevel; hub_host: boolean }
/** A command, server or monitor the running turn left in the background. */
export interface CodeBackgroundTask { id: string; name: string; description: string | null; monitor: boolean; can_stop: boolean }
export interface ComputerAccessRow { id: string; person_id: string; computer_id: string; level: ComputerLevel; folders: string[]; approval: "ask_each" | "no_ask"; hub_data: boolean }
export interface ComputerGrantInput { person_id: string; level: ComputerLevel; folders?: string[]; approval?: "ask_each" | "no_ask"; hub_data?: boolean }
export interface ComputerOverview {
  running: { person_id: string; person: string; computer_id: string; computer: string; level: ComputerLevel | null }[];
  audit: { id: string; computer_id: string; computer: string; person_id: string; person: string; kind: string; level: ComputerLevel | null; command: string | null; at: string; reported_by_computer: boolean }[];
}
export const computersApi = {
  list: () => request<(PairedComputer & { person_id: string })[]>("/api/code/computers"),
  pairingCode: () => request<{ code: string; expires_at: string }>("/api/code/computers/pairing", { method: "POST" }),
  rename: (id: string, name: string) => request<{ ok: true }>(`/api/code/computers/${id}`, { method: "PATCH", body: JSON.stringify({ name }) }),
  unpair: (id: string) => request<{ ok: true }>(`/api/code/computers/${id}`, { method: "DELETE" }),
  /** Admins only, as are the four below. */
  listForAdmin: () => request<AdminComputer[]>("/api/code/computers"),
  access: (id: string) => request<ComputerAccessRow[]>(`/api/code/computers/${id}/access`),
  grant: (id: string, input: ComputerGrantInput) => request<ComputerAccessRow>(`/api/code/computers/${id}/access`, { method: "POST", body: JSON.stringify(input) }),
  revoke: (id: string, accessId: string) => request<{ ok: true }>(`/api/code/computers/${id}/access/${accessId}`, { method: "DELETE" }),
  overview: () => request<ComputerOverview>("/api/code/computers/audit/all"),
  stopAll: (id: string) => request<{ stopped: number }>(`/api/code/computers/${id}/stop`, { method: "POST" }),
};
export interface CodeEnvironments { environments: CodeEnvironment[]; default_id: string }

export const DEFAULT_ENVIRONMENT_ID = "cenv-default";

const base = "/api/code/sessions";
/** The session's own branch: maipai/<words of the title>-<short random>, the only shape the hub pushes. */
export const workBranchFor = (title: string): string => `maipai/${title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 30) || "session"}-${Math.random().toString(36).slice(2, 7)}`;
const json = (body: unknown): RequestInit => ({ method: "POST", body: JSON.stringify(body) });

/** One page of a transcript: up to `limit` messages older than `before`, oldest first, plus whether earlier ones remain. */
export type CodeMessagePage = { messages: CodeMessage[]; has_earlier: boolean };

export interface ProjectNoteView { project: string | null; note: { text: string; updated_at: string } | null }

export interface WorkerOptions { state: "ready" | "not_signed_in" | "offline" | "not_installed" | "wrong_version"; line: string | null; models: { id: string; name: string; description?: string }[]; efforts: { id: string; name: string; description?: string }[]; current: { model: string | null; effort: string | null }; limits: { windows: { window: string; label: string; used_percent: number; window_minutes?: number | null; resets_at?: string | null }[]; exhausted: boolean } | null }

export interface CodeAgentCommands { worker: string; available: boolean; note: string | null; commands: { name: string; description: string; hint: string | null; home_owns_name: boolean }[] }

export const codeApi = {
  list: () => request<CodeSession[]>(base),
  tiers: () => request<{ tiers: CodeTier[]; last: CodeTier }>(`${base}/tiers`),
  /** CODE-03: the session modes and the card text for the two that act by themselves (it names the sites an admin allowed only when the engine enforces them). */
  modes: () => request<{ modes: { id: string; warning?: string }[] }>(`${base}/modes`),
  /** SC6: the record of what a session did, oldest first (the person's audit trail). */
  events: (id: string) => request<CodeEvent[]>(`${base}/${id}/events`),
  /** CODE-UX-02 (N1): the environments this person may start a session in, default first, each naming the computer it runs on. */
  environments: () => request<CodeEnvironments>(`${base}/environments`),
  view: (id: string) => request<CodeView>(`${base}/${id}`),
  messages: (id: string) => request<CodeMessage[]>(`${base}/${id}/messages`),
  /** W2-E: only the messages newer than `after` (a seq), oldest first. The poll cursor for a busy session. */
  messagesAfter: (id: string, after: number) => request<CodeMessage[]>(`${base}/${id}/messages?after=${after}`),
  /** W2-E: one page of the transcript, oldest first. Omit `before` for the newest window; `limit` caps the page (1..100). */
  messagePage: (id: string, before: number | undefined, limit: number) => request<CodeMessagePage>(`${base}/${id}/messages/page?limit=${limit}${before === undefined ? "" : `&before=${before}`}`),
  /** `folder` is a folder name on a paired computer, only with a `computer:` environment. */
  create: (title: string, tier: CodeTier, repo?: RepoChoice & { kind: "github" | "gitea" } | HubFolderChoice, environmentId?: string, folder?: string, picked?: { worker?: string; modelId?: string; effort?: string }, /** A run that works alone is set at start (its switch route does not take it); the caller has the person's Allow. */ alone?: "unattended") => request<CodeSession>(base, json({ title, tier, environment_id: environmentId ?? DEFAULT_ENVIRONMENT_ID, ...(alone ? { mode: alone, confirm: "allow" } : {}), ...(folder ? { folder } : {}), ...(picked?.worker ? { worker: picked.worker, ...(picked.modelId ? { model_id: picked.modelId } : {}), ...(picked.effort ? { effort: picked.effort } : {}) } : {}),
    repo: !repo ? { kind: "none", base_branch: "main", work_branch: workBranchFor(title) }
      : repo.kind === "hub_folder" ? { kind: repo.kind, path: repo.path, base_branch: repo.baseBranch ?? "main", work_branch: workBranchFor(title) }
        : { kind: repo.kind, connection_id: repo.connectionId, full_name: repo.fullName, base_branch: repo.baseBranch, work_branch: workBranchFor(title) } })),
  createForConversation: (conversationId: string, input: { title: string; tier: CodeTier; repo?: RepoChoice & { kind: "github" | "gitea" } | HubFolderChoice; environmentId?: string; folder?: string; mode: CodeSession["mode"]; allowed?: boolean; firstTask?: string; worker?: string; modelId?: string; effort?: string }) => request<{ coding_session_id: string }>(`/api/conversations/${conversationId}/workspace/create`, json({ session: { title: input.title, tier: input.tier, environment_id: input.environmentId ?? DEFAULT_ENVIRONMENT_ID, ...(input.folder ? { folder: input.folder } : {}), mode: input.mode, ...(input.worker ? { worker: input.worker } : {}), ...(input.modelId ? { model_id: input.modelId } : {}), ...(input.effort ? { effort: input.effort } : {}), ...(input.allowed ? { confirm: "allow" } : {}),
    repo: !input.repo ? { kind: "none", base_branch: "main", work_branch: workBranchFor(input.title) }
      : input.repo.kind === "hub_folder" ? { kind: input.repo.kind, path: input.repo.path, base_branch: input.repo.baseBranch ?? "main", work_branch: workBranchFor(input.title) }
        : { kind: input.repo.kind, connection_id: input.repo.connectionId, full_name: input.repo.fullName, base_branch: input.repo.baseBranch, work_branch: workBranchFor(input.title) } }, first_task: input.firstTask })),
  /** S1: one worker-agnostic pair of routes; a worker is a route name. Options list the models and efforts the program reports; choice applies at the next message. */
  workerOptions: (route: string, fresh = false) => request<WorkerOptions>(`/api/code/workers/${route}/options${fresh ? "?fresh=1" : ""}`),
  setWorkerChoice: (route: string, id: string, choice: { model?: string; effort?: string }) => request<{ model: string | null; effort: string | null }>(`/api/code/workers/${route}/sessions/${id}/choice`, { method: "PUT", body: JSON.stringify(choice) }),
  handoff: (id: string) => request<{ transcript: string; patch: string; left_out: string[]; /** CODE-09: where the session stands, in plain words (also the top of the transcript). */ summary?: string }>(`${base}/${id}/handoff`),
  changes: (id: string, since?: "last_message") => request<CodeChanges>(`${base}/${id}/changes${since ? `?since=${since}` : ""}`),
  commits: (id: string) => request<{ available: boolean; commits: CodeCommit[] }>(`${base}/${id}/commits`),
  commit: (id: string, commit: string) => request<{ diff: string; truncated: boolean }>(`${base}/${id}/commits/${commit}`),
  tree: (id: string) => request<{ entries: TreeEntry[]; truncated: boolean }>(`${base}/${id}/files`),
  /** Files anywhere in the folder whose path holds the words (the tree stops at a cap; this does not). */
  search: (id: string, q: string) => request<{ entries: TreeEntry[]; truncated: boolean }>(`${base}/${id}/files/search?q=${encodeURIComponent(q)}`),
  file: (id: string, path: string) => request<{ path: string; resolved?: string; content: string }>(`${base}/${id}/file?path=${encodeURIComponent(path)}`),
  /** A picture, PDF or HTML file's address, and its bytes (HTML arrives cleaned, as text). */
  previewUrl: (id: string, path: string) => `${base}/${id}/file/preview?path=${encodeURIComponent(path)}`,
  preview: async (id: string, path: string): Promise<Blob> => {
    const res = await fetch(`${base}/${id}/file/preview?path=${encodeURIComponent(path)}`, { credentials: "same-origin" });
    if (!res.ok) { const body = await res.json().catch(() => ({})) as { error?: string }; throw new ApiError(body.error ?? res.statusText, res.status); }
    return res.blob();
  },
  /** The same file as a download (credentials removed); an address for a link, not a call. */
  downloadUrl: (id: string, path: string) => `${base}/${id}/file/download?path=${encodeURIComponent(path)}`,
  context: (id: string) => request<CodeContext>(`${base}/${id}/context`),
  /** The outside agent's own slash commands, as it listed them on the session's latest turn (empty for the local coder). */
  commands: (id: string) => request<CodeAgentCommands>(`${base}/${id}/commands`),
  nextSuggestion: (id: string) => request<{ suggestion: string | null }>(`${base}/${id}/next-suggestion`, { method: "POST" }),
  storage: () => request<CodeStorage>("/api/code/storage"),
  compact: (id: string, keepLast?: number) => request<{ message: string }>(`${base}/${id}/compact`, { method: "POST", body: JSON.stringify(keepLast === undefined ? {} : { keep_last: keepLast }) }),
  upload: (id: string, file: File) => { const form = new FormData(); form.append("file", file); return request<{ path: string; bytes: number }>(`${base}/${id}/upload`, { method: "POST", body: form }); },
  ready: () => request<CodeReady>("/api/coding/ready"),
  readiness: () => request<CodeReadiness>("/api/code/readiness"),
  connections: () => request<{ connections: GitConnection[] }>("/api/settings/git-connections"),
  /** S12: `attachments` are files already uploaded to this session's folder (name and the path the upload returned); omitted when there are none. */
  send: (id: string, text: string, attachments?: CodeAttachment[]) => request<{ turn_id?: string; queued_message_id?: string }>(`${base}/${id}/messages`, json({ text, ...(attachments && attachments.length ? { attachments } : {}) })),
  setTier: (id: string, tier: CodeTier) => request<CodeSession>(`${base}/${id}/tier`, { method: "PUT", body: JSON.stringify({ tier }) }),
  /** `allowed` is the second yes for edits by itself: the backend refuses that mode without it and records it. */
  setMode: (id: string, mode: CodeSession["mode"], allowed = false) => request<CodeSession>(`${base}/${id}/mode`, { method: "PUT", body: JSON.stringify(allowed ? { mode, confirm: "allow" } : { mode }) }),
  /** CODE-UX-01: the row menu's actions. Each answers with the updated session. */
  rename: (id: string, title: string) => request<CodeSession>(`${base}/${id}/title`, { method: "PUT", body: JSON.stringify({ title }) }),
  pin: (id: string, pinned: boolean) => request<CodeSession>(`${base}/${id}/pin`, { method: "PUT", body: JSON.stringify({ pinned }) }),
  archive: (id: string, archived: boolean) => request<CodeSession>(`${base}/${id}/archive`, { method: "PUT", body: JSON.stringify({ archived }) }),
  /** CODE-FIX-01: run the last message again after a turn that stopped on an error. */
  retry: (id: string) => request<{ turn_id: string; tier: CodeTier }>(`${base}/${id}/retry`, json({})),
  /** W1-F: carry on from where a stopped turn left off. */
  resume: (id: string) => request<{ turn_id: string; tier: CodeTier }>(`${base}/${id}/resume`, { method: "POST" }),
  /** Rule 12 step 11: the chat (conversation) that holds this session, for the old /apps/code links. */
  conversation: (id: string) => request<{ conversation_id: string }>(`${base}/${id}/conversation`),
  opened: (id: string) => request<CodeSession>(`${base}/${id}/opened`, json({})),
  /** Delete moves the session to the household Trash; restore is the Trash's own route (the Undo on the toast). */
  remove: (id: string) => request<{ ok: true }>(`${base}/${id}`, { method: "DELETE" }),
  restore: (id: string) => request<{ success: true }>(`/api/trash/coding_session/${id}/restore`, { method: "POST" }),
  /** Start the session's sandbox in the background (the next message then pays no start). Best effort. */
  warm: (id: string) => request<{ ok: true }>(`${base}/${id}/warm`, json({})).catch(() => undefined),
  /** Start a helper (a child session) under this one. `worker` is local, claude-code, codex or claude-api; the brief is the helper's first task. Agreed shape from the sub-sessions track; an older hub answers 404. */
  startHelper: (id: string, worker: string, brief: string) => request<{ session_id?: string }>(`${base}/${id}/children`, json({ worker, brief })),
  background: (id: string) => request<CodeBackgroundTask[]>(`${base}/${id}/background`),
  stopBackground: (id: string, task: string) => request<{ ok: true }>(`${base}/${id}/background/${encodeURIComponent(task)}/stop`, json({})),
  stop: (id: string) => request<{ ok: true }>(`${base}/${id}/stop`, json({})),
  /** W2-G: `scope` "session" keeps an allow for commands and file writes for the rest of this session. */
  /** The only way a companion's words reach the agent: the person's own press on one answer. */
  sendToAgent: (id: string, choice: { message_id: string }) => request<unknown>(`${base}/${id}/send-to-agent`, json(choice)),
  /** Copies one companion picture into the session's workspace, under assets/. */
  addToProject: (id: string, choice: { message_id: string; part_index: number }) => request<{ path: string }>(`${base}/${id}/add-to-project`, json(choice)),
  spokenLine: (id: string) => request<{ line: string }>(`${base}/${id}/spoken-line`),
  answer: (id: string, requestId: string, answer: "allow" | "deny", scope: "once" | "session" = "once", instead?: string) => request<{ ok: true }>(`${base}/${id}/requests/${requestId}`, json({ answer, scope, ...(instead ? { instead } : {}) })),
  /** W3-G: what this session already allows for commands and file writes, oldest first. */
  allowances: (id: string) => request<CodeAllowance[]>(`${base}/${id}/allowances`),
  /** W3-G: take one allowance back, so the same ask shows a card again. */
  removeAllowance: (id: string, allowanceId: string) => request<{ ok: true }>(`${base}/${id}/allowances/${allowanceId}`, { method: "DELETE" }),
  /** W2-A: answer one of the agent's numbered questions; the answer goes out as the next message. */
  answerQuestion: (id: string, requestId: string, answer: string) => request<{ turn_id?: string; queued_message_id?: string; position?: number }>(`${base}/${id}/questions/${requestId}`, json({ answer })),
  /** W2-I: mark one of the agent's review requests reviewed; a reply goes out as the next message. */
  answerReview: (id: string, requestId: string, reply?: string) => request<{ done: boolean; turn_id?: string; queued_message_id?: string; position?: number }>(`${base}/${id}/reviews/${requestId}`, json(reply === undefined ? {} : { reply })),
  useStandard: (id: string, turn: string) => request<{ ok: true }>(`${base}/${id}/turns/${turn}/use-standard`, json({})),
  cancelQueued: (id: string, messageId: string) => request<{ ok: true }>(`${base}/${id}/queue/${messageId}`, { method: "DELETE" }),
  /** W2-F: move a waiting message to the front; the running turn stops at its next tool step and this message runs next. */
  sendNow: (id: string, messageId: string) => request<{ ok: true }>(`${base}/${id}/queue/${messageId}/now`, { method: "POST" }),
  push: (id: string) => request<{ ok: true }>(`${base}/${id}/push`, json({ confirm: true })),
  pullRequest: (id: string) => request<{ url: string; number: number; draft: boolean }>(`${base}/${id}/pull-request`, json({ confirm: true })),
  undoPreview: (id: string, checkpointId: string) => request<{ available: boolean; files: string[]; count: number }>(`${base}/${id}/undo/preview?checkpoint_id=${encodeURIComponent(checkpointId)}`),
  undo: (id: string, checkpointId: string) => request<{ ok: true }>(`${base}/${id}/undo`, json({ checkpoint_id: checkpointId })),
  /** H3: what writing this session's copy into the person's folder would change. */
  applyPlan: (id: string) => request<ApplyPlan>(`${base}/${id}/apply`),
  /** H3: write the session's changes into the person's folder. A refusal (409) names the files that caused it, so this one reads the body itself instead of throwing. */
  apply: async (id: string): Promise<ApplyPlan | { error: string; files?: string[] }> => {
    const res = await fetch(`${base}/${id}/apply`, { method: "POST", credentials: "include", headers: { "content-type": "application/json" } });
    const body = await res.json().catch(() => ({})) as Partial<ApplyPlan> & { error?: string; files?: string[] };
    return res.ok ? (body as ApplyPlan) : { error: typeof body.error === "string" ? body.error : res.statusText, files: body.files };
  },
  /** H3: put the folder back the way the last finished apply left it. */
  applyUndo: (id: string) => request<{ ok: true }>(`${base}/${id}/apply/undo`, { method: "POST" }),
  /** CODE-UI-04 (AV7): the project note this session's project carries into new sessions; undo puts back the text before its last save. */
  note: (id: string) => request<ProjectNoteView>(`${base}/${id}/note`),
  noteUndo: (id: string) => request<ProjectNoteView>(`${base}/${id}/note/undo`, { method: "POST" }),
  noteRemove: (id: string) => request<ProjectNoteView>(`${base}/${id}/note`, { method: "DELETE" }),
  /** H3: the subfolders of a projects path (an empty path lists the projects folder itself). */
  browseProjects: (path: string) => request<CodeProjectBrowse>(`/api/code/import/browse?path=${encodeURIComponent(path)}`),
  /** H3: put a folder or one .zip / .tar.gz archive into a new subfolder of the projects folder. */
  uploadProject: (folder: string, source: { files: File[] } | { archive: File }) => {
    const form = new FormData();
    form.append("folder", folder);
    if ("archive" in source) form.append("archive", source.archive);
    // Each file goes up under its path inside the picked folder ("src/app.ts"), so the folder keeps its shape.
    else for (const file of source.files) form.append("files", file, file.webkitRelativePath?.split("/").slice(1).join("/") || file.name);
    return request<CodeProjectUpload>("/api/code/import/upload", { method: "POST", body: form });
  },
};
