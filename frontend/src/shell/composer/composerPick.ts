import { i18n } from "@lingui/core";
import { useSyncExternalStore } from "react";
import { modeName } from "@/apps/code/codeWords";

// COMPOSER-PICK-01 (Phase 1, UI and local state only): the one small "Auto" control left of Send says who answers the next message.
// Chat choices are the shipped Answer style (Instant, Thinking); Code agents exist only for a person with coding on.
// The model and effort lists are fallbacks the hub's lists replace; no fallback carries a usage figure or a cost (usage comes only from workerUsage()). The last pick becomes the person's default
// for new chats, kept in this browser (no new permission or preference storage in Phase 1).

export type CodeAgentId = "local" | "claude-code" | "codex" | "claude-api";
export type Effort = "low" | "medium" | "high" | "xhigh" | "max";
export type PermissionMode = "ask" | "auto_edit" | "plan" | "full_access";

export type ComposerChoice =
  | { kind: "auto" }
  | { kind: "chat"; id: "instant" | "thinking" }
  | { kind: "code"; agent: CodeAgentId; model: string; effort: Effort };

export type ChatLevel = "boost" | "max";
/** `level` is a coding-off person's Boost or Max; with coding on the level is the local coder's own "model". */
export interface ComposerPickState { choice: ComposerChoice; permission: PermissionMode; level?: ChatLevel | undefined }

const isLevel = (value: unknown): value is ChatLevel => value === "boost" || value === "max";
/** PREP-52: the level a plain chat turn carries, undefined for Standard. The hub checks who may use it. */
export function chatLevelOfPick(state: ComposerPickState): ChatLevel | undefined {
  if (state.choice.kind === "code") return state.choice.agent === "local" && isLevel(state.choice.model) ? state.choice.model : undefined;
  return state.level;
}

export const DEFAULT_PICK: ComposerPickState = { choice: { kind: "auto" }, permission: "ask" };

export interface AgentModel { value: string; label: string; detail?: string }
export interface AgentMeter { id: string; label: string; value: string; percent?: number }
export interface CodeAgentFixture {
  id: CodeAgentId;
  name: string;
  /** One plain line under the name on the right side. */
  note: string;
  /** False: the person has no account for it yet, so the menu shows a "Set up" row instead of a choice. */
  ready: boolean;
  /** The program itself said it is signed in and ready. Only such a provider is offered in the menu (owner rule, 2026-12-30). */
  confirmed?: boolean;
  /** The small figure beside the name in the list (usage, or where it runs). */
  usage: string;
  /** Model rows. The local coder has none: its "model" slot holds its level. */
  models: readonly AgentModel[];
  efforts: readonly Effort[];
  defaultModel: string;
  defaultEffort: Effort;
  meters: readonly AgentMeter[];
}

const words = (id: string, message: string) => i18n._({ id, message });

/** Fixture agent list: model and effort lists come from each agent in Phase 2; usage comes from the Accounts data. */
export function codeAgentFixtures(): readonly CodeAgentFixture[] {
  return [
    { id: "local", name: words("Local coder", "Local coder"), note: words("Stays on this Home.", "Stays on this Home."), ready: true, usage: words("stays home", "stays home"),
      models: [{ value: "standard", label: words("Standard", "Standard"), detail: words("everyday coding", "everyday coding") }, { value: "boost", label: words("Boost", "Boost"), detail: words("harder tasks", "harder tasks") }, { value: "max", label: words("Max", "Max"), detail: words("the strongest", "the strongest") }],
      efforts: [], defaultModel: "standard", defaultEffort: "medium", meters: [] },
    { id: "claude-code", name: "Claude Code", note: words("Your Claude plan", "Your Claude plan"), ready: true, usage: "",
      models: [{ value: "fable-5.2", label: "Fable 5.2", detail: words("most capable", "most capable") }, { value: "opus-5.5", label: "Opus 5.5", detail: words("hard problems", "hard problems") }, { value: "sonnet-5.5", label: "Sonnet 5.5", detail: words("everyday coding", "everyday coding") }, { value: "haiku-5.5", label: "Haiku 5.5", detail: words("fast and light", "fast and light") }],
      efforts: ["low", "medium", "high", "xhigh", "max"], defaultModel: "sonnet-5.5", defaultEffort: "high", meters: [] },
    { id: "codex", name: "Codex", note: words("Your ChatGPT plan", "Your ChatGPT plan"), ready: true, usage: "",
      models: [{ value: "gpt-6-luna", label: "GPT-6 Luna", detail: words("listed by Codex", "listed by Codex") }],
      efforts: ["low", "medium", "high", "xhigh"], defaultModel: "gpt-6-luna", defaultEffort: "medium", meters: [] },
    { id: "claude-api", name: "Claude API", note: words("Pay per use", "Pay per use"), ready: false, usage: "",
      models: [{ value: "opus-5.5", label: "Opus 5.5" }, { value: "sonnet-5.5", label: "Sonnet 5.5" }, { value: "haiku-5.5", label: "Haiku 5.5" }],
      efforts: ["low", "medium", "high", "xhigh", "max"], defaultModel: "sonnet-5.5", defaultEffort: "medium", meters: [] },
  ];
}

/** The one list of session modes. plan, ask and auto_edit keep the hub's wire names. Each line says what the hub really does. */
export interface PermissionDef { id: PermissionMode; label: string; line: string; warning?: string }
export function permissionDefs(fullAccessWarning?: string): readonly PermissionDef[] {
  const all: PermissionDef[] = [
    { id: "plan", label: modeName("plan"), line: i18n._({ id: "Plans only. No edits.", message: "Plans only. No edits." }) },
    { id: "ask", label: modeName("ask"), line: i18n._({ id: "Asks before edits or commands.", message: "Asks before edits or commands." }) },
    { id: "auto_edit", label: modeName("auto_edit"), line: i18n._({ id: "Edits, runs commands, no asking.", message: "Edits, runs commands, no asking." }) },
    ...(fullAccessWarning ? [{ id: "full_access" as const, label: modeName("full_access"), line: i18n._({ id: "Does everything without asking.", message: "Does everything without asking." }), warning: fullAccessWarning }] : []),
  ];
  return all;
}
export function permissionWords(mode: PermissionMode): string { return (permissionDefs(" ").find((def) => def.id === mode) ?? permissionDefs()[1]!).label; }
export const PERMISSION_MODES: readonly PermissionMode[] = ["plan", "ask", "auto_edit"];
/** The row a session's mode menu marks. The session's own mode wins. A remembered Full access pick is never marked on a session that is not in it:
 * a marked row is taken as already allowed, so tapping it would skip the second yes. */
export function markedMode(sessionMode: string, pick: PermissionMode): PermissionMode {
  if (sessionMode === "full_access" || PERMISSION_MODES.includes(sessionMode as PermissionMode)) return sessionMode as PermissionMode;
  return pick === "full_access" ? "ask" : pick;
}

/** What a worker's options route reported (same shape for every worker); the local coder's levels are the tier names the hub returns. */
export interface LiveWorkerOptions { state: "ready" | "not_signed_in" | "offline" | "not_installed" | "wrong_version" | "not_responding"; line: string | null; models: { id: string; name: string; description?: string }[]; efforts: { id: string; name: string }[]; current: { model: string | null; effort: string | null } }
export interface LiveAgentData { codex?: LiveWorkerOptions; "claude-code"?: LiveWorkerOptions; tiers?: readonly string[] }
const cap = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

/** S1: the picker's agent list. The lists come from the programs (a route that answers); a route that does not answer keeps the fixture.
 * A worker that is not ready shows the route's own line and no lists. The Claude API row stays hidden (not available on this home). */
export function mergeLiveAgents(fixtures: readonly CodeAgentFixture[], live: LiveAgentData): readonly CodeAgentFixture[] {
  return fixtures.filter((agent) => agent.id !== "claude-api").map((agent): CodeAgentFixture => {
    if (agent.id === "local") {
      // Only levels that run are offered (PREP-50): until the hub names them, the default alone.
      const tiers = live.tiers?.length ? live.tiers : [agent.defaultModel];
      const models = tiers.map((tier) => agent.models.find((m) => m.value === tier) ?? { value: tier, label: cap(tier) });
      return { ...agent, models, defaultModel: models.some((m) => m.value === agent.defaultModel) ? agent.defaultModel : models[0]!.value };
    }
    const options = agent.id === "codex" ? live.codex : agent.id === "claude-code" ? live["claude-code"] : undefined;
    if (!options || !Array.isArray(options.models) || !Array.isArray(options.efforts)) return agent;
    if (options.state !== "ready") return { ...agent, ready: false, confirmed: true, note: options.line ?? agent.note, usage: "", models: [], efforts: [], meters: [] };
    const models = options.models.map((m) => ({ value: m.id, label: m.name, ...(m.description ? { detail: m.description } : {}) }));
    const efforts = options.efforts.map((e) => e.id as Effort);
    return { ...agent, ready: true, confirmed: true, models, efforts, meters: [],
      defaultModel: options.current.model ?? models[0]?.value ?? agent.defaultModel, defaultEffort: (options.current.effort ?? efforts[0] ?? agent.defaultEffort) as Effort };
  });
}

export function defaultChoiceForAgent(agent: CodeAgentFixture): ComposerChoice {
  return { kind: "code", agent: agent.id, model: agent.defaultModel, effort: agent.defaultEffort };
}

/** How much the closed picker says. One definition of where the level shows: a phone has room for the worker name only (the sheet holds the
 * rest); where a Level control sits beside the mode (a session is open on a wider screen) the label leaves the level out; otherwise it is whole. */
/** The menu's and the closed control's name for a provider. */
export function providerName(agent: CodeAgentId): string {
  return agent === "local" ? i18n._({ id: "Local", message: "Local" }) : agent === "claude-code" ? "Claude" : agent === "codex" ? "Codex" : "Claude API";
}
export function effortWord(effort: Effort): string {
  const all: Record<Effort, string> = { low: words("Low", "Low"), medium: words("Medium", "Medium"), high: words("High", "High"), xhigh: words("Extra high", "Extra high"), max: words("Max", "Max") };
  return all[effort] ?? effort;
}

export type PickerLabelDetail = "full" | "no-level" | "name";
export function pickerLabelDetail({ phone, levelControlVisible }: { phone: boolean; levelControlVisible: boolean }): PickerLabelDetail {
  return phone ? "name" : levelControlVisible ? "no-level" : "full";
}

/** The words the closed control shows: "Local Max · Thinking", "Claude Sonnet 5.6 · Medium" (less, per `detail`). With coding off it is "Auto" or the chat style. */
export function pickLabel(choice: ComposerChoice, chatWord: (id: "instant" | "thinking") => string, detail: PickerLabelDetail = "full", local?: { thinking: boolean }, agents: readonly CodeAgentFixture[] = codeAgentFixtures()): string {
  // `local` is given with coding on, where there is no Auto or chat-style row: such a stored pick is the local coder at its default level.
  const shown: ComposerChoice = local && choice.kind !== "code" ? { kind: "code", agent: "local", model: "standard", effort: "medium" } : choice;
  if (shown.kind === "auto") return i18n._({ id: "Auto", message: "Auto" });
  if (shown.kind === "chat") return chatWord(shown.id);
  // The programs' own model names (the live lists), so a model the fixtures never heard of is still named.
  const agent = agents.find((entry) => entry.id === shown.agent);
  const name = providerName(shown.agent);
  if (detail === "name") return name;
  // A local level picked before and no longer offered runs as the default level, so that is the one named.
  const offered = agent?.models.find((entry) => entry.value === shown.model) ?? (shown.agent === "local" ? agent?.models.find((entry) => entry.value === agent.defaultModel) : undefined);
  const model = offered?.label ?? shown.model;
  // A model name that already starts with the provider's word is not prefixed twice.
  const head = model.startsWith(`${name} `) ? model : `${name} ${model}`;
  // The local coder's "model" is its level, so where the Level control already shows it the label is the provider alone.
  if (detail === "no-level") return shown.agent === "local" ? name : head;
  // Boost and Max are thinking levels, so Thinking is on with them.
  const level = shown.agent === "local" ? (local?.thinking || isLevel(offered?.value) ? i18n._({ id: "Thinking", message: "Thinking" }) : "") : effortWord(shown.effort);
  return level ? `${head} \u00b7 ${level}` : head;
}

/** The fields a pick adds to the real create call. The local coder sends no worker (its level is the tier); an outside worker sends
 * worker, model_id and effort directly (the mid-session change is the worker's own choice route). Full access is never part of create. */
export interface PickCreateFields { worker?: Exclude<CodeAgentId, "local">; model_id?: string; effort?: Effort; tier?: "standard" | "boost" | "max"; mode: "plan" | "ask" | "auto_edit" }
export function pickToCreateFields(state: ComposerPickState): PickCreateFields {
  const mode: PickCreateFields["mode"] = state.permission === "full_access" ? "ask" : state.permission;
  const choice = state.choice;
  if (choice.kind !== "code") return { mode };
  if (choice.agent === "local") return choice.model === "standard" || choice.model === "boost" || choice.model === "max" ? { tier: choice.model, mode } : { mode };
  return { worker: choice.agent, model_id: choice.model, effort: choice.effort, mode };
}
/** PREP-42: what a plain chat turn carries so a coding session it starts uses the person's local-coder pick; nothing for any other pick. */
export function pickToTurnCodePick(state: ComposerPickState): Pick<PickCreateFields, "tier" | "mode"> | undefined {
  if (state.choice.kind !== "code" || state.choice.agent !== "local") return undefined;
  const { tier, mode } = pickToCreateFields(state);
  return { ...(tier ? { tier } : {}), mode };
}
/** S1: what the composer pick changes on an open session's own worker, sent just before a message (null when it already matches, is another worker, or is no code pick). */
export function pickChangeForSend(state: ComposerPickState, session: { agent_kind?: string | undefined; model?: string | null | undefined; effort?: string | null | undefined }): { route: string; change: { model?: string; effort?: string } } | null {
  const choice = state.choice;
  if (choice.kind !== "code" || choice.agent === "local" || (session.agent_kind ?? "").replace("_", "-") !== choice.agent) return null;
  const change: { model?: string; effort?: string } = {};
  if (choice.model && choice.model !== session.model) change.model = choice.model;
  if (choice.effort && choice.effort !== session.effort) change.effort = choice.effort;
  return Object.keys(change).length ? { route: choice.agent, change } : null;
}
/** The route name of a worker's own options and choice routes under /api/code/workers/, or null for the local coder. */
export function workerRoute(agent: CodeAgentId): string | null { return agent === "local" ? null : agent; }

const KEY = (personId: string) => `maipai.composer.pick.${personId}`;

/** Reads the person's last pick. A coding-off person never gets a Code choice back, whatever is stored. */
export function readPick(storage: Pick<Storage, "getItem"> | undefined, personId: string, codingOn: boolean): ComposerPickState {
  try {
    const raw = storage?.getItem(KEY(personId));
    if (!raw) return DEFAULT_PICK;
    const parsed = JSON.parse(raw) as Partial<ComposerPickState>;
    const choice = parsed.choice;
    const permission = parsed.permission !== "full_access" && PERMISSION_MODES.includes(parsed.permission as PermissionMode) ? (parsed.permission as PermissionMode) : "ask";
    const level = !codingOn && isLevel(parsed.level) ? { level: parsed.level } : {};
    // Owner decision 2027-01-01: every new chat starts on the local chat choice. A pick of Thinking, Claude, Codex or Claude API
    // holds for the chat it was made in and is not read back; only the permission mode and the level are remembered.
    return { choice: DEFAULT_PICK.choice, permission: codingOn ? permission : "ask", ...level };
  } catch { return DEFAULT_PICK; }
}

export function writePick(storage: Pick<Storage, "setItem"> | undefined, personId: string, state: ComposerPickState): void {
  try { storage?.setItem(KEY(personId), JSON.stringify(state)); } catch { /* a full or blocked store keeps the pick for this tab only */ }
}

// One small external store, so the control, the slash menu and the placeholder read the same pick without a wrapper component.
let current: ComposerPickState = DEFAULT_PICK;
let currentPerson: string | undefined;
let menuOpenRequest = 0;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((fn) => fn());
const storageOf = () => (typeof localStorage === "undefined" ? undefined : localStorage);

export function loadPick(personId: string, codingOn: boolean): void {
  if (currentPerson === personId) return;
  currentPerson = personId;
  current = readPick(storageOf(), personId, codingOn);
  emit();
}
export function setPick(next: Partial<ComposerPickState>): void {
  current = { ...current, ...next };
  if (currentPerson) writePick(storageOf(), currentPerson, current);
  emit();
}
/** A new chat starts on the local chat choice, whatever was picked in the last one (owner decision 2027-01-01). */
export function startNewChatPick(): void { if (current.choice !== DEFAULT_PICK.choice) setPick({ choice: DEFAULT_PICK.choice }); }
export function resetPickStore(): void { current = DEFAULT_PICK; currentPerson = undefined; menuOpenRequest = 0; emit(); }
/** `/model` and `/mode` ask the control to open. */
export function requestMenu(which: "pick" | "permission"): void { menuOpenRequest = which === "pick" ? 1 : 2; emit(); }
export function takeMenuRequest(): number { const value = menuOpenRequest; menuOpenRequest = 0; return value; }
export const subscribePick = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
export const getPick = () => current;
export const useComposerPick = (): ComposerPickState => useSyncExternalStore(subscribePick, getPick);
export const useMenuRequest = (): number => useSyncExternalStore(subscribePick, () => menuOpenRequest);

export interface SlashHandlers { openPicker: () => void; openPermission: () => void; stop: () => void; newChat: () => void; plan: () => void }
export interface ComposerSlash { id: string; label: string; description: string; execute: () => void }

/** The five composer commands, for a person with coding on. */
export function composerSlashCommands(handlers: SlashHandlers): ComposerSlash[] {
  return [
    { id: "mode", label: "/mode", description: i18n._({ id: "Set how much it asks", message: "Set how much it asks" }), execute: handlers.openPermission },
    { id: "model", label: "/model", description: i18n._({ id: "Choose who answers", message: "Choose who answers" }), execute: handlers.openPicker },
    { id: "stop", label: "/stop", description: i18n._({ id: "Stop the answer", message: "Stop the answer" }), execute: handlers.stop },
    { id: "new", label: "/new", description: i18n._({ id: "New conversation", message: "New conversation" }), execute: handlers.newChat },
    { id: "plan", label: "/plan", description: i18n._({ id: "Plan, change nothing", message: "Plan, change nothing" }), execute: handlers.plan },
  ];
}

/** The composer's opening line for a person with coding on; undefined for anyone else, whose box keeps the plain message line (no task, no code). */
export function composerPlaceholder(codingOn: boolean): string | undefined {
  return codingOn ? i18n._({ id: "Ask, give a task, or start on code", message: "Ask, give a task, or start on code" }) : undefined;
}

/** `@` names for agents the person can force as the recipient (set-up agents only). */
export function agentMentionItems(codingOn: boolean): Array<{ id: string; type: "agent"; label: string; description: string }> {
  if (!codingOn) return [];
  return codeAgentFixtures().filter((agent) => agent.ready).map((agent) => ({ id: `agent-${agent.id}`, type: "agent" as const, label: agent.name, description: i18n._({ id: "Send this message to it", message: "Send this message to it" }) }));
}
