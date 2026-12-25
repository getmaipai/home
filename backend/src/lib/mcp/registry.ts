import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { mcpConnectors } from "@/db/schema";
import { createConnector, type ConnectorConfig, type ConnectorDeps, type ListedTool } from "./connector";
import { presetByKey, presetInstalled, presetTransport, type PresetOptions } from "./presets";
import { encryptSecret, decryptSecret } from "@/lib/secrets";
import type { ToolSpec } from "@/lib/llm";

export type ConnectorInput = Omit<ConnectorConfig, "id" | "pins" | "transport"> & { name: string; enabled?: boolean; transport?: ConnectorConfig["transport"]; token?: string; preset?: string; address?: string; tokenHeader?: string };
type Pin = string | { hash: string; read_only: boolean };
type StoredConfig = Omit<ConnectorConfig, "id" | "pins"> & { tokenEncrypted?: string; tokenHeader?: string; preset?: string; address?: string; presetOptions?: PresetOptions };
function pinHash(pin: Pin | undefined): string | undefined { return typeof pin === "string" ? pin : pin?.hash; }
let deps: ConnectorDeps = {};
const clients = new Map<string, ReturnType<typeof createConnector>>();
export function __setConnectorDepsForTests(value: ConnectorDeps | null): void { deps = value ?? {}; clients.clear(); }
function configFor(row: typeof mcpConnectors.$inferSelect): ConnectorConfig {
  const stored = row.config as unknown as StoredConfig;
  const { tokenEncrypted, tokenHeader, preset, address, presetOptions, ...rest } = stored;
  const token = tokenEncrypted ? decryptSecret(tokenEncrypted) : undefined;
  let transport = rest.transport!;
  if (preset) {
    const definition = presetByKey(preset);
    // P9: stored presetOptions (tokenId, tlsFingerprint, caBundle) feed the stdio launch.
    if (definition && definition.launch === "supervised_stdio") transport = presetTransport(definition, address ?? "", token, presetOptions) ?? transport;
  }
  if (transport.kind === "http" && token) {
    const header = tokenHeader ?? "Authorization";
    transport = { ...transport, headers: { [header]: header === "Authorization" ? `Bearer ${token}` : token } };
  }
  return { ...rest, transport, id: row.id, pins: Object.fromEntries(Object.entries(row.pins).flatMap(([name, pin]) => { const hash = pinHash(pin as Pin); return hash ? [[name, hash]] : []; })) };
}
function connector(row: typeof mcpConnectors.$inferSelect) {
  let value = clients.get(row.id);
  if (!value) { value = createConnector(configFor(row), deps); clients.set(row.id, value); }
  return value;
}
export function listConnectorRows() { return db.select().from(mcpConnectors).all(); }
export function addConnector(input: ConnectorInput) {
  const now = new Date().toISOString();
  const definition = input.preset ? presetByKey(input.preset) : undefined;
  if (input.preset && !definition) throw new Error("unknown preset");
  let transport = input.transport;
  if (definition) {
    transport = definition.launch === "supervised_stdio"
      ? { kind: "stdio", command: definition.binary!.command, args: [] }
      : { kind: "http", url: input.address ?? "" };
  }
  const row = { id: randomUUID(), name: input.name.trim(), config: { transport, toolAllowlist: definition ? definition.toolAllowlist : input.toolAllowlist, ...(input.callTimeoutMs ? { callTimeoutMs: input.callTimeoutMs } : {}), ...(input.maxResultBytes ? { maxResultBytes: input.maxResultBytes } : {}), ...(input.token ? { tokenEncrypted: encryptSecret(input.token), tokenHeader: input.tokenHeader ?? "Authorization" } : {}), ...(definition ? { preset: definition.key, address: input.address ?? "" } : {}) }, enabled: input.enabled ?? true, pins: {}, createdAt: now, updatedAt: now };
  db.insert(mcpConnectors).values(row).run();
  return db.select().from(mcpConnectors).where(eq(mcpConnectors.id, row.id)).get()!;
}
export function setConnectorToken(id: string, token: string | null): boolean {
  const row = db.select().from(mcpConnectors).where(eq(mcpConnectors.id, id)).get();
  if (!row) return false;
  const config = { ...(row.config as Record<string, unknown>) };
  if (token !== null) config.tokenEncrypted = encryptSecret(token);
  else delete config.tokenEncrypted;
  db.update(mcpConnectors).set({ config, updatedAt: new Date().toISOString() }).where(eq(mcpConnectors.id, id)).run();
  clients.delete(id);
  return true;
}
export function connectorView(row: typeof mcpConnectors.$inferSelect) {
  const config = row.config as unknown as StoredConfig;
  const transport = config.transport.kind === "stdio" ? { kind: "stdio" as const, command: config.transport.command, args: config.transport.args } : config.transport;
  const definition = config.preset ? presetByKey(config.preset) : undefined;
  return { id: row.id, name: row.name, enabled: row.enabled, transport, pins: row.pins, tools: [], has_token: Boolean(config.tokenEncrypted), preset: config.preset ?? null, installed: definition ? presetInstalled(definition) : null };
}
export async function reviewConnector(id: string) {
  const row = db.select().from(mcpConnectors).where(eq(mcpConnectors.id, id)).get();
  if (!row) return null;
  const listed = await connector(row).listTools({ fresh: true });
  return listed.map((tool) => { const pin = row.pins[connector(row).rawName(tool.id) ?? ""] as Pin | undefined; return { name: tool.id, description: tool.description, changed: tool.reason === "definition_changed", approved: pinHash(pin) === tool.hash, read_only: typeof pin === "object" ? pin.read_only : false }; });
}
export async function approveConnector(id: string, readOnly: Record<string, boolean> = {}) {
  const row = db.select().from(mcpConnectors).where(eq(mcpConnectors.id, id)).get();
  if (!row) return null;
  const tools = await connector(row).listTools({ fresh: true });
  if (tools.length === 0) return reviewConnector(id); // an unreachable connector never wipes the approvals it already has
  const prior = row.pins as Record<string, Pin>;
  const pins = Object.fromEntries(tools.flatMap((tool) => { const name = connector(row).rawName(tool.id); return name ? [[name, { hash: tool.hash, read_only: readOnly[tool.id] ?? (pinHash(prior[name]) === tool.hash && typeof prior[name] === "object" ? prior[name].read_only : false) }] as const] : []; }));
  db.update(mcpConnectors).set({ pins, updatedAt: new Date().toISOString() }).where(eq(mcpConnectors.id, id)).run();
  clients.delete(id);
  return reviewConnector(id);
}
function rawToolName(row: typeof mcpConnectors.$inferSelect, tool: ListedTool): string { return connector(row).rawName(tool.id) ?? ""; }
type ApprovedTools = { specs: ToolSpec[]; byWire: Map<string, { id: string; wire: string; readOnly: boolean }> };
// One turn reads the list from several places each model round; a turn asks its connectors once and reuses the answer.
const perTurn = new Map<string, Promise<ApprovedTools>>();
export function approvedConnectorTools(adult: boolean, turnId?: string): Promise<ApprovedTools> {
  if (!turnId) return readApprovedTools(adult);
  const key = `${turnId}:${adult}`;
  let found = perTurn.get(key);
  if (!found) {
    found = readApprovedTools(adult);
    perTurn.set(key, found);
    if (perTurn.size > 64) perTurn.delete(perTurn.keys().next().value!);
  }
  return found;
}
async function readApprovedTools(adult: boolean): Promise<ApprovedTools> {
  const specs: ToolSpec[] = [], byWire = new Map<string, { id: string; wire: string; readOnly: boolean }>();
  if (!adult) return { specs, byWire };
  const rows = listConnectorRows().filter((row) => row.enabled && Object.keys(row.pins).length > 0);
  // Every connector is asked at once and each has its own short limit, so a connector that hangs holds up nobody else.
  const listed = await Promise.all(rows.map((row) => connector(row).listTools().catch(() => [] as ListedTool[])));
  rows.forEach((row, index) => {
    for (const tool of listed[index]!) if (!tool.disabled && pinHash((row.pins as Record<string, Pin>)[rawToolName(row, tool)]) === tool.hash) {
      specs.push({ id: tool.id, description: tool.description, args: tool.args });
      const pin = (row.pins as Record<string, Pin>)[rawToolName(row, tool)];
      byWire.set(tool.id, { id: row.id, wire: tool.id, readOnly: typeof pin === "object" ? pin.read_only : false });
    }
  });
  return { specs, byWire };
}
export async function callConnectorTool(wire: string, args: Record<string, unknown>) {
  const row = listConnectorRows().find((item) => wire.startsWith(`${item.id}__`) || wire.startsWith(`${item.id}_`));
  if (row && row.enabled && Object.keys(row.pins).length > 0) return connector(row).callTool(wire, args);
  return { ok: false as const, kind: "refused" as const };
}
