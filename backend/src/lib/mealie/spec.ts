// The Mealie tool's description, kept apart from its runner so the tool registry can read it without joining the import loop.
import type { ToolSpec } from "@/lib/llm";
import { MEALIE_TOOL_ID } from "./ids";

export const MEALIE_ACTIONS = ["plan", "recipes", "add_to_list"] as const;
export function mealieToolSpec(): ToolSpec { return { id: MEALIE_TOOL_ID, description: "Read this week's meal plan or search household recipes. Use plan for the schedule, recipes with a search query, or add_to_list to put ingredients on the shopping list (query is one recipe's name; leave it out for this week's plan).", args: { type: "object", required: ["action"], properties: { action: { type: "string", enum: [...MEALIE_ACTIONS] }, query: { type: "string", maxLength: 200 } }, additionalProperties: false } }; }
