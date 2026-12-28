// Shared setup for the Code session tests: people, the fake agent and sandbox, and the queue provider.
import { db } from "@/db";
import { people } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { newPersonId } from "@/lib/id";
import { setHouseholdSettingValue } from "@/lib/settings";
import { __setMissingCodingPieceForTests } from "@/lib/stackCodingPieces";
import { isolateQueueProvidersForTests, registerQueueProvider } from "@/lib/jobs/householdQueue";
import { __resetCodingTurnsForTests, codingQueueProvider, setCodingRuntime } from "@/lib/codingTurns";
import { __resetBridgeForTests } from "@/lib/codingBridge";
import { fakeAgent, fakeSandbox } from "./codingFakes";
import { resetDb } from "./reset-db";
import type { PersonRow } from "@/types";
import { CODE_AGENT_MANIFEST } from "@/lib/codingPi";
import type { ExecChunk } from "@/lib/codingSandbox";

/** The once-per-run `pi --version` check: a fake must name the Pi this Home ships, or the run stops as agent_unverified. */
export const isVersionCheck = (i: { argv: readonly string[] }) => i.argv.join(" ") === "pi --version";
export const versionReply = async function* (): AsyncIterable<ExecChunk> { yield { stream: "stdout", text: `${CODE_AGENT_MANIFEST.pi}\n` }; yield { exit: 0 }; };
/** The same answer as the Stack's exec endpoint sends it. */
export const versionResponse = () => new Response(`${JSON.stringify({ stream: "stdout", text: `${CODE_AGENT_MANIFEST.pi}\n` })}\n${JSON.stringify({ exit: 0 })}\n`, { status: 200, headers: { "content-type": "application/x-ndjson" } });

export const ENV = "cenv-abcdef12";
export const input = (over: object = {}) => ({ title: "Fix the thermostat bug", repo: { kind: "none" as const, base_branch: "main", work_branch: "code/fix" }, environment_id: ENV, ...over });
export function person(role: "owner" | "admin" | "adult" | "teen" | "child" | "guest" = "adult"): PersonRow {
  const id = newPersonId(); const at = new Date().toISOString();
  return db.insert(people).values({ id, displayName: "Willow", role, avatarSeed: id, source: "hub", createdAt: at, updatedAt: at, hlc: nextHlc() }).returning().get() as PersonRow;
}
export const owner = () => person("owner");
export const settled = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 5)); };

export function startRig(agentOver: Parameters<typeof fakeAgent>[0] = {}) {
  resetDb(); const restore = isolateQueueProvidersForTests(); __resetCodingTurnsForTests(); __resetBridgeForTests();
  setHouseholdSettingValue("coding.enabled", true); setHouseholdSettingValue("coding.adults_by_default", true); __setMissingCodingPieceForTests(null);
  for (const tier of ["boost", "max"]) setHouseholdSettingValue(`engines.coding.tier.${tier}`, { model: "recommended", options: {} });
  registerQueueProvider(codingQueueProvider);
  const agent = fakeAgent(agentOver); const sandbox = fakeSandbox();
  setCodingRuntime({ agent: agent.agent, sandbox: sandbox.sandbox });
  return { restore: () => { restore(); __resetCodingTurnsForTests(); __resetBridgeForTests(); }, agent, sandbox };
}
