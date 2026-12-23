// HOME-03: a free-form task step that acts on the house. Only a live grant (TASK-05, kind house_scene) lets it run unattended; with no grant
// the step ends "needs you" and nothing is sent. The house tool itself still refuses locks, doors, alarms and cameras without a card, and
// the step counts as done only when the device state reads back as intended (lib/house/readBack.ts), one retry after 5 s.
import { audienceBand } from "@/lib/audience";
import { claimGrant } from "@/lib/taskGrants";
import { HOUSE_TOOL_ID, runHouseTool, type HouseToolDeps } from "@/lib/house/tool";
import type { PersonRow } from "@/types";

export type HouseStepRead = "verified" | "skipped" | "mismatch" | "unreachable" | "needs_you";
export type HouseStepResult = { done: boolean; line: string; read_back: HouseStepRead };
export type HouseStepDeps = { house?: HouseToolDeps; sleep?: (ms: number) => Promise<void> };

export const NEEDS_CARD_LINE = "I need your okay to do that, so I left it. Ask me in Chat and I will confirm it with you.";

export async function runHouseStep({ person, taskId, args, deps = {} }: { person: PersonRow; taskId: string; args: Record<string, unknown>; deps?: HouseStepDeps }): Promise<HouseStepResult> {
  const needsYou = (line: string): HouseStepResult => ({ done: false, line, read_back: "needs_you" });
  const band = audienceBand(person);
  if (band !== "adult") return needsYou("Only an adult can have a task act on the house.");
  // The use is counted here, once, before the first try; the retry inside the house tool never claims again.
  const claim = await claimGrant({ personId: person.id, taskId, tool: HOUSE_TOOL_ID, args, band, tainted: false });
  if (!claim.ok) return needsYou(NEEDS_CARD_LINE);
  const outcome = await runHouseTool({ actor: person, band, args, callId: `step:${claim.useId}`, approved: true, unattended: { ...(deps.sleep ? { sleep: deps.sleep } : {}) }, ...(deps.house ? { deps: deps.house } : {}) });
  if (outcome.status !== "succeeded") return needsYou(outcome.userMessage ?? NEEDS_CARD_LINE);
  const data = outcome.result?.data as { read_back?: { status: HouseStepRead }[] } | undefined;
  const checks = data?.read_back ?? [];
  const read_back: HouseStepRead = checks.length > 0 && checks.every((entry) => entry.status === "verified") ? "verified" : "skipped";
  return { done: true, line: outcome.result?.reply?.text ?? "Done.", read_back };
}
