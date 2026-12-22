// Probe the homelab MCP connectors through MaiPai's own connector code (lib/mcp/connector.ts).
//   bun backend/scripts/homelab-mcp-probe.ts            one proven read per connector
//   bun backend/scripts/homelab-mcp-probe.ts --list     every tool the server offers, allowlisted or not
//   bun backend/scripts/homelab-mcp-probe.ts --only proxmox
// Reads only. Registering a connector in a hub is a separate admin step (Settings > Connectors).
import { createConnector, type ConnectorConfig } from "../src/lib/mcp/connector";
import { HOMELAB_CONNECTORS } from "../src/lib/mcp/homelabConnectors";
import { createNameMap } from "../src/lib/mcp/nameMap";

const args = process.argv.slice(2);
const only = args.includes("--only") ? args[args.indexOf("--only") + 1] : undefined;
const listAll = args.includes("--list");
let failed = 0;

for (const preset of HOMELAB_CONNECTORS) {
  if (only && preset.key !== only) continue;
  if (preset.status !== "ready") { console.log(`\n== ${preset.key}: skipped (${preset.status})`); continue; }
  const config: ConnectorConfig = { id: preset.key, transport: preset.transport, toolAllowlist: listAll ? [] : preset.toolAllowlist, callTimeoutMs: 60_000 };
  console.log(`\n== ${preset.key} (${preset.transport.kind === "http" ? preset.transport.url : "stdio"})`);
  if (listAll) {
    const { Client, StreamableHTTPClientTransport } = await import("@modelcontextprotocol/client");
    if (preset.transport.kind !== "http") continue;
    const c = new Client({ name: "maipai-probe", version: "0" }, { capabilities: {} });
    await c.connect(new StreamableHTTPClientTransport(new URL(preset.transport.url)));
    const { tools } = await c.listTools();
    for (const t of tools) console.log(`${t.annotations?.readOnlyHint ? "R" : "-"} ${t.name}`);
    await c.close();
    continue;
  }
  const connector = createConnector(config);
  const tools = await connector.listTools();
  console.log(`allowlisted tools offered: ${tools.length}/${preset.toolAllowlist.length}`);
  const missing = preset.toolAllowlist.filter((name) => !tools.some((t) => t.id === createNameMap().toWire(preset.key, name)));
  if (missing.length) console.log(`missing on server: ${missing.join(", ")}`);
  const wire = tools.find((t) => t.id.endsWith(preset.probe.tool))?.id;
  if (!wire) { console.log(`FAIL: probe tool ${preset.probe.tool} not offered (${JSON.stringify(connector.state())})`); failed++; await connector.close(); continue; }
  const started = Date.now();
  const res = await connector.callTool(wire, preset.probe.args);
  if (!res.ok) { console.log(`FAIL: ${preset.probe.tool} -> ${res.kind}`); failed++; }
  else {
    const check = preset.probe.expect.test(res.text);
    console.log(`${check ? "OK" : "FAIL"}: ${preset.probe.tool}(${JSON.stringify(preset.probe.args)}) ${Date.now() - started} ms, ${res.text.length} chars${res.truncated ? " (truncated)" : ""}`);
    console.log(res.text.slice(0, 600).replace(/\s+/g, " "));
    if (!check) failed++;
  }
  // A write tool must be refused even if a model asks for it.
  const refused = await connector.callTool(`${preset.key}__${preset.probe.writeTool}`, {});
  console.log(`write tool ${preset.probe.writeTool}: ${refused.ok ? "NOT REFUSED" : refused.kind}`);
  if (refused.ok) failed++;
  await connector.close();
}
process.exit(failed ? 1 : 0);
