import { createHash } from "node:crypto";

export type ToolDefinition = { name: string; description: string; inputSchema: unknown };

/** Sort object keys recursively so key order never affects the canonical form. */
function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === "object") {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      sorted[key] = sortKeys((value as Record<string, unknown>)[key]);
    }
    return sorted;
  }
  return value;
}

function hashTool(tool: ToolDefinition): string {
  const canonical = JSON.stringify({ description: tool.description, inputSchema: sortKeys(tool.inputSchema) });
  return createHash("sha256").update(canonical).digest("hex");
}

/** Map each tool name to a sha-256 hex hash of its canonical definition. */
export function pinToolDefinitions(list: ToolDefinition[]): Record<string, string> {
  const pin: Record<string, string> = {};
  for (const tool of list) pin[tool.name] = hashTool(tool);
  return pin;
}

/** Compare a live tool list against a stored pin and report drift by name. */
export function changedToolDefinitions(pin: Record<string, string>, live: ToolDefinition[]): { changed: string[]; added: string[]; removed: string[] } {
  const changed: string[] = [];
  const added: string[] = [];
  const removed: string[] = [];
  const liveNames = new Set(live.map((tool) => tool.name));

  for (const tool of live) {
    const pinned = pin[tool.name];
    if (pinned === undefined) added.push(tool.name);
    else if (pinned !== hashTool(tool)) changed.push(tool.name);
  }
  for (const name of Object.keys(pin)) {
    if (!liveNames.has(name)) removed.push(name);
  }

  return { changed: changed.sort(), added: added.sort(), removed: removed.sort() };
}