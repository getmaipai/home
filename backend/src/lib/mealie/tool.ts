import { z } from "zod";
import type { ToolSpec } from "@/lib/llm";
import { outcomeOf, type ToolExecutionOutcome } from "@/lib/turnContext";
import { isAdultBand } from "@/lib/audience";
import { listInstances, type ConnectorInstance } from "@/lib/connectors/instances";
import type { PersonRow } from "@/types";
import { fetchMealie, fetchMealieIngredients, type MealieResult } from "./mealie";
import { addItem, findOrCreateStandingList } from "@/lib/lists";
import { recordUndo, type UndoInverse } from "@/lib/toolUndo";
import { MEALIE_TOOL_ID } from "./ids";
export { MEALIE_TOOL_ID } from "./ids";
export const MEALIE_ACTIONS = ["plan", "recipes", "add_to_list"] as const;
export const MEALIE_ITEMS_MAX = 50;
const Args = z.object({ action: z.enum(MEALIE_ACTIONS), query: z.string().trim().min(1).max(200).optional(), items: z.array(z.string().trim().min(1).max(500)).max(MEALIE_ITEMS_MAX).optional() }).strict();
export type MealieDeps = { instances?: () => ConnectorInstance[]; fetch?: (instance: ConnectorInstance, action: "plan" | "recipes", value?: string) => Promise<MealieResult>; ingredients?: (instance: ConnectorInstance, slug: string) => Promise<MealieResult> };
export function visibleMealieInstances(): ConnectorInstance[] { return listInstances("mealie"); }
export function mealieAllowed(input: { actor: Pick<PersonRow,"role">; band: string; surface?: string; surfaceClass: string; spoken: boolean; bare: boolean }): boolean { return isAdultBand(input.band) && ["owner","admin","adult"].includes(input.actor.role) && !input.bare && !input.spoken && input.surfaceClass === "written" && input.surface !== "robot" && visibleMealieInstances().length > 0; }
export function mealieToolSpec(): ToolSpec { return { id: MEALIE_TOOL_ID, description: "Read this week's meal plan or search household recipes. Use plan for the schedule, recipes with a search query, or add_to_list to put ingredients on the shopping list (query is one recipe's name; leave it out for this week's plan).", args: { type: "object", required: ["action"], properties: { action: { type: "string", enum: [...MEALIE_ACTIONS] }, query: { type: "string", maxLength: 200 } }, additionalProperties: false } }; }
const failureLine = (kind: "not_configured" | "unreachable" | "unauthorized" | "bad_response") => kind === "unauthorized" ? "Mealie could not sign in. Check the token." : kind === "unreachable" ? "Home could not reach it. Check that it is on and the address is right." : "Mealie did not return a usable response.";

/** The ingredient lines an add_to_list would write, read before the person is asked so the card names exactly them. */
export async function planMealieShopping(query: string | undefined, deps: MealieDeps = {}): Promise<{ ok: true; items: string[]; more: number } | { ok: false; line: string }> {
  const instance = (deps.instances ?? visibleMealieInstances)()[0];
  if (!instance) return { ok: false, line: "Mealie is not connected." };
  const read = async (action: "plan" | "recipes", value?: string) => (deps.fetch ?? fetchMealie)(instance, action, value).catch((): MealieResult => ({ ok: false, kind: "unreachable" }));
  const found = query ? await read("recipes", query) : await read("plan");
  if (!found.ok) return { ok: false, line: failureLine(found.kind) };
  const rows = found.value as { name?: string; slug?: string }[];
  const exact = query ? rows.filter((r) => r.name?.trim().toLowerCase() === query.trim().toLowerCase()) : [];
  if (query && rows.length > 1 && exact.length !== 1) return { ok: false, line: `More than one recipe matches: ${rows.slice(0, 5).map((r) => r.name).join(", ")}. Say which one.` };
  const slugs = (query ? (exact.length ? exact : rows) : rows).map((r) => r.slug).filter((s): s is string => !!s);
  if (!slugs.length) return { ok: false, line: query ? "No recipe by that name." : "This week's plan has no recipes." };
  const items: string[] = [];
  for (const slug of [...new Set(slugs)]) {
    const got = await (deps.ingredients ?? fetchMealieIngredients)(instance, slug).catch((): MealieResult => ({ ok: false, kind: "unreachable" }));
    if (!got.ok) return { ok: false, line: failureLine(got.kind) };
    items.push(...(got.value as string[]).map((line) => line.slice(0, 500)));
  }
  const unique = [...new Set(items)];
  if (!unique.length) return { ok: false, line: "That recipe lists no ingredients in Mealie." };
  return { ok: true, items: unique.slice(0, MEALIE_ITEMS_MAX), more: Math.max(0, unique.length - MEALIE_ITEMS_MAX) };
}

/** Writes the approved lines to the household shopping list, with one Undo for all of them. */
function addToShoppingList(actor: Pick<PersonRow, "id" | "role">, items: string[], turnId?: string): string | null {
  const list = findOrCreateStandingList("shopping");
  const inverses: UndoInverse[] = [];
  for (const text of items) {
    const out = addItem(actor, list.id, { text });
    if (!out.ok || !out.value) break;
    inverses.push({ kind: "remove_item", listId: list.id, itemId: out.value.items.at(-1)!.id });
  }
  if (inverses.length) recordUndo({ personId: actor.id, turnId, tool: MEALIE_TOOL_ID, action: "add_items", inverse: { kind: "batch", inverses } });
  return inverses.length === items.length ? `Added ${items.length} ${items.length === 1 ? "ingredient" : "ingredients"} to the shopping list.` : null;
}

const fail = (callId: string, line: string, status: "failed" | "rejected" = "failed") => outcomeOf({ callId, packageId: MEALIE_TOOL_ID, status, via: "tool_call", args: {}, durationMs: 0, errorCode: "mealie_tool", failureKind: status === "rejected" ? "found_nothing" : "unavailable", userMessage: line } as Parameters<typeof outcomeOf>[0]);
export async function runMealieTool({ actor, band, args, callId, turnId, deps = {} }: { actor: Pick<PersonRow,"id"|"role">; band: string; args: Record<string,unknown>; callId: string; turnId?: string; deps?: MealieDeps }): Promise<ToolExecutionOutcome> {
  if (!isAdultBand(band) || !["owner","admin","adult"].includes(actor.role)) return fail(callId, "Meal planning is not available for this speaker.", "rejected");
  const input = Args.safeParse(args); if (!input.success || (input.data.action === "recipes" && !input.data.query)) return fail(callId, "Ask for this week's plan or search recipes with a query.", "rejected");
  const instances = (deps.instances ?? visibleMealieInstances)(); if (!instances.length) return fail(callId, "Mealie is not connected.");
  const action = input.data.action;
  if (action === "add_to_list") {
    // Only the lines a yes was given to: the resumed call carries the card's own items.
    if (!callId.startsWith("resumed:") || !input.data.items?.length) return fail(callId, "Ask before adding ingredients to the list.", "rejected");
    const line = addToShoppingList(actor, input.data.items, turnId);
    if (!line) return fail(callId, "I couldn't add all of the ingredients to the shopping list.");
    return outcomeOf({ callId, packageId: MEALIE_TOOL_ID, status: "succeeded", via: "tool_call", args: { action }, durationMs: 0, result: { reply: { text: line }, data: {}, actions: [] } });
  }
  const result = await (deps.fetch ?? fetchMealie)(instances[0]!, action, input.data.query).catch((): MealieResult => ({ ok: false, kind: "unreachable" }));
  if (!result.ok) return fail(callId, failureLine(result.kind));
  return outcomeOf({ callId, packageId: MEALIE_TOOL_ID, status: "succeeded", via: "tool_call", args: { action }, durationMs: 0, result: { reply: { text: JSON.stringify(result.value) }, data: {}, actions: [] } });
}
