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

/** Test hook: add a fake tool here (and its registry entry), and get a function that removes both again. */
export function __registerHouseholdToolForTests<Entry>(tool: HouseholdTool, registry: Entry[], entry: Entry): () => void {
  HOUSEHOLD_TOOLS.push(tool);
  registry.push(entry);
  return () => { HOUSEHOLD_TOOLS.splice(HOUSEHOLD_TOOLS.indexOf(tool), 1); registry.splice(registry.indexOf(entry), 1); };
}
