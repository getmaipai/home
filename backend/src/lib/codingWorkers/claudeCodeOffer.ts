// What the worker picker shows for Claude Code before a session exists: the models and effort levels the person's own `claude` offers, read from the
// pinned adapter's `session/new` answer (never a list kept in Home, so a new model shows up without a Home change). Starting the adapter and opening
// a session sends no prompt and uses none of the person's plan. The program runs in the asking person's own config home and inside the hub's fence,
// the same as a turn. Home reads the lists only: nothing of the person's sign-in is read, kept or returned.
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { ACP_ADAPTERS, CODING_COMPONENT_MISSING_LINE, acpInstalled, acpLaunchFor, acpRoot, adapterEnv } from "@/lib/codingAcp";
import { AcpClient, AcpError, type AcpLaunch } from "@/lib/codingAcpClient";
import { hubFenceLine, hubFenceOrNull } from "@/lib/codingFence";
import { personAgentEnv, personHomeFor } from "@/lib/codingPersonHome";
import { CLAUDE_OPTION } from "@/lib/codingWorkers/claudeCode";

export interface ClaudeOfferChoice { id: string; name: string; description?: string }
export interface ClaudeOffer {
  state: "ready" | "not_signed_in" | "not_installed" | "wrong_version" | "not_responding";
  /** What went wrong and what to do when the state is not ready. */
  line: string | null;
  models: ClaudeOfferChoice[]; efforts: ClaudeOfferChoice[]; current: { model: string | null; effort: string | null };
}
const LINES = {
  not_signed_in: "Claude Code is not connected for you yet. Connect your own account in Settings, Account, Connected accounts, then try again.",
  not_installed: CODING_COMPONENT_MISSING_LINE,
  wrong_version: "The installed Claude Code program does not match what Home expects. Ask an admin to update the coding component with the Stack, then try again.",
  not_responding: "Claude Code did not answer in time. Try again in a moment. If it keeps happening, ask an admin to check the setup in Settings, Account, Connected accounts.",
} as const;

type RawOption = { id?: unknown; currentValue?: unknown; options?: { value?: unknown; name?: unknown; description?: unknown }[] };
const optionOf = (configOptions: unknown, id: string): RawOption | null => (Array.isArray(configOptions) ? (configOptions as RawOption[]).find((o) => o?.id === id) ?? null : null);
const choicesOf = (option: RawOption | null): ClaudeOfferChoice[] => (Array.isArray(option?.options) ? option!.options! : [])
  .map((v) => ({ id: String(v?.value ?? "").slice(0, 200), name: String(v?.name ?? v?.value ?? "").slice(0, 200), ...(typeof v?.description === "string" && v.description ? { description: v.description.slice(0, 300) } : {}) }))
  .filter((v) => v.id);
const currentOf = (option: RawOption | null): string | null => (typeof option?.currentValue === "string" ? option.currentValue : null);
/** The lists in a `session/new` answer of the adapter. Model and effort are both config options; the effort list is the one for the selected model. */
export function claudeOfferOf(answer: unknown): Pick<ClaudeOffer, "models" | "efforts" | "current"> {
  const options = (answer as { configOptions?: unknown } | null)?.configOptions;
  const model = optionOf(options, CLAUDE_OPTION.model); const effort = optionOf(options, CLAUDE_OPTION.effort);
  return { models: choicesOf(model), efforts: choicesOf(effort), current: { model: currentOf(model), effort: currentOf(effort) } };
}

/** The version of the installed adapter program, from its own package file; null when it is not installed. */
export function claudeInstalledVersion(root: string = acpRoot()): string | null {
  const file = join(root, "node_modules", ...ACP_ADAPTERS["claude-code"].pkg.split("/"), "package.json");
  if (!existsSync(file)) return null;
  try { const v = JSON.parse(readFileSync(file, "utf8")).version; return typeof v === "string" ? v : null; } catch { return null; }
}

/** Which sign-in a remembered offer belongs to: the creation time of the person's config home. Disconnect removes that folder, so nothing remembered
 *  for one account is shown after the person connects another. Home reads the folder's date only, never what the program keeps in it. */
const homeMark = (personId: string): number => { try { return statSync(personHomeFor(personId, "claude-code")).birthtimeMs; } catch { return 0; } };
const offers = new Map<string, { at: number; mark: number; offer: ClaudeOffer }>();
const reading = new Map<string, Promise<ClaudeOffer>>();
const OFFER_TTL_MS = 10 * 60_000;
/** A failed read is remembered this long, so a person who keeps asking does not start a program each time. */
const OFFER_FAIL_TTL_MS = 30_000;
export function __resetClaudeOffersForTests(): void { offers.clear(); reading.clear(); }
export interface ClaudeOfferInput { launch?: () => AcpLaunch; cwd: string; env?: NodeJS.ProcessEnv; installedVersion?: () => string | null; fresh?: boolean; /** How long the program may take to answer. */ timeoutMs?: number }

/** One read at a time per person: a second ask while the program is starting waits for the same answer. `fresh` skips a remembered good answer, never a read in flight or a failure just seen. */
export function readClaudeOffer(personId: string, input: ClaudeOfferInput): Promise<ClaudeOffer> {
  const mark = homeMark(personId);
  const cached = offers.get(personId);
  if (cached && cached.mark === mark) {
    const age = Date.now() - cached.at;
    if (cached.offer.state === "ready" ? !input.fresh && age < OFFER_TTL_MS : age < OFFER_FAIL_TTL_MS) return Promise.resolve(cached.offer);
  }
  const running = reading.get(personId);
  if (running) return running;
  const read = readOffer(personId, input).then((offer) => { offers.set(personId, { at: Date.now(), mark: homeMark(personId), offer }); return offer; }).finally(() => reading.delete(personId));
  reading.set(personId, read);
  return read;
}

async function readOffer(personId: string, input: ClaudeOfferInput): Promise<ClaudeOffer> {
  const fail = (state: Exclude<ClaudeOffer["state"], "ready">): ClaudeOffer => ({ state, line: LINES[state], models: [], efforts: [], current: { model: null, effort: null } });
  if (!input.launch) {
    const installed = (input.installedVersion ?? claudeInstalledVersion)();
    if (installed === null || !acpInstalled("claude-code")) return fail("not_installed");
    if (installed !== ACP_ADAPTERS["claude-code"].version) return fail("wrong_version");
    if (hubFenceLine()) return fail("not_installed"); // the real program never starts outside the fence
  }
  const fenced = !input.launch ? hubFenceOrNull()?.wrap(acpLaunchFor("claude-code"), { worker: "claude-code", personId, cwd: input.cwd }) ?? null : null;
  const client = new AcpClient(fenced?.launch ?? (input.launch ?? (() => acpLaunchFor("claude-code")))(), { cwd: input.cwd, env: adapterEnv(input.env ?? process.env, personAgentEnv(personId)) });
  const limit = input.timeoutMs ?? 45_000; let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("no answer in time")), limit); });
  try {
    const made = await Promise.race([(async () => { await client.initialize(); return client.request("session/new", { cwd: input.cwd, mcpServers: [] }, limit); })(), late]);
    return { state: "ready", line: null, ...claudeOfferOf(made) };
  } catch (error) {
    if (error instanceof AcpError && error.code === -32000) return fail("not_signed_in");
    // A program that is not there fails to start; anything else (a slow answer, a dropped line) is not a reason to reinstall.
    return fail(/could not start|ENOENT|no such file/i.test(String((error as Error)?.message ?? error)) ? "not_installed" : "not_responding");
  } finally { clearTimeout(timer); await client.close().catch(() => {}); fenced?.dispose(); }
}
