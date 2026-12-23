import { i18n } from "@lingui/core";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@maipai/ui/src/ui/button";
import { Input } from "@maipai/ui/src/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@maipai/ui/src/ui/select";
import { Section } from "@maipai/ui/src/primitives/Section";
import { Item, ItemContent, ItemDescription, ItemGroup, ItemTitle } from "@maipai/ui/src/dashboard/components/ui/item";
import { api, type McpConnectorPreset, type McpConnectorView } from "@/lib/api";

/** The picker option label: an advanced preset says so inline instead of hiding in a group. */
function presetLabel(preset: McpConnectorPreset): string {
  if (!preset.advanced || preset.name.endsWith("(advanced)")) return preset.name;
  return `${preset.name} (advanced)`;
}

export function McpConnectorsSection() {
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: ["mcp-connectors"], queryFn: api.mcpConnectors });
  const presets = useQuery({ queryKey: ["mcp-connector-presets"], queryFn: api.mcpConnectorPresets });
  const catalog = presets.data?.presets ?? [];
  const [presetKey, setPresetKey] = useState("");
  const [name, setName] = useState("");
  const [address, setAddress] = useState("");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [reviews, setReviews] = useState<Record<string, McpConnectorView["tools"]>>({});
  const preset = catalog.find((entry) => entry.key === presetKey);
  const notInstalled = preset?.installed === false;
  async function add() {
    if (!preset) return;
    setBusy(true); setError("");
    try {
      const body = preset.key === "other"
        ? { name, transport: { kind: "http" as const, url: address }, ...(token ? { token } : {}), toolAllowlist: [] }
        : { name, preset: preset.key, address, ...(token ? { token } : {}), toolAllowlist: [] };
      await api.addMcpConnector(body);
      await queryClient.invalidateQueries({ queryKey: ["mcp-connectors"] });
      setName(""); setAddress(""); setToken("");
    }
    catch { setError(i18n._({ id: "Could not add this connector.", message: "Could not add this connector." })); }
    finally { setBusy(false); }
  }
  async function review(id: string) {
    try { const reviewed = await api.reviewMcpConnector(id); setReviews((current) => ({ ...current, [id]: reviewed.tools })); }
    catch { setError(i18n._({ id: "Could not review this connector.", message: "Could not review this connector." })); }
  }
  async function approve(id: string) {
    try { const result = await api.approveMcpConnector(id); setReviews((current) => ({ ...current, [id]: result.tools })); await queryClient.invalidateQueries({ queryKey: ["mcp-connectors"] }); }
    catch { setError(i18n._({ id: "Could not approve these tools.", message: "Could not approve these tools." })); }
  }
  const changedWord = i18n._({ id: "Changed: review", message: "Changed: review" });
  return <Section heading={i18n._({ id: "MCP connectors", message: "MCP connectors" })}>
    <p>{i18n._({ id: "Connect tools to chat. Review and approve each tool definition before it can be used.", message: "Connect tools to chat. Review and approve each tool definition before it can be used." })}</p>
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <Select value={presetKey} onValueChange={(key) => {
          setPresetKey(key);
          const picked = catalog.find((entry) => entry.key === key);
          if (picked) setName(picked.name);
        }}>
          <SelectTrigger aria-label={i18n._({ id: "Connector preset", message: "Connector preset" })}><SelectValue placeholder={i18n._({ id: "Choose a connector", message: "Choose a connector" })} /></SelectTrigger>
          <SelectContent>{catalog.map((entry) => <SelectItem key={entry.key} value={entry.key}>{presetLabel(entry)}</SelectItem>)}</SelectContent>
        </Select>
        {notInstalled ? <span>{i18n._({ id: "Not installed on this hub yet", message: "Not installed on this hub yet" })}</span> : null}
      </div>
      {preset?.read_only ? <p><span>{i18n._({ id: "Read-only: write tools are off", message: "Read-only: write tools are off" })}</span>{" "}<span>{i18n._({ id: "{count} tools allowed", message: "{count} tools allowed", values: { count: preset.tool_allowlist.length } })}</span></p> : null}
      <div className="flex flex-col gap-3 sm:flex-row">
        <Input aria-label={i18n._({ id: "Connector name", message: "Connector name" })} value={name} onChange={(event) => setName(event.target.value)} placeholder={i18n._({ id: "Connector name", message: "Connector name" })} />
        <Input aria-label={preset?.key === "proxmox" ? i18n._({ id: "Proxmox address", message: "Proxmox address" }) : i18n._({ id: "Server address", message: "Server address" })} value={address} onChange={(event) => setAddress(event.target.value)} placeholder={preset?.key === "proxmox" ? i18n._({ id: "https://pve.example.test:8006", message: "https://pve.example.test:8006" }) : i18n._({ id: "https://example.com/mcp", message: "https://example.com/mcp" })} />
        <Input type="password" autoComplete="off" aria-label={i18n._({ id: "Read-only key", message: "Read-only key" })} value={token} onChange={(event) => setToken(event.target.value)} placeholder={i18n._({ id: "Read-only key", message: "Read-only key" })} />
        <Button disabled={busy || !preset || !name.trim() || !address.trim() || notInstalled} onClick={() => void add()}>{i18n._({ id: "Add connector", message: "Add connector" })}</Button>
      </div>
    </div>
    {error ? <p role="alert">{error}</p> : null}
    {query.data?.connectors?.length ? <ItemGroup variant="card" aria-label={i18n._({ id: "MCP connectors", message: "MCP connectors" })}>{(query.data.connectors ?? []).map((item) => <Item key={item.id} size="setting">
      <ItemContent><ItemTitle>{item.name}</ItemTitle><ItemDescription>{item.has_token ? i18n._({ id: "Key saved", message: "Key saved" }) : null}{item.tools.length === 0 ? i18n._({ id: "Not reachable or no tools found", message: "Not reachable or no tools found" }) : item.tools.map((tool) => `${tool.name}: ${tool.description}${tool.changed ? ` · ${changedWord}` : ""}`).join("; ")}</ItemDescription>
        {reviews[item.id]?.map((tool) => <p key={tool.name}>{tool.name}: {tool.description}{tool.changed ? ` · ${changedWord}` : ""}</p>)}
      </ItemContent><div className="flex gap-2"><Button variant="outline" onClick={() => void review(item.id)}>{i18n._({ id: "Review tools", message: "Review tools" })}</Button>{reviews[item.id] ? <Button onClick={() => void approve(item.id)}>{i18n._({ id: "Approve", message: "Approve" })}</Button> : null}</div>
    </Item>)}</ItemGroup> : null}
  </Section>;
}
