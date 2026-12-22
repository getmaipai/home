import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { mcpConnectors } from "@/db/schema";
import { createConnector, type ConnectorConfig, type ConnectorDeps, type ListedTool } from "./connector";
import type { ToolSpec } from "@/lib/llm";

export type ConnectorInput = Omit<ConnectorConfig, "id" | "pins"> & { name: string; enabled?: boolean };
type Pin = string | { hash: string; read_only: boolean };
function pinHash(pin: Pin | undefined): string | undefined { return typeof pin === "string" ? pin : pin?.hash; }
let deps: ConnectorDeps = {};
const clients = new Map<string, ReturnType<typeof createConnector>>();
export function __setConnectorDepsForTests(value: ConnectorDeps | null): void { deps = value ?? {}; clients.clear(); }
function configFor(row: typeof mcpConnectors.$inferSelect): ConnectorConfig {
  return { ...(row.config as unknown as Omit<ConnectorConfig, "id" | "pins">), id: row.id, pins: Object.fromEntries(Object.entries(row.pins).flatMap(([name, pin]) => { const hash = pinHash(pin as Pin); return hash ? [[name, hash]] : []; })) };
}
function connector(row: typeof mcpConnectors.$inferSelect) {
  let value = clients.get(row.id);
  if (!value) { value = createConnector(configFor(row), deps); clients.set(row.id, value); }
  return value;
}
export function listConnectorRows() { return db.select().from(mcpConnectors).all(); }
export function addConnector(input: ConnectorInput) {
  const now = new Date().toISOString();
  const row = { id: randomUUID(), name: input.name.trim(), config: { transport: input.transport, toolAllowlist: input.toolAllowlist, ...(input.callTimeoutMs ? { callTimeoutMs: input.callTimeoutMs } : {}), ...(input.maxResultBytes ? { maxResultBytes: input.maxResultBytes } : {}) }, enabled: input.enabled ?? true, pins: {}, createdAt: now, updatedAt: now };
  db.insert(mcpConnectors).values(row).run();
  return db.select().from(mcpConnectors).where(eq(mcpConnectors.id, row.id)).get()!;
}
export async function reviewConnector(id: string) {
  const row = db.select().from(mcpConnectors).where(eq(mcpConnectors.id, id)).get();
  if (!row) return null;
  const listed = await connector(row).listTools();
  return listed.map((tool) => { const pin = row.pins[connector(row).rawName(tool.id) ?? ""] as Pin | undefined; return { name: tool.id, description: tool.description, changed: tool.reason === "definition_changed", approved: pinHash(pin) === tool.hash, read_only: typeof pin === "object" ? pin.read_only : false }; });
}
export async function approveConnector(id: string, readOnly: Record<string, boolean> = {}) {
  const row = db.select().from(mcpConnectors).where(eq(mcpConnectors.id, id)).get();
  if (!row) return null;
  const tools = await connector(row).listTools();
  const prior = row.pins as Record<string, Pin>;
  const pins = Object.fromEntries(tools.flatMap((tool) => { const name = connector(row).rawName(tool.id); return name ? [[name, { hash: tool.hash, read_only: readOnly[tool.id] ?? (pinHash(prior[name]) === tool.hash && typeof prior[name] === "object" ? prior[name].read_only : false) }] as const] : []; }));
  db.update(mcpConnectors).set({ pins, updatedAt: new Date().toISOString() }).where(eq(mcpConnectors.id, id)).run();
  clients.delete(id);
  return reviewConnector(id);
}
function rawToolName(row: typeof mcpConnectors.$inferSelect, tool: ListedTool): string { return connector(row).rawName(tool.id) ?? ""; }
export async function approvedConnectorTools(adult: boolean): Promise<{ specs: ToolSpec[]; byWire: Map<string, { id: string; wire: string; readOnly: boolean }> }> {
  const specs: ToolSpec[] = [], byWire = new Map<string, { id: string; wire: string; readOnly: boolean }>();
  if (!adult) return { specs, byWire };
  for (const row of listConnectorRows()) {
    if (!row.enabled || Object.keys(row.pins).length === 0) continue;
    const tools = await connector(row).listTools();
    for (const tool of tools) if (!tool.disabled && pinHash((row.pins as Record<string, Pin>)[rawToolName(row, tool)]) === tool.hash) {
      specs.push({ id: tool.id, description: tool.description, args: tool.args });
      const pin = (row.pins as Record<string, Pin>)[rawToolName(row, tool)];
      byWire.set(tool.id, { id: row.id, wire: tool.id, readOnly: typeof pin === "object" ? pin.read_only : false });
    }
  }
  return { specs, byWire };
}
export async function callConnectorTool(wire: string, args: Record<string, unknown>) {
  const row = listConnectorRows().find((item) => wire.startsWith(`${item.id}__`) || wire.startsWith(`${item.id}_`));
  if (row && row.enabled && Object.keys(row.pins).length > 0) return connector(row).callTool(wire, args);
  return { ok: false as const, kind: "refused" as const };
}
