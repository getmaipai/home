// The Code ready check (2026-11-21): one answer to "can this home run a Code session and an outside coding tool right now", in plain words. It names the first thing
// that is missing, who fixes it, and what to do. Every fact comes from a place that already owns it: the household settings, the Stack's coding role and sandbox
// runtime, the tier slots and the folder the Stack mounts. Read-only: it starts and changes nothing. Counts and states only; no path of a person's work.
import { accessSync, constants, existsSync } from "node:fs";
import path from "node:path";
import { codingPausedByAdmin } from "@/lib/codingPause";
import { ACP_WORKERS, CODING_COMPONENT_MISSING_LINE, acpInstalled } from "@/lib/codingAcp";
import { GITLEAKS_MISSING_LINE, secretScannerPath } from "@/lib/codingGitleaks";
import { codingWorkspaceRoot } from "@/lib/codingShare";
import { sandboxGatewayUrl } from "@/lib/codingGatewayAddress";
import { sandboxBridgeAddress, sandboxBridgePort, sandboxListenerFailure } from "@/lib/codingSandboxListener";
import { getHouseholdSettingValue } from "@/lib/settings";
import { listCodingPieces } from "@/lib/stackCodingPieces";
import { getStackClient, isStackConfigured } from "@/lib/stackEngine";
import { stackDataDir } from "@/lib/localStackService";
import { homePort } from "@/lib/ports";
import { readSlot, type TierCategory } from "@/lib/tiers";
import { replayAgentServing } from "@/lib/codingReplay";
import { networkAllowlistReading, parseNetworkAllowlist, NETWORK_ALLOWLIST_KEY, type NetworkAllowlistReading } from "@/lib/codingNetworkAllowlist";

export type CodeReadyId = "coding_on" | "not_paused" | "engine" | "model" | "folder" | "sandbox" | "exec" | "gateway" | "agents";
export interface CodeReadyItem { id: CodeReadyId; ok: boolean; say: string; who: "an admin" | "the computer's owner" | "nobody"; /** True for an item that is advisory: red here never keeps Code from being ready. */ optional?: true }
export interface CodeReady {
  ready: boolean;
  /** The first thing missing, as one sentence and who does it; null when Code can run. */
  first_missing: { id: CodeReadyId; say: string; who: CodeReadyItem["who"] } | null;
  items: CodeReadyItem[];
  /** What each tier does in Code today: Standard is the engine's coding model; Boost and Max are off until an admin sets a slot (CODE-TIER-02). */
  tiers: { standard: "on"; boost: "on" | "off"; max: "on" | "off" };
  /** Where an outside tool connects: the loopback address on this computer, and the port Home answers on for sandboxes. */
  gateway: { loopback_url: string; away_access: boolean; sandbox_url: string };
  /** CODE-03: the sites an admin allowed and what the Stack says about enforcing them; `not_enforced` is never shown as protection. */
  network_allowlist: NetworkAllowlistReading;
}

/** What the Stack says about the sandbox system, or why it could not say. */
export type RuntimeReading =
  | { kind: "ok"; container_system: "running" | "stopped"; image: string; image_built: boolean; network: boolean; detail: string; network_policies?: string[] }
  | { kind: "old_engine" }
  | { kind: "unreachable" };

/** Whether the Stack serves the sandbox exec and snapshot routes a turn needs (they are probed against an id that never exists, so nothing runs and nothing is made). */
export type ExecRoutesReading = "present" | "missing" | "unknown";

export interface CodeReadyDeps {
  setting(key: string): unknown;
  paused(): boolean;
  pieces(): Promise<{ stack: "ok" | "unreachable"; missing: string | null }>;
  cannotFit(): Promise<string | null>;
  runtime(): Promise<RuntimeReading>;
  execRoutes(): Promise<ExecRoutesReading>;
  /** What stops the bridge address from serving sandboxes: another program on its port, or an address that is not a plain IPv4 one. Null when nothing does. */
  gatewayProblem(): "port_in_use" | "no_bridge" | null;
  workspaceRoot(): string;
  /** The folder the local Stack mounts workspaces from, or null when the Stack is on another computer. */
  stackCodingFolder(): string | null;
  folderWritable(folder: string): boolean;
  slotOn(category: TierCategory, tier: "boost" | "max"): boolean;
  sandboxUrl(): string;
  port(): number;
  /** True on the dev workbench, where a replay agent plays the turns: there is no engine, folder or sandbox to check. */
  replayServes?(): boolean;
  /** The coding component the outside agents and the secret check need: the one sentence for what is missing, or null. */
  programsMissing?(): string | null;
}

/** The Stack answers an unknown route with {"error":"Not found"}; a served route answers a sandbox that does not exist with its own sentence (or a 400 for a bad body). */
export async function probeRoute(client: Pick<ReturnType<typeof getStackClient>, "sandboxCall">, path: string, body: unknown): Promise<boolean> {
  const res = await client.sandboxCall!("POST", path, body, { timeoutMs: 5_000 });
  let said = ""; try { said = String((await new Response(res.body).json() as { error?: unknown }).error ?? ""); } catch { /* not JSON: an unknown route */ }
  return !((res.status === 404 || res.status === 405) && (said === "" || said === "Not found"));
}
async function probeExecRoutes(): Promise<ExecRoutesReading> {
  try {
    if (!isStackConfigured()) return "unknown";
    const client = getStackClient();
    if (!client.sandboxCall) return "missing";
    const id = "/stack/v1/sandboxes/readiness-probe";
    const [exec, snap] = await Promise.all([probeRoute(client, `${id}/exec`, { argv: ["true"] }), probeRoute(client, `${id}/snapshots`, { label: "readiness-probe" })]);
    return exec && snap ? "present" : "missing";
  } catch { return "unknown"; }
}

const realDeps: CodeReadyDeps = {
  setting: (key) => getHouseholdSettingValue(key),
  paused: codingPausedByAdmin,
  pieces: async () => { try { const p = await listCodingPieces(); return { stack: p.stack, missing: p.missing }; } catch { return { stack: "unreachable", missing: null }; } },
  cannotFit: async () => { try { return (await getStackClient().roles()).roles.find((role) => role.id === "coding")?.coding?.cannot_fit_reason ?? null; } catch { return null; } },
  runtime: async () => {
    try {
      if (!isStackConfigured()) return { kind: "unreachable" };
      const client = getStackClient();
      if (!client.sandboxCall) return { kind: "old_engine" };
      const res = await client.sandboxCall("GET", "/stack/v1/sandboxes/runtime");
      if (res.status === 404 || res.status === 405) return { kind: "old_engine" };
      if (res.status !== 200) return { kind: "unreachable" };
      const body = await new Response(res.body).json() as Record<string, unknown>;
      return { kind: "ok", container_system: body.container_system === "running" ? "running" : "stopped", image: String(body.image ?? ""), image_built: body.image_built === true, network: body.network === true, detail: String(body.detail ?? ""), network_policies: Array.isArray(body.network_policies) ? body.network_policies.filter((p): p is string => typeof p === "string") : [] };
    } catch { return { kind: "unreachable" }; }
  },
  execRoutes: probeExecRoutes,
  gatewayProblem: () => (sandboxListenerFailure() === "port_in_use" ? "port_in_use" : sandboxBridgeAddress() === null || sandboxBridgePort() === null ? "no_bridge" : null),
  workspaceRoot: () => codingWorkspaceRoot(),
  stackCodingFolder: () => (getHouseholdSettingValue("engines.stack.where") === "another_computer" ? null : process.env.STACK_CODING_ROOT?.trim() || path.join(stackDataDir(), "coding")),
  folderWritable: (folder) => {
    let probe = folder;
    while (!existsSync(probe) && path.dirname(probe) !== probe) probe = path.dirname(probe);
    try { accessSync(probe, constants.W_OK); return true; } catch { return false; }
  },
  slotOn: (category, tier) => readSlot(category, tier).model !== "off",
  sandboxUrl: () => sandboxGatewayUrl(),
  port: () => homePort(),
  replayServes: replayAgentServing,
  programsMissing: () => (!ACP_WORKERS.every((worker) => acpInstalled(worker)) ? CODING_COMPONENT_MISSING_LINE : secretScannerPath() === null ? GITLEAKS_MISSING_LINE : null),
};

let runtimeCache: { at: number; reading: RuntimeReading } | null = null;
/** The Stack's sandbox runtime report, reused for 30 seconds so a page of Code cards does not ask the engine on every load. */
export async function sandboxRuntimeCached(now = Date.now()): Promise<RuntimeReading> {
  if (runtimeCache && now - runtimeCache.at < 30_000) return runtimeCache.reading;
  const reading = await realDeps.runtime();
  runtimeCache = { at: now, reading };
  return reading;
}
export const __resetSandboxRuntimeCacheForTests = (): void => { runtimeCache = null; };

/** The pieces an outside agent needs. It brings its own model and runs inside the Home fence, so the engine, model, engine sandbox and gateway rows do not stop it. */
const OUTSIDE_NEEDS: ReadonlySet<CodeReadyId> = new Set<CodeReadyId>(["coding_on", "not_paused", "folder", "agents"]);

export async function codeReady(deps: CodeReadyDeps = realDeps, worker = "local"): Promise<CodeReady> {
  const items: CodeReadyItem[] = [];
  const add = (id: CodeReadyId, ok: boolean, say: string, who: CodeReadyItem["who"] = "an admin") => items.push({ id, ok, say, who: ok ? "nobody" : who });

  const on = deps.setting("coding.enabled") === true;
  add("coding_on", on, on ? "Coding is on." : "Coding is off. Turn it on in Settings, AI and media, Coding.");
  const paused = deps.paused();
  add("not_paused", !paused, paused ? "Coding is paused. Press Resume coding in Settings, AI and media, Coding." : "Coding is not paused.");

  const pieces = await deps.pieces();
  if (pieces.stack === "unreachable") {
    add("engine", false, "Home cannot reach the AI engine. Check that the engine is running, then open this page again.", "the computer's owner");
    add("model", false, "The coding model cannot be checked until the engine answers.", "the computer's owner");
  } else {
    add("engine", true, "The AI engine answers.");
    const cannotFit = await deps.cannotFit();
    const ok = pieces.missing === null && cannotFit === null;
    add("model", ok, ok ? "The coding model is installed and fits in memory." : (pieces.missing ?? cannotFit)!);
  }

  const root = deps.workspaceRoot();
  const stackFolder = deps.stackCodingFolder();
  if (stackFolder !== null && path.resolve(root) !== path.resolve(stackFolder)) add("folder", false, "Home and the AI engine keep coding work in two different folders. Set them to the same folder, then restart Home.", "the computer's owner");
  else if (!deps.folderWritable(root)) add("folder", false, "Home cannot write to the Code work folder. Make the folder writable by Home, then try again.", "the computer's owner");
  else add("folder", true, "The Code work folder is where the engine looks, and Home can write to it.");

  const runtime = await deps.runtime();
  if (runtime.kind === "unreachable") add("sandbox", false, "Home could not ask the engine about the sandbox system. Open this page again when the engine answers.", "the computer's owner");
  else if (runtime.kind === "old_engine") add("sandbox", false, "The engine is too old to say whether the sandbox system is ready. Update the engine, then open this page again.", "the computer's owner");
  else if (runtime.container_system !== "running") add("sandbox", false, "The sandbox system (Apple container) is not running. The engine starts it when a session starts; if it still fails, run container system start on this computer.", "the computer's owner");
  else if (!runtime.image_built) add("sandbox", false, `The sandbox image ${runtime.image} is not ready. The engine builds it by itself: wait a few minutes, then open this page again.${runtime.detail ? ` The engine says: ${runtime.detail}` : ""}`, "the computer's owner");
  else if (!runtime.network) add("sandbox", true, "The sandbox system is running and its image is built. Its network is made when the first session starts.");
  else add("sandbox", true, "The sandbox system is running, its image is built and its network exists.");

  const routes = await deps.execRoutes();
  if (routes === "missing") add("exec", false, "The engine cannot run commands or save checkpoints in a sandbox yet, so every Code message would fail. Update the engine, then open this page again.", "the computer's owner");
  else if (routes === "unknown") add("exec", false, "Home could not ask the engine whether it can run commands in a sandbox. Open this page again when the engine answers.", "the computer's owner");
  else add("exec", true, "The engine can run commands and save checkpoints in a sandbox.");

  const url = deps.sandboxUrl();
  const problem = url.length > 0 ? deps.gatewayProblem() : null;
  if (url.length === 0) add("gateway", false, "Code does not know Home's address for sandboxes. Set MAIPAI_SANDBOX_GATEWAY_URL and restart Home.", "the computer's owner");
  else if (problem === "port_in_use") add("gateway", false, "Another program is using the port the coding gateway needs. Close it or change the gateway port, then restart Home.", "the computer's owner");
  else if (problem === "no_bridge") add("gateway", false, "Home's address for sandboxes is not a plain network address, so the coding gateway cannot start. Set MAIPAI_SANDBOX_GATEWAY_URL to one and restart Home.", "the computer's owner");
  else add("gateway", true, "A session's sandbox can reach Home's coding address.");

  // The outside agents and the secret check come with the coding component the Stack installs. They are optional for local Code, so this item says what is missing
  // but never keeps Code from being ready.
  const programs = deps.programsMissing?.() ?? null;
  add("agents", programs === null, programs ?? "The coding component is installed: the outside agents and the secret check are found.");
  items[items.length - 1]!.optional = true;

  const parsedHosts = parseNetworkAllowlist(deps.setting(NETWORK_ALLOWLIST_KEY) ?? "");
  const listedHosts = parsedHosts.ok ? parsedHosts.hosts : [];

  // The workbench's replay agent serves every turn itself: the pieces a real engine needs are not missing, they are not used.
  if (deps.replayServes?.() === true) for (const item of items) if (!item.ok) { item.ok = true; item.say = "The demo agent plays this turn, so nothing here is needed."; item.who = "nobody"; }

  const firstBad = items.find((item) => !item.ok && item.optional !== true && (worker === "local" || OUTSIDE_NEEDS.has(item.id)));
  return {
    ready: !firstBad,
    first_missing: firstBad ? { id: firstBad.id, say: firstBad.say, who: firstBad.who } : null,
    items,
    tiers: { standard: "on", boost: deps.slotOn("coding", "boost") ? "on" : "off", max: deps.slotOn("coding", "max") ? "on" : "off" },
    gateway: { loopback_url: `http://127.0.0.1:${deps.port()}/code/v1`, away_access: deps.setting("coding.api.away") === true, sandbox_url: url },
    network_allowlist: networkAllowlistReading(listedHosts, runtime),
  };
}
