// HOME-03: a free-form task step that acts on the house. Only a live grant (TASK-05, kind house_scene) lets it run unattended; with no grant
// the step ends "needs you" and nothing is sent. The house tool itself still refuses locks, doors, alarms and cameras without a card, and
// the step counts as done only when the device state reads back as intended (lib/house/readBack.ts), one retry after 5 s.
import { HouseActionSchema, NOT_ON_ITS_OWN_LINE, ADULT_ONLY_LINE } from "@/lib/errands/houseAction";
import { audienceBand } from "@/lib/audience";
import { claimGrant } from "@/lib/taskGrants";
import { claimErrandGrant } from "@/lib/errandGrants";
import { HOUSE_TOOL_ID, defaultLoadRegistry, runHouseTool, type HouseToolDeps } from "@/lib/house/tool";
import type { PersonRow } from "@/types";

export { HouseActionSchema, NOT_ON_ITS_OWN_LINE, ADULT_ONLY_LINE };
export type HouseStepRead = "verified" | "skipped" | "mismatch" | "unreachable" | "needs_you";
export type HouseStepResult = { done: boolean; line: string; read_back: HouseStepRead };
export type HouseStepDeps = { house?: HouseToolDeps; sleep?: (ms: number) => Promise<void> };

export const NEXT_STEP_LINE = "I could not confirm it, so this step is not done. Check the device, then ask me in Chat to try again.";
export const NEEDS_CARD_LINE = "I need your okay to do that, so I left it. Ask me in Chat and I will confirm it with you.";

export async function runHouseStep({ person, taskId, args, deps = {} }: { person: PersonRow; taskId: string; args: Record<string, unknown>; deps?: HouseStepDeps }): Promise<HouseStepResult> {
  const needsYou = (line: string): HouseStepResult => ({ done: false, line, read_back: "needs_you" });
  const band = audienceBand(person);
  if (band !== "adult") return needsYou(ADULT_ONLY_LINE);
  // A typed action from a plan step: only a scene has a grant and a read-back today; the others stay with the person.
  let device = "";
  if (typeof args.kind === "string") {
    const typed = HouseActionSchema.safeParse(args);
    if (!typed.success) return needsYou(NOT_ON_ITS_OWN_LINE);
    if (typed.data.kind === "device") {
      // Only a light or a switch ever acts. The kind is whatever the integration reports (a plug the adult named in the grant is trusted),
      // and every match must qualify, so a name shared with a lock, fan, climate or media device is left for the person. Checked before
      // the grant is claimed, so a refusal costs no use.
      const registry = await (deps.house?.loadRegistry ?? defaultLoadRegistry)().catch(() => null);
      const wanted = typed.data.name.trim().toLocaleLowerCase();
      const found = registry && registry.ok ? registry.entities.filter((item) => item.name.trim().toLocaleLowerCase() === wanted) : [];
      if (found.length === 0 || !found.every((item) => (item.kind === "light" || item.kind === "switch") && !item.sensitive)) return needsYou(NEEDS_CARD_LINE);
      device = typed.data.name; args = { action: typed.data.action, targets: [{ name: typed.data.name }] }; }
    else if (typed.data.kind !== "scene") return needsYou(NOT_ON_ITS_OWN_LINE);
    else args = { action: "activate", targets: [{ name: typed.data.name, kind: "scene" }] };
  }
  // The use is counted here, once, before the first try; the retry inside the house tool never claims again.
  // A free-form errand holds its own grant naming the scenes it may run; a scheduled task holds a TASK-05 grant.
  let useKey: string;
  if (taskId.startsWith("errand-")) {
    const targets = Array.isArray(args.targets) ? (args.targets as { name?: unknown; kind?: unknown }[]) : [];
    const scene = targets.length === 1 && targets[0]!.kind === "scene" && (args.action === "activate" || args.action === "turn_on") && typeof targets[0]!.name === "string" ? targets[0]!.name : "";
    const allowed = device ? claimErrandGrant({ personId: person.id, errandId: taskId, band, device }) : scene !== "" && claimErrandGrant({ personId: person.id, errandId: taskId, band, scene });
    if (!allowed) return needsYou(NEEDS_CARD_LINE);
    useKey = `${taskId}:${Date.now()}`;
  } else {
    const claim = await claimGrant({ personId: person.id, taskId, tool: HOUSE_TOOL_ID, args, band, tainted: false });
    if (!claim.ok) return needsYou(NEEDS_CARD_LINE);
    useKey = claim.useId;
  }
  const outcome = await runHouseTool({ actor: person, band, args, callId: `step:${useKey}`, approved: true, unattended: { ...(deps.sleep ? { sleep: deps.sleep } : {}) }, ...(deps.house ? { deps: deps.house } : {}) });
  // A failed read-back or an unreachable device never reads as success: say what was found, then what to do next.
  if (outcome.status !== "succeeded") return needsYou(outcome.userMessage ? (outcome.userMessage === NEEDS_CARD_LINE ? NEEDS_CARD_LINE : `${outcome.userMessage} ${NEXT_STEP_LINE}`) : NEEDS_CARD_LINE);
  const data = outcome.result?.data as { read_back?: { status: HouseStepRead; line?: string }[] } | undefined;
  const checks = data?.read_back ?? [];
  const read_back: HouseStepRead = checks.length > 0 && checks.every((entry) => entry.status === "verified") ? "verified" : "skipped";
  // The line is what the device read back as, in the read-back's own words, not the tool's generic "Turned on 1 light".
  const found = checks.map((entry) => entry.line ?? "").filter(Boolean).join(" ");
  return { done: true, line: found || (outcome.result?.reply?.text ?? "Done."), read_back };
}
