// Probe a connector preset through MaiPai's own connector code (lib/mcp/connector.ts).
//   PROBE_ADDRESS=<address> PROBE_TOKEN=<key> bun backend/scripts/homelab-mcp-probe.ts --only proxmox
//   bun backend/scripts/homelab-mcp-probe.ts --only homeassistant   (PROBE_ADDRESS is the MCP URL)
// One proven read per preset, and a write tool must be refused. Reads only. Registering a connector in a hub is a
// separate admin step (Settings > Connectors). The address and key come from the environment, never from this repo.
import { createConnector, type ConnectorConfig } from "../src/lib/mcp/connector";
import { CONNECTOR_PRESETS, presetInstalled, presetTransport } from "../src/lib/mcp/presets";

const args = process.argv.slice(2);
const only = args.includes("--only") ? args[args.indexOf("--only") + 1] : undefined;
const address = process.env.PROBE_ADDRESS ?? "";
const token = process.env.PROBE_TOKEN;
let failed = 0;

for (const preset of CONNECTOR_PRESETS) {
  if (!preset.probe || (only && preset.key !== only)) continue;
  if (!address) { console.log(`\n== ${preset.key}: skipped (set PROBE_ADDRESS)`); continue; }
  if (!presetInstalled(preset)) { console.log(`\n== ${preset.key}: skipped (not installed on this machine)`); continue; }
  const transport = presetTransport(preset, address, token);
  if (!transport) { console.log(`\n== ${preset.key}: skipped (no transport)`); continue; }
  const headers = token && transport.kind === "http" ? { Authorization: `Bearer ${token}` } : undefined;
  const config: ConnectorConfig = { id: preset.key, transport: transport.kind === "http" ? { ...transport, headers } : transport, toolAllowlist: preset.toolAllowlist, callTimeoutMs: 60_000 };
  console.log(`\n== ${preset.key} (${transport.kind})`);
  const connector = createConnector(config);
  const tools = await connector.listTools();
  console.log(`allowlisted tools offered: ${tools.length}/${preset.toolAllowlist.length}`);
  const wire = tools.find((t) => t.id.endsWith(preset.probe!.tool))?.id;
  if (!wire) { console.log(`FAIL: probe tool ${preset.probe.tool} not offered (${JSON.stringify(connector.state())})`); failed++; await connector.close(); continue; }
  const started = Date.now();
  const res = await connector.callTool(wire, preset.probe.args);
  if (!res.ok) { console.log(`FAIL: ${preset.probe.tool} -> ${res.kind}`); failed++; }
  else console.log(`OK: ${preset.probe.tool} ${Date.now() - started} ms, ${res.text.length} chars${res.truncated ? " (truncated)" : ""}`);
  const refused = await connector.callTool(`${preset.key}__${preset.probe.writeTool}`, {});
  console.log(`write tool ${preset.probe.writeTool}: ${refused.ok ? "NOT REFUSED" : refused.kind}`);
  if (refused.ok) failed++;
  await connector.close();
}
process.exit(failed ? 1 : 0);
