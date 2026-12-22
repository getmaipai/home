// The engine warm-up prompt (FAST-01): the system prefix and tools block the
// one turn path sends first, so the primed cache is the one a real turn
// reuses. Replaces the retired turn engine's own prefix and tool set
// (THIN-7D, rule 12).
import { toolDefinitionsFor, type ToolSpec } from "@/lib/llm";
import { getActiveChatEngineIdentity } from "@/lib/stackEngine";
import type { WarmupPrompt } from "@/lib/llmSupervisor";
import { buildStablePrefix } from "@/lib/turnShared";
import { DEFAULT_PERSONA } from "@/lib/persona";
import { db } from "@/db";
import type { PersonRow } from "@/types";
import { people } from "@/db/schema";
import { and, eq, isNull } from "drizzle-orm";
import { NO_RECORD_BUDGET, resolveTurnBudgetBase, stableToolOrder, withTurnToolGates } from "@/lib/turnMachine/budget";
import { budgetWithTurnToolGates } from "@/lib/turnMachine/toolGates";
import { toolSpecFor } from "@/lib/turnMachine/nodes/model";
import { approvedConnectorTools } from "@/lib/mcp/registry";

export async function turnWarmupPrompt(surfaceClass: "written" | "spoken" = "written"): Promise<WarmupPrompt> {
  const { system, specs } = await warmupParts(surfaceClass);
  return { system, tools: toolDefinitionsFor(specs, getActiveChatEngineIdentity()?.model ?? undefined) };
}

/** The same prompt as ToolSpec objects, for the request the prefix prewarm sends (lib/prefixPrewarm.ts). */
export async function turnWarmupRequest(surfaceClass: "written" | "spoken", forActor?: PersonRow): Promise<{ system: string; tools: ToolSpec[] }> {
  const { system, specs } = await warmupParts(surfaceClass, forActor);
  return { system, tools: specs };
}

async function warmupParts(surfaceClass: "written" | "spoken", forActor?: PersonRow): Promise<{ system: string; specs: ToolSpec[] }> {
  const system = buildStablePrefix(DEFAULT_PERSONA, surfaceClass);
  let budget = NO_RECORD_BUDGET;
  const primaryAdult = forActor ?? db.select().from(people).where(and(eq(people.role, "owner"), isNull(people.deletedAt))).get();
  try {
    const baseBudget = resolveTurnBudgetBase(undefined, "adult");
    // WRITTEN-WARM-02: a person's chat opening warms the tools block that person's turns really send. The boot warm used the owner and the gates
    // as they read 20 s after start, which gave 11 tools; a real adult turn offers 16 once the picture, video and music engines read ready, so the
    // engine's cached prompt matched only the first 900 tokens and every first message re-read the rest (measured 2026-12-08: cache 896 of 8,268).
    budget = primaryAdult
      ? (await budgetWithTurnToolGates({
        budget: baseBudget,
        actor: primaryAdult,
        band: "adult",
        surface: "chat",
        surfaceClass,
        spoken: surfaceClass === "spoken",
        temporary: false,
        bare: false,
        ephemeral: false,
        text: "hi",
        musicEditAvailable: () => false,
      })).budget
      : withTurnToolGates(baseBudget, false);
  } catch {
    // A warm-up gate failure must never block startup or offer a conditional tool.
    try {
      budget = withTurnToolGates(resolveTurnBudgetBase(undefined, "adult"), false);
    } catch {
      budget = NO_RECORD_BUDGET;
    }
  }
  const tools = stableToolOrder(budget.tools_offered).map((id) => toolSpecFor(id)).filter((t): t is ToolSpec => t !== null);
  tools.push(...(await approvedConnectorTools(Boolean(primaryAdult))).specs);
  return { system, specs: tools };
}
