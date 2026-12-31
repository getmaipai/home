// PREP-52: the level a chat turn runs at. Boost and Max are thinking levels, so they exist only where thinking does (`decideReasoning`) and only for a
// person who may use them (`authorizeTier`, which also lowers a minor, a guest, a switched-off slot and a level the Stack does not list).
import type { AgeBand } from "@/lib/ageBand";
import { effortLevel, ensureEffortLevels, type EffortLevel } from "@/lib/effortLevels";
import { authorizeTier } from "@/lib/tiers";
import { decideReasoning } from "@/lib/turnMachine/nodes/context";

export async function turnLevelFor(input: Parameters<typeof decideReasoning>[0] & { band: AgeBand; requested: "boost" | "max" }): Promise<EffortLevel | undefined> {
  if (!decideReasoning(input).emit) return undefined;
  await ensureEffortLevels();
  const { tier } = authorizeTier({ person: input.actor, category: "chat", requested: input.requested, band: input.band });
  return tier === "standard" ? undefined : effortLevel("chat", tier);
}
