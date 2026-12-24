// The Stack's wire shapes, hand-copied field-for-field from
// stack/backend/src/spec/schemas/. A follow-up swaps them for
// @maipai/spec once those schemas move into shared/spec.
import type { StackFitPlan } from "@maipai/spec/gen/ts/stack-fit-plan.js";
import type { StackJob as SpecStackJob } from "@maipai/spec/stack/ts/stack-job.js";
import type { ChatRoleContext } from "@maipai/spec/stack/ts/role-context.js";
import { z } from "zod";
export type { StackFitPlan };
/** Why the Stack froze a running image job: another kind of work had the computer (`GET /stack/v1/jobs/{id}`, additive; absent when not frozen or from an older Stack). */
export type StackJobPausedFor = "chat" | "vision" | "voice";
export const STACK_JOB_PAUSED_FOR: readonly StackJobPausedFor[] = ["chat", "vision", "voice"];
/** The pinned spec shape plus the pause fields the spec does not carry yet; the client reads them off the wire before the strict spec parse. */
export type StackJob = SpecStackJob & { paused_for?: StackJobPausedFor; paused_since?: string };

/** Additive ledger block from GET /stack/v1/memory. Older Stacks omit it. */
export interface StackMemoryLedger {
  reserved_bytes: number;
  warm_bytes: number;
  burst_bytes: number;
  budget_bytes: number;
  working_margin_bytes: number;
  free_bytes: number;
  queue_depth: { reserved: number; warm: number; burst: number };
  chat_paged_out: boolean;
}

/** One daily, counts-only memory and resource summary from the Stack. */
export interface StackDailyResources {
  date: string;
  chat_restarts_by_cause: Record<string, number>;
  engine_stops_by_cause: Record<string, number>;
  pauses: number;
  resumes: number;
  forced_resumes: number;
  paused_seconds: number;
  memory_actions: Record<string, number>;
  shrinks: number;
  restores: number;
  survivors_stopped: number;
  sweeps: { runs: number; freed_bytes: number };
  canary_restarts: number;
}

/** The memory watchdog block of GET /stack/v1/memory (stack/backend/src/routes/memory.ts). While `generation_paused` is true the
 * Stack refuses new picture and video jobs with 503 `no_memory`. Older Stacks omit it. Home reads only these two fields. */
export interface StackMemoryWatchdog {
  level: "normal" | "warn" | "critical";
  generation_paused: boolean;
}

/** The Stack's dev-load reading (`memory.dev-load`, memory note 4.2): what other programs hold. Optional and additive: Stacks that do not expose it omit the field. Names go to admins only. */
export interface StackDevLoad {
  others_bytes: number;
  processes: { name: string; bytes: number }[];
}

/** GET /stack/v1/capabilities: what this computer can ever run, per category and tier (from the governor's fits_ever). */
export interface StackCapabilityRow { category: "chat" | "image" | "video" | "music" | "voice"; tier: "standard" | "boost" | "max"; fits_ever: boolean; needs_bytes: number | null; cap_bytes: number; model: string | null }
export interface StackCapabilities { machine_class: string; total_bytes: number; rows: StackCapabilityRow[] }

/** GET /stack/v1/memory/reclaim lists idle models that can be unloaded; POST unloads them. Chat, busy items and generators are never listed. */
export interface StackReclaimList { items: { id: string; kind: string; bytes: number }[]; total_bytes: number; held_for_grace_bytes: number }
export interface StackReclaimResult { unloaded: number; freed_bytes: number }

export interface StackVoice {
  id: string; name: string; description: string; language: string; country: string;
  gender: "female" | "male" | "neutral" | "unknown";
  source: "preset" | "starter" | "community" | "cloned" | "unknown";
  engine?: string; onDisk: boolean;
  /** True on an engine's built-in voice when the engine can also speak a voice copied from a recording (additive; absent on an older Stack). */
  clips?: boolean; licence: string | null; revision: string;
  /** Built-in voice can use an optional trained voice model. Additive. */
  converts?: boolean;
  /** Who the Stack offers the voice to (for example everyone) and the picker group it belongs to (for example standard or recordings). Additive. */
  audience?: string; group?: string;
}

// Mirrors stack/backend/src/wire/voice.ts; move to @maipai/spec when a spec tag carries the voice shape.
export const StackVoiceSchema = z.object({
  id: z.string().trim().min(1),
  name: z.preprocess((v) => typeof v === "string" && v.trim() ? v.trim() : "unknown", z.string()),
  description: z.preprocess((v) => typeof v === "string" && v.trim() ? v.trim() : "unknown", z.string()),
  language: z.preprocess((v) => typeof v === "string" && v.trim() ? v.trim() : "unknown", z.string()),
  country: z.preprocess((v) => typeof v === "string" && v.trim() ? v.trim() : "unknown", z.string()),
  gender: z.preprocess((v) => ["female", "male", "neutral"].includes(String(v)) ? v : "unknown", z.enum(["female", "male", "neutral", "unknown"])).default("unknown"),
  source: z.preprocess((v) => ["preset", "starter", "community", "cloned"].includes(String(v)) ? v : "unknown", z.enum(["preset", "starter", "community", "cloned", "unknown"])).default("unknown"),
  engine: z.preprocess((v) => typeof v === "string" ? v : undefined, z.string().optional()),
  clips: z.preprocess((v) => typeof v === "boolean" ? v : undefined, z.boolean().optional()),
  converts: z.preprocess((v) => typeof v === "boolean" ? v : undefined, z.boolean().optional()),
  onDisk: z.preprocess((v) => typeof v === "boolean" ? v : false, z.boolean()),
  licence: z.preprocess((v) => typeof v === "string" || v === null ? v : null, z.string().nullable()),
  revision: z.preprocess((v) => typeof v === "string" && v.trim() ? v.trim() : "unknown", z.string()),
  // REG-02: the nonverbal tags this voice's engine honors (`tts.tags` on the Stack's voice entry). Absent on a Stack or engine without them.
  tags: z.preprocess((v) => Array.isArray(v) ? v.filter((t) => typeof t === "string") : undefined, z.array(z.string()).optional()),
  // VOICES-02: who the Stack offers the voice to (`all` or `adult`) and its picker group; absent on an older Stack.
  audience: z.preprocess((v) => typeof v === "string" && v.trim() ? v.trim() : undefined, z.string().optional()),
  group: z.preprocess((v) => typeof v === "string" && v.trim() ? v.trim() : undefined, z.string().optional()),
}).strip();

export interface FitPlanRequest {
  source: { url: string } | { path: string } | { repo: string; revision?: string };
  context_tokens?: number;
  kv_cache_type?: "f16" | "q8_0" | "q4_0";
}

// role-request.schema.json
export interface RoleRequest {
  /** A role id (`chat`, `coding`, `judge`, `router`, `embed`, `rerank`,
   * `vision`, `stt`, `tts`, `wakeword`, `image`, `video`, `music`) or an
   * installed model id. */
  model: string;
  /** Generator roles only: which of the tiered models the sizing profile
   * installed. */
  quality?: "fast" | "everyday" | "best";
  stream?: boolean;
  timeout_ms?: number;
  /** Passed to the engine unchanged. */
  [key: string]: unknown;
}

// role-reply-headers.schema.json: the three identity headers the Stack
// puts on every role-route reply, including a 503.
export interface RoleReplyHeaders {
  "x-maipai-engine": string;
  "x-maipai-model": string;
  "x-maipai-revision": string;
}

// health-item.schema.json
export interface HealthItem {
  /** Stable and unique per condition, `engine.crashed.chat`. */
  code: string;
  severity: "critical" | "error" | "warning";
  title: string;
  text: string;
  since: string;
  cause: string;
  fix?: {
    label: string;
    action:
      | "restart_engine"
      | "free_memory"
      | "retry_download"
      | "rollback_update"
      | "reinstall_engine"
      | "reinstall_model";
  };
}

// stack-setting.schema.json: the SettingsKey half (scope `device`,
// lives_in `stack`) plus the Stack's three fields.
export interface StackSetting {
  key: string;
  scope: "device";
  selector: "number" | "select" | "text" | "boolean";
  range?:
    | { min: number; max: number }
    | { options: Array<{ value: string; label: string }> };
  default: unknown;
  label: string;
  help?: string;
  section?: { id?: string; collapsed?: boolean; order?: number };
  level: "basic" | "advanced" | "expert";
  secret?: boolean;
  needs?: string[];
  lives_in: "stack";
  honoured_by: Array<"home" | "bot">;
  /** True when a change is held as `pending` until the service restarts. */
  needs_restart: boolean;
  /** The value the daemon is running with. */
  in_effect: unknown;
  /** A stored value not yet in effect, or null. */
  pending: unknown;
}

// GET /stack/v1/roles
export const ROLE_IDS = [
  "chat",
  "coding",
  "judge",
  "router",
  "embed",
  "rerank",
  "vision",
  "stt",
  "tts",
  "wakeword",
  "image",
  "video",
  "music",
] as const;

export type RoleId = (typeof ROLE_IDS)[number];

export interface RoleState {
  state: "notInstalled" | "installed" | "loaded" | "ready" | "offline";
  since: string;
  checkedAt?: string;
  reason?: string | null;
}

export interface RoleInfo extends ChatRoleContext {
  id: RoleId;
  label: string;
  wire: "chat" | "embeddings" | "rerank" | "transcription" | "speech" | "job";
  residency: "resident" | "jit" | "installed";
  endpoints: string[];
  quality: Array<"fast" | "everyday" | "best">;
  sharesModelWith: RoleId | null;
  state: RoleState;
  reason: string | null;
  model: {
    id: string;
    sizeBytes: number | null;
    measuredFootprintBytes: number | null;
    measuredContextLength: number | null;
    estimated: boolean;
    /** VISION-02b: the role's process reads pictures (its projector loaded
     * and read the check picture); absent on an older Stack. */
    imageInput?: boolean;
  } | null;
  /** VISION-02b: the most tokens one picture takes in the chat process
   * (its declared --image-max-tokens); null or absent when it reads none. */
  picture_tokens_max?: number | null;
  /** A classified plain sentence for why the role is offline (Metal compiler, memory, host fault); null or absent for anything else, never raw engine text. */
  plain_reason?: string | null;
  /** REG-02: the nonverbal tags the role's engine honors (`tts.tags`), tts role only; absent or empty means none. */
  tts?: { engine?: string; requested?: string; tags?: string[]; fallback_reason?: string | null };
  check: {
    state: "not checked" | "passed" | "failed" | "skipped";
    at: string | null;
    reason: string | null;
    stale: boolean;
  };
  /** The model file the role's process was started on (`actual`) against the
   * one the Stack pinned (`expected`); for the embed role both are the .gguf
   * file name. Absent on an older Stack. */
  identity?: { ok: boolean; expected: string | null; actual: string | null; reason: string | null };
  /** CODE-STACK-01: the coding role only. Which engine serves it and why the faster one is not in use; absent on other roles and on an older Stack. */
  coding?: { state: "notInstalled" | "installed" | "loading" | "ready" | "busy" | "offline"; engine?: "llama-server" | "splash"; engine_requested?: "auto" | "llama-server" | "splash"; engine_reason?: string | null; cannot_fit_reason?: string | null; keep_warm_minutes?: number; slots?: number | null; slots_busy?: number };
  /** Models the Stack can select for a chat request. Present on the chat
   * role response; absent when Home itself is the source of role state. */
  models?: Array<{ id: string; name: string }>;
}

export interface RolesListResponse {
  roles: RoleInfo[];
}

// GET /stack/v1/engines
export interface EngineInfo {
  id: string;
  name: string;
  label: string;
  platform: string;
  arch: string;
  verified: boolean;
  installed: boolean;
  matchesThisMachine: boolean;
  running: string | null;
  currentTag: string | null;
  newestTag: string | null;
  current: boolean;
  notCurrent: boolean;
  needsRestart: boolean;
  state: "current" | "notCurrent";
  stateReason: "newer installed" | "newer available" | null;
  directory: string;
  roleState: string;
  roleReason: string | null;
  /** A newer upstream release than the installed build (ENGINE-UPDATE-01), with the date the Stack first noticed it. */
  update?: { newest: string; since: string } | null;
}

export interface EnginesListResponse {
  engines: EngineInfo[];
}

// GET /stack/v1/hardware/budget
export interface BudgetResponse {
  totalMemoryBytes: number;
  capBytes: number;
  freeMemoryBytes: number;
  availablePercent: number;
  pressure: "normal" | "warn" | "critical";
  margin_bytes?: number;
  profile?: string | null;
  slots?: Array<{ category: "chat" | "pictures" | "video" | "music" | "voice" | "stems"; tier: "reduced" | "standard" | "boost" | "max"; model: string | null; peak_bytes: number | null; verified: boolean; basis?: string; resident_bytes?: number | null; fits_ever?: boolean }>;
  /** TIER-BUDGET-01: what is free now and the room a job may use, in bytes. Absent on an older Stack. */
  free_now_bytes?: number;
  room_bytes?: number;
  memoryReadingDegraded: boolean;
  loaded: Array<{
    id: string;
    kind: "resident" | "jit" | "generator";
    peakBytes: number;
    measured: boolean;
    lastUsedAt: string;
    idleTtlSeconds: number;
    pinned: boolean;
    pid: number | null;
  }>;
  queue: Array<{ id: string; position: number; kind: "resident" | "jit" | "generator" }>;
}

// GET/POST /stack/v1/updates, /updates/check
export interface StackEngineUpdate {
  name: string;
  installed: string | null;
  available: string | null;
  availableKnown: boolean;
  lastChecked: string | null;
  notes: string | null;
}

export interface StackModelUpdate {
  id: string;
  installed: string;
  available: string | null;
}

export interface StackUpdatesState {
  checksEnabled: boolean;
  engines: StackEngineUpdate[];
  models: { lastChecked: string | null; entries: StackModelUpdate[] };
  recommendations: unknown[];
}

// POST /stack/v1/updates/engines/{name}/apply
export interface StackEngineApplyResult {
  applied: boolean;
  tag: string | null;
  previous: string | null;
}

// POST /stack/v1/updates/engines/{name}/rollback
export interface StackEngineRollbackResult {
  ok: true;
  tag: string;
}

// POST /stack/v1/storage/sweep
export interface StackStorageSweepResult {
  removed: string[];
}

// POST /stack/v1/check, GET /stack/v1/check/latest
export interface StackCheckRoleResult {
  role: string;
  ok: boolean;
  ms: number;
  reason: string | null;
  loadMs: number | null;
  skipped?: boolean;
}

export interface StackCheckRun {
  at: string;
  ok: boolean;
  results: StackCheckRoleResult[];
  fitTogether: { ok: boolean; reason: string | null };
  reason: string | null;
  generation: number;
}

// The failure body every role route returns with an error status.
export interface FailureBody {
  error: string | {
    code?: number;
    message?: string;
    type?: string;
    n_ctx?: number;
    n_prompt_tokens?: number;
  };
  offline_reason?: string;
  roles?: string[];
  model?: string;
  reason?: string;
  missing?: string[];
  job?: string;
  role?: string;
  state?: string;
  kind?: string;
}

/** GET /stack/v1/engines/self-heal (ROBUST-01): the Stack's own restarts of engines that stopped. */
export interface StackSelfHealEvent { id: string; kind: "crashed" | "healed" | "gave_up" | "requested_by_canary"; at: string; role: string; cause: string; causeKind: string; seconds?: number; crashedAt?: string; attempts?: number }
export interface StackSelfHeal { enabled: boolean; crashesByDay: Array<{ day: string; crashes: number; healed: number; gaveUp: number }>; events: StackSelfHealEvent[]; stopped: string[]; healing: string[]; blocker?: string | null }
