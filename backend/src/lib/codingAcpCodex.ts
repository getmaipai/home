// The Codex worker definition: everything Home knows about Codex that is not plain ACP. It reads what the pinned codex-acp adapter reports
// (models, effort levels, modes, limits, the context meter) and never keeps a list of its own, so a new Codex model shows up without a Home change.
// Shapes were recorded from the real adapter (tests/fixtures/codex-acp, made by scripts/bench/codexRealCheck.mjs). Home never holds the Codex login:
// it starts the unmodified adapter, which uses the login the person made on this computer.

import { setCodexReading } from "@/lib/codingCodexReading";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { codingSessions } from "@/db/schema";
import { disconnectPersonLogin, personAgentEnv, personHomeFor } from "@/lib/codingPersonHome";
import { ACP_ADAPTERS, CODING_COMPONENT_MISSING_LINE, acpInstalled, acpLaunchFor, acpRoot, adapterEnv, type AcpWorkerHooks } from "@/lib/codingAcp";
import { AcpClient, AcpError, type AcpLaunch } from "@/lib/codingAcpClient";
import { CODEX_FENCED_ENV, hubFenceLine, hubFenceOrNull } from "@/lib/codingFence";
export { CODEX_FENCED_ENV };
import { listCodingEvents, recordCodingEvent } from "@/lib/codingEvents";
import { CodingTurnError } from "@/lib/codingTurns";

export interface CodexChoice { id: string; name: string; description?: string }
export interface CodexOptions {
  models: CodexChoice[]; efforts: CodexChoice[]; modes: CodexChoice[]; speeds: CodexChoice[];
  current: { model: string | null; effort: string | null; mode: string | null; speed: string | null };
}
type ConfigOption = { id?: unknown; currentValue?: unknown; options?: unknown };
const choices = (option: ConfigOption | undefined): CodexChoice[] => (Array.isArray(option?.options) ? option.options : [])
  .filter((o: any) => typeof o?.value === "string" && o.value)
  .map((o: any) => ({ id: String(o.value).slice(0, 100), name: String(o.name ?? o.value).slice(0, 100), ...(typeof o.description === "string" && o.description ? { description: o.description.slice(0, 300) } : {}) }));
const currentOf = (option: ConfigOption | undefined): string | null => (typeof option?.currentValue === "string" && option.currentValue ? option.currentValue : null);

/** The models, effort levels, modes and speeds Codex offers, from a `session/new`, `session/load` or `session/set_config_option` answer. Empty lists when the adapter reported none. */
export function codexOptionsOf(answer: unknown): CodexOptions {
  const list: ConfigOption[] = Array.isArray((answer as any)?.configOptions) ? (answer as any).configOptions : [];
  const by = (id: string): ConfigOption | undefined => list.find((o) => o?.id === id);
  return {
    models: choices(by("model")), efforts: choices(by("reasoning_effort")), modes: choices(by("mode")), speeds: choices(by("fast-mode")),
    current: { model: currentOf(by("model")), effort: currentOf(by("reasoning_effort")), mode: currentOf(by("mode")), speed: currentOf(by("fast-mode")) },
  };
}

/** The config ids Home sets on a Codex session. */
export const CODEX_CONFIG = { model: "model", effort: "reasoning_effort", mode: "mode", plan: "collaboration_mode" } as const;

/** What to set so the person's choice holds: only values the adapter itself offered are sent; anything else is refused with a plain line. */
export function codexChoiceSteps(options: CodexOptions, want: { model?: string | null; effort?: string | null }): { steps: { configId: string; value: string }[]; problem: string | null } {
  const steps: { configId: string; value: string }[] = [];
  if (want.model && want.model !== options.current.model) {
    if (!options.models.some((m) => m.id === want.model)) return { steps: [], problem: `Codex does not offer the model "${want.model}" on this account. Pick one from the list, then try again.` };
    steps.push({ configId: CODEX_CONFIG.model, value: want.model });
  }
  if (want.effort && want.effort !== options.current.effort) {
    if (!options.efforts.some((e) => e.id === want.effort)) return { steps: [], problem: `Codex does not offer the effort level "${want.effort}" for this model. Pick one from the list, then try again.` };
    steps.push({ configId: CODEX_CONFIG.effort, value: want.effort });
  }
  return { steps, problem: null };
}

/** Home's session mode to Codex's own approval preset. Home never picks full access, and never the auto review preset: an ask always comes to the person. */
export function codexModeFor(homeMode: string, fenced = false): { mode: "read-only" | "workspace-write" | "external-sandbox"; plan: boolean } {
  // Inside Home's fence Codex's own sandbox cannot start (macOS refuses a sandbox inside a sandbox, measured on the real adapter), so every Home mode uses the
  // adapter's host-sandbox preset, offered when it is started with CODEX_FENCED_ENV. It asks before each command and edit; Home's brake answers (yes for edits by
  // itself and for Full access inside the folder). Codex's own full-access preset is never used.
  if (fenced) return { mode: "external-sandbox", plan: homeMode === "plan" };
  if (homeMode === "plan") return { mode: "read-only", plan: true };
  if (homeMode === "auto_edit" || homeMode === "unattended") return { mode: "workspace-write", plan: false };
  // full_access stays in Codex's asking preset on purpose: Home's brake answers yes inside the session folder, and Codex's own full-access preset is never used.
  return { mode: "read-only", plan: false }; // ask, measure_first, full_access: every edit and every network call asks first
}

/** `window` is the spec usage event's window name (five_hour, seven_day) when the length is one of those, else the adapter's own meter id. */
export interface CodexLimitWindow { window: string; label: string; used_percent: number; window_minutes: number | null; resets_at: string | null }
export interface CodexLimits { windows: CodexLimitWindow[]; exhausted: boolean }
/** ISO 8601 durations as Codex sends them (PT5H, P7D) to minutes; null when it is another shape. */
export function windowMinutes(window: unknown): number | null {
  const m = typeof window === "string" ? /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?$/.exec(window) : null;
  if (!m || (!m[1] && !m[2] && !m[3])) return null;
  return Number(m[1] ?? 0) * 1440 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0);
}
/** The 5 hour and weekly limits from `quota/status`. Only the `codex` pool counts: the `credits` pool reads exhausted on a subscription with no credits while the subscription still works. */
export function codexLimitsOf(quota: unknown): CodexLimits | null {
  const pool = (Array.isArray((quota as any)?.pools) ? (quota as any).pools : []).find((p: any) => p?.poolId === "codex");
  if (!pool) return null;
  const windows: CodexLimitWindow[] = (Array.isArray(pool.meters) ? pool.meters : [])
    .filter((m: any) => Number.isFinite(Number(m?.usedPercent)))
    .map((m: any) => ({ window: windowMinutes(m.window) === 300 ? "five_hour" : windowMinutes(m.window) === 10080 ? "seven_day" : String(m.meterId ?? "limit").slice(0, 40), label: String(m.label ?? m.meterId ?? "Limit").slice(0, 40), used_percent: Math.min(100, Math.max(0, Math.round(Number(m.usedPercent) * 10) / 10)), window_minutes: windowMinutes(m.window), resets_at: typeof m.resetsAt === "string" && !Number.isNaN(Date.parse(m.resetsAt)) ? new Date(m.resetsAt).toISOString() : null }));
  return { windows, exhausted: pool.state === "exhausted" || windows.some((w) => w.used_percent >= 100) };
}

/** The context meter from a `usage_update`: how full the model's window is. Null when the update carries none. */
export function codexContextOf(update: unknown): { used_tokens: number; window_tokens: number; used_percent: number } | null {
  const used = Number((update as any)?.used); const size = Number((update as any)?.size);
  if ((update as any)?.sessionUpdate !== "usage_update" || !Number.isFinite(used) || !Number.isFinite(size) || size <= 0) return null;
  return { used_tokens: Math.max(0, Math.round(used)), window_tokens: Math.round(size), used_percent: Math.min(100, Math.max(0, Math.round((used / size) * 1000) / 10)) };
}

export interface CodexFileChange { path: string; change: "add" | "edit" | "delete"; old_text: string | null; new_text: string | null }
/** The file changes a tool call carries (Codex sends them as `diff` content blocks on its edit tool). Paths inside the workspace are made relative to it; text is capped. */
export function codexDiffsOf(update: unknown, workspace?: string): CodexFileChange[] {
  const blocks = Array.isArray((update as any)?.content) ? (update as any).content : [];
  const cap = (v: unknown): string | null => (typeof v === "string" ? v.slice(0, 200_000) : null);
  return blocks.filter((b: any) => b?.type === "diff" && typeof b.path === "string" && b.path).map((b: any) => {
    const root = workspace ? `${workspace.replace(/\/+$/, "")}/` : "";
    const path = root && b.path.startsWith(root) ? b.path.slice(root.length) : b.path;
    const oldText = cap(b.oldText); const newText = cap(b.newText);
    const kind = b._meta?.kind;
    return { path: path.slice(0, 1000), change: kind === "add" || (oldText === null && newText !== null) ? "add" : kind === "delete" || (newText === null && oldText !== null) ? "delete" : "edit", old_text: oldText, new_text: newText };
  });
}

// ---- What plugs into the shared ACP flow (lib/codingAcp.ts `deps.hooks`, `deps.choices`) ----

/** The version of the installed adapter program, from its own package file; null when it is not installed. */
export function codexInstalledVersion(root: string = acpRoot()): string | null {
  const file = join(root, "node_modules", ...ACP_ADAPTERS.codex.pkg.split("/"), "package.json");
  if (!existsSync(file)) return null;
  try { const v = JSON.parse(readFileSync(file, "utf8")).version; return typeof v === "string" ? v : null; } catch { return null; }
}

/** The last limits Codex reported for a person, memory only (the accounts store takes them too once it is wired through `onLimits`). */
const lastLimits = new Map<string, { at: string; limits: CodexLimits; mark?: number }>();
/** Null once the person disconnected or connected another account since the reading. */
export const codexLimitsFor = (personId: string): { at: string; limits: CodexLimits } | null => { const hit = lastLimits.get(personId); return hit && (hit.mark ?? 0) === homeMark(personId) ? { at: hit.at, limits: hit.limits } : null; };
export function __resetCodexForTests(): void { lastLimits.clear(); }
setCodexReading((personId) => codexLimitsFor(personId)?.limits.windows ?? null);

const CHOICE_TAG = "codex_choice:";
export interface CodexChoiceStored { model?: string; effort?: string }
/** The person's model and effort for a session, kept as a `state` line of their own trail (so it survives a restart, like the adapter session id). Read at every turn. */
export function codexChoiceOf(personId: string, sessionId: string): CodexChoiceStored {
  const hit = listCodingEvents(personId, sessionId).filter((e) => e.kind === "state" && typeof (e.detail as any)?.reason === "string" && (e.detail as any).reason.startsWith(CHOICE_TAG)).pop();
  if (!hit) return {};
  try { const v = JSON.parse(String((hit.detail as any).reason).slice(CHOICE_TAG.length)); return { ...(typeof v.model === "string" && v.model ? { model: v.model } : {}), ...(typeof v.effort === "string" && v.effort ? { effort: v.effort } : {}) }; } catch { return {}; }
}
export function setCodexChoice(personId: string, sessionId: string, choice: CodexChoiceStored): void {
  const before = codexChoiceOf(personId, sessionId);
  const next = { ...before, ...choice };
  if (next.model === before.model && next.effort === before.effort) return; // an unchanged choice adds no line to the trail
  // The line repeats the session's own state, so a choice made while a turn runs never shows the session as idle.
  const state = db.select({ state: codingSessions.state }).from(codingSessions).where(eq(codingSessions.id, sessionId)).get()?.state ?? "idle";
  recordCodingEvent({ sessionId, personId, kind: "state", detail: { state, reason: `${CHOICE_TAG}${JSON.stringify({ model: next.model?.slice(0, 100), effort: next.effort?.slice(0, 40) })}` } });
}

export interface CodexHookDeps {
  /** Home's mode of a session (plan, ask, auto_edit, unattended, measure_first). */
  modeOf?(sessionId: string): string;
  /** The installed adapter version; a version other than the pin stops the turn before anything is sent. Absent in tests that start a stand-in. */
  installedVersion?(): string | null;
  /** Where the limits also go (the accounts store's `recordLimits`). */
  onLimits?(personId: string, limits: CodexLimits): void;
  /** True when the adapter is started inside Home's fence (with `CODEX_FENCED_ENV`). */
  fenced?(): boolean;
  /** The person's model and effort for the session; the stored choice when absent. */
  choiceOf?(personId: string, sessionId: string): CodexChoiceStored;
}
const storedMode = (sessionId: string): string => db.select({ mode: codingSessions.mode }).from(codingSessions).where(eq(codingSessions.id, sessionId)).get()?.mode ?? "ask";

/** Codex's part of an ACP turn: its approval preset from Home's mode, and its limits read before and after the turn. */
export function createCodexHooks(deps: CodexHookDeps = {}): AcpWorkerHooks {
  const readLimits = async (client: { request(method: string, params: unknown, timeoutMs?: number): Promise<any> }, personId: string): Promise<CodexLimits | null> => {
    const limits = codexLimitsOf(await client.request("quota/status", {}, 20_000));
    if (limits) { lastLimits.set(personId, { at: new Date().toISOString(), limits, mark: homeMark(personId) }); deps.onLimits?.(personId, limits); }
    return limits;
  };
  return {
    async onSessionReady(client, acpId, ctx) {
      const installed = deps.installedVersion?.();
      if (installed !== undefined && installed !== ACP_ADAPTERS.codex.version) throw new CodingTurnError("outside_version");
      let limits: CodexLimits | null = null;
      try { limits = await readLimits(client, ctx.personId); }
      catch (error) {
        // Measured on the real adapter: with no login `quota/status` answers -32000; with no network it answers -32603 at once, while a prompt would hang for minutes. Any other failure is left to the prompt.
        if (error instanceof AcpError && error.code === -32000) throw new CodingTurnError("outside_login");
        if (error instanceof AcpError && error.code === -32603) throw new CodingTurnError("outside_network");
      }
      if (limits?.exhausted) throw new CodingTurnError("outside_quota");
      const want = codexModeFor((deps.modeOf ?? storedMode)(ctx.sessionId), deps.fenced?.() ?? false);
      // Home's mode decides Codex's approval preset on every turn; without this Codex keeps the computer's own default, which may ask for nothing.
      await client.request("session/set_config_option", { sessionId: acpId, configId: CODEX_CONFIG.mode, value: want.mode }, 20_000);
      try { await client.request("session/set_config_option", { sessionId: acpId, configId: CODEX_CONFIG.plan, value: want.plan ? "plan" : "default" }, 20_000); } catch { /* an adapter without the plan option keeps its default */ }
      // Codex's model is one of its config options (it has no `session/set_model`), so the shared flow cannot send it. The effort goes again after the model:
      // a model change resets the effort to that model's default. A value the adapter refuses keeps Codex's own.
      const choice = (deps.choiceOf ?? codexChoiceOf)(ctx.personId, ctx.sessionId);
      if (choice.model) {
        try {
          await client.request("session/set_config_option", { sessionId: acpId, configId: CODEX_CONFIG.model, value: choice.model }, 20_000);
          if (choice.effort) await client.request("session/set_config_option", { sessionId: acpId, configId: CODEX_CONFIG.effort, value: choice.effort }, 20_000);
        } catch { /* the turn runs on Codex's own model */ }
      }
    },
    async afterPrompt(client, _response, ctx) {
      try {
        const limits = await readLimits(client, ctx.personId);
        if (limits?.windows.length) ctx.host.stream?.({ kind: "usage", detail: { input_tokens: 0, output_tokens: 0, limits: limits.windows.map((w) => ({ window: w.window, used_percent: w.used_percent, ...(w.resets_at ? { resets_at: w.resets_at } : {}) })) } });
      } catch { /* the meter keeps its last reading */ }
    },
  };
}

/** What the person reads when the session's context is nearly full; null below 90 percent. */
export function codexContextLine(meter: { used: number; size: number } | null): string | null {
  if (!meter || !(meter.size > 0) || meter.used / meter.size < 0.9) return null;
  return "This session's context is almost full. Codex shortens its older history on its own to keep going. If answers start losing track, start a new session and paste what matters.";
}

/** What the worker picker shows for Codex: the adapter's own models and effort levels and the current limits. Starting the adapter and opening a session sends no prompt and uses no quota. */
export interface CodexOffer { options: CodexOptions; limits: CodexLimits | null; state: "ready" | "not_signed_in" | "offline" | "not_installed" | "wrong_version" | "not_responding"; line: string | null }
const OFFER_LINES = {
  not_signed_in: "Codex is not signed in on this home's computer. Sign in to Codex there (Settings, Account, Agent accounts shows how), then try again.",
  offline: "Home could not reach Codex's online service. Check the internet connection, then try again.",
  not_installed: CODING_COMPONENT_MISSING_LINE,
  not_responding: "Codex did not answer in time. Try again in a moment. If it keeps happening, ask an admin to check the setup in Settings, Account, Agent accounts.",
  wrong_version: "The installed Codex program does not match what Home expects. Ask an admin to update the coding component with the Stack, then try again.",
} as const;
const NO_OPTIONS: CodexOptions = { models: [], efforts: [], modes: [], speeds: [], current: { model: null, effort: null, mode: null, speed: null } };
/** Which login a remembered offer belongs to: the creation time of the person's config home. Disconnect removes that folder and a new connect makes a new one,
 *  so nothing remembered for one account is shown after the person connects another. Home reads the folder's date only, never what Codex keeps in it. */
const homeMark = (personId: string): number => { try { return statSync(personHomeFor(personId, "codex")).birthtimeMs; } catch { return 0; } };
const offers = new Map<string, { at: number; mark: number; offer: CodexOffer }>();
const reading = new Map<string, Promise<CodexOffer>>();
const OFFER_TTL_MS = 10 * 60_000;
/** A failed read is remembered this long, so a person who keeps asking does not start an adapter each time. */
const OFFER_FAIL_TTL_MS = 30_000;
export function __resetCodexOffersForTests(): void { offers.clear(); reading.clear(); }
export interface CodexOfferInput { launch?: () => AcpLaunch; cwd: string; env?: NodeJS.ProcessEnv; installedVersion?: () => string | null; fresh?: boolean }
/** One read at a time per person: a second ask while the adapter is starting waits for the same answer. `fresh` (Retry) skips a remembered answer, never a read in flight. */
export function readCodexOffer(personId: string, input: CodexOfferInput): Promise<CodexOffer> {
  const mark = homeMark(personId);
  const cached = offers.get(personId);
  if (cached && cached.mark === mark) {
    const age = Date.now() - cached.at;
    if (!input.fresh && age < (cached.offer.state === "ready" ? OFFER_TTL_MS : OFFER_FAIL_TTL_MS)) return Promise.resolve(cached.offer);
  }
  const running = reading.get(personId);
  if (running) return running;
  const read = readOffer(personId, input).then((offer) => { offers.set(personId, { at: Date.now(), mark, offer }); return offer; }).finally(() => reading.delete(personId));
  reading.set(personId, read);
  return read;
}
async function readOffer(personId: string, input: CodexOfferInput): Promise<CodexOffer> {
  const fail = (state: Exclude<CodexOffer["state"], "ready">): CodexOffer => ({ options: NO_OPTIONS, limits: null, state, line: OFFER_LINES[state] });
  if (!input.launch) {
    const installed = (input.installedVersion ?? codexInstalledVersion)();
    if (installed === null || !acpInstalled("codex")) return fail("not_installed");
    if (installed !== ACP_ADAPTERS.codex.version) return fail("wrong_version");
    if (hubFenceLine()) return fail("not_installed"); // the real adapter never starts outside the fence
  }
  const fenced = !input.launch ? hubFenceOrNull()?.wrap(acpLaunchFor("codex"), { worker: "codex", personId, cwd: input.cwd }) ?? null : null;
  const client = new AcpClient(fenced?.launch ?? (input.launch ?? (() => acpLaunchFor("codex")))(), { cwd: input.cwd, env: adapterEnv(input.env ?? process.env, personAgentEnv(personId)) });
  try {
    await client.initialize();
    let limits: CodexLimits | null = null;
    try { limits = codexLimitsOf(await client.request("quota/status", {}, 20_000)); }
    catch (error) { if (error instanceof AcpError && error.code === -32000) return fail("not_signed_in"); if (error instanceof AcpError && error.code === -32603) return fail("offline"); }
    const made = await client.request("session/new", { cwd: input.cwd, mcpServers: [] }, 60_000);
    if (limits) lastLimits.set(personId, { at: new Date().toISOString(), limits, mark: homeMark(personId) });
    return { options: codexOptionsOf(made), limits, state: "ready", line: null };
  } catch (error) {
    if (error instanceof AcpError && error.code === -32000) return fail("not_signed_in");
    console.warn(`[coding] codex lists could not be read: ${String((error as Error)?.message ?? error).slice(0, 300)}`);
    // A program that is not there fails to start; anything else (a slow answer, a dropped line) is not a reason to reinstall.
    return fail(/could not start|ENOENT|no such file/i.test(String((error as Error)?.message ?? error)) ? "not_installed" : "not_responding");
  } finally { await client.close(); fenced?.dispose(); }
}

// ---- One Codex account per person ----
// Measured on the real adapter: Codex keeps its login, history and sessions only in its config home (`CODEX_HOME`); with an empty one it answers
// "Authentication required" even when the computer's own user is signed in (no keychain, no home folder fallback). So each person gets their own.

/** The person's own Codex config home under the hub's data folder, readable by the hub's user only (lib/codingPersonHome.ts owns the layout). Home never reads what Codex keeps in it. */
export const codexHomeFor = (personId: string): string => personHomeFor(personId, "codex");
/** The environment one person's Codex adapter runs with: their own config home, and nothing of the hub's or the computer user's own Codex or provider settings. */
export const codexEnvFor = (personId: string, source: NodeJS.ProcessEnv = process.env): Record<string, string> => adapterEnv(source, personAgentEnv(personId));
/** Disconnect: removes this person's Codex home and nothing else, and forgets what Home remembered about their limits and offer. */
export function removeCodexHome(personId: string): boolean {
  const had = disconnectPersonLogin(personId, "codex");
  lastLimits.delete(personId); offers.delete(personId);
  return had;
}
