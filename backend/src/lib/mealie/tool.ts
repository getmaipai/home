import { z } from "zod";
import type { ToolSpec } from "@/lib/llm";
import { outcomeOf, type ToolExecutionOutcome } from "@/lib/turnContext";
import { isAdultBand } from "@/lib/audience";
import { listInstances, type ConnectorInstance } from "@/lib/connectors/instances";
import type { PersonRow } from "@/types";
import { fetchMealie, type MealieResult } from "./mealie";
import { MEALIE_TOOL_ID } from "./ids";
export { MEALIE_TOOL_ID } from "./ids";
export const MEALIE_ACTIONS = ["plan", "recipes"] as const;
const Args = z.object({ action: z.enum(MEALIE_ACTIONS), query: z.string().trim().min(1).max(200).optional() }).strict();
export type MealieDeps = { instances?: () => ConnectorInstance[]; fetch?: (instance: ConnectorInstance, action: "plan" | "recipes", value?: string) => Promise<MealieResult> };
export function visibleMealieInstances(): ConnectorInstance[] { return listInstances("mealie"); }
export function mealieAllowed(input: { actor: Pick<PersonRow,"role">; band: string; surface?: string; surfaceClass: string; spoken: boolean; bare: boolean }): boolean { return isAdultBand(input.band) && ["owner","admin","adult"].includes(input.actor.role) && !input.bare && !input.spoken && input.surfaceClass === "written" && input.surface !== "robot" && visibleMealieInstances().length > 0; }
export function mealieToolSpec(): ToolSpec { return { id: MEALIE_TOOL_ID, description: "Read this week's meal plan or search household recipes. Use plan for the schedule, or recipes with a search query.", args: { type: "object", required: ["action"], properties: { action: { type: "string", enum: [...MEALIE_ACTIONS] }, query: { type: "string", maxLength: 200 } }, additionalProperties: false } }; }
const fail = (callId: string, line: string, status: "failed" | "rejected" = "failed") => outcomeOf({ callId, packageId: MEALIE_TOOL_ID, status, via: "tool_call", args: {}, durationMs: 0, errorCode: "mealie_tool", failureKind: status === "rejected" ? "found_nothing" : "unavailable", userMessage: line } as Parameters<typeof outcomeOf>[0]);
export async function runMealieTool({ actor, band, args, callId, deps = {} }: { actor: Pick<PersonRow,"id"|"role">; band: string; args: Record<string,unknown>; callId: string; deps?: MealieDeps }): Promise<ToolExecutionOutcome> {
  if (!isAdultBand(band) || !["owner","admin","adult"].includes(actor.role)) return fail(callId, "Meal planning is not available for this speaker.", "rejected");
  const input = Args.safeParse(args); if (!input.success || (input.data.action === "recipes" && !input.data.query)) return fail(callId, "Ask for this week's plan or search recipes with a query.", "rejected");
  const instances = (deps.instances ?? visibleMealieInstances)(); if (!instances.length) return fail(callId, "Mealie is not connected.");
  const result = await (deps.fetch ?? fetchMealie)(instances[0]!, input.data.action, input.data.query).catch((): MealieResult => ({ ok: false, kind: "unreachable" }));
  if (!result.ok) return fail(callId, result.kind === "unauthorized" ? "Mealie could not sign in. Check the token." : result.kind === "unreachable" ? "Home could not reach it. Check that it is on and the address is right." : "Mealie did not return a usable response.");
  return outcomeOf({ callId, packageId: MEALIE_TOOL_ID, status: "succeeded", via: "tool_call", args: { action: input.data.action }, durationMs: 0, result: { reply: { text: JSON.stringify(result.value) }, data: {}, actions: [] } });
}
