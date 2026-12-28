// HOUSEHOLD-TOOLS-00: the list of household tools, in the order they were built. Add a tool here and nowhere else.
import type { HouseholdGateInput, HouseholdTool } from "./registry";

import { photosTool } from "./photos";
import { mediaTool } from "./media";
import { cameraEventsTool } from "./cameraEvents";
import { familyFilesTool } from "./familyFiles";
import { placesTool } from "./places";
import { printerTool } from "./printer";
import { storageTool } from "./storage";
import { moneyTool } from "./money";

export const HOUSEHOLD_TOOLS: HouseholdTool[] = [photosTool, mediaTool, cameraEventsTool, familyFilesTool, placesTool, printerTool, storageTool, moneyTool];

export function householdToolFor(id: string): HouseholdTool | undefined {
  return HOUSEHOLD_TOOLS.find((tool) => tool.id === id);
}

export function isHouseholdTool(id: string): boolean {
  return householdToolFor(id) !== undefined;
}

/** The ids this turn may be offered. A gate that throws reads as "not offered". */
export function allowedHouseholdIds(input: HouseholdGateInput): string[] {
  const ids: string[] = [];
  for (const tool of HOUSEHOLD_TOOLS) {
    try { if (tool.allowed(input)) ids.push(tool.id); } catch { /* a broken gate never offers its tool */ }
  }
  return ids;
}

export function householdActionKind(id: string, action: unknown): "read_only" | "side_effecting" {
  const tool = householdToolFor(id);
  return tool !== undefined && typeof action === "string" && tool.readActions.includes(action) ? "read_only" : "side_effecting";
}

/** Test hook: add a fake tool to the registry (and the offer registry), and get a function that removes it again. */
export function __registerHouseholdToolForTests(tool: HouseholdTool, offers: { push: (entry: never) => unknown; splice: (start: number, count: number) => unknown; indexOf: (entry: never) => number }): () => void {
  HOUSEHOLD_TOOLS.push(tool);
  const entry = { id: tool.id, offer: { mode: "conditional", gate: `household:${tool.id}`, bench_row: tool.benchRow, priority: 5 }, spec: () => ({ id: tool.id, description: tool.id, args: { type: "object" } }) } as never;
  offers.push(entry);
  return () => { HOUSEHOLD_TOOLS.splice(HOUSEHOLD_TOOLS.indexOf(tool), 1); offers.splice(offers.indexOf(entry), 1); };
}
