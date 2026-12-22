import { i18n } from "@lingui/core";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@maipai/ui/src/ui/button";
import { Input } from "@maipai/ui/src/ui/input";
import { Section } from "@maipai/ui/src/primitives/Section";
import { Item, ItemContent, ItemDescription, ItemGroup, ItemTitle } from "@maipai/ui/src/dashboard/components/ui/item";
import { api, type McpConnectorView } from "@/lib/api";

export function McpConnectorsSection() {
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: ["mcp-connectors"], queryFn: api.mcpConnectors });
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [reviews, setReviews] = useState<Record<string, McpConnectorView["tools"]>>({});
  async function add() {
    setBusy(true); setError("");
    try { await api.addMcpConnector({ name, transport: { kind: "http", url }, toolAllowlist: [] }); await queryClient.invalidateQueries({ queryKey: ["mcp-connectors"] }); setName(""); setUrl(""); }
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
    <div className="flex flex-col gap-3 sm:flex-row">
      <Input aria-label={i18n._({ id: "Connector name", message: "Connector name" })} value={name} onChange={(event) => setName(event.target.value)} placeholder={i18n._({ id: "Connector name", message: "Connector name" })} />
      <Input aria-label={i18n._({ id: "MCP server URL", message: "MCP server URL" })} value={url} onChange={(event) => setUrl(event.target.value)} placeholder={i18n._({ id: "Server address, for example https://example.com/mcp", message: "Server address, for example https://example.com/mcp" })} />
      <Button disabled={busy || !name.trim() || !url.trim()} onClick={() => void add()}>{i18n._({ id: "Add connector", message: "Add connector" })}</Button>
    </div>
    {error ? <p role="alert">{error}</p> : null}
    {query.data?.connectors?.length ? <ItemGroup variant="card" aria-label={i18n._({ id: "MCP connectors", message: "MCP connectors" })}>{(query.data.connectors ?? []).map((item) => <Item key={item.id} size="setting">
      <ItemContent><ItemTitle>{item.name}</ItemTitle><ItemDescription>{item.tools.length === 0 ? i18n._({ id: "Not reachable or no tools found", message: "Not reachable or no tools found" }) : item.tools.map((tool) => `${tool.name}: ${tool.description}${tool.changed ? ` · ${changedWord}` : ""}`).join("; ")}</ItemDescription>
        {reviews[item.id]?.map((tool) => <p key={tool.name}>{tool.name}: {tool.description}{tool.changed ? ` · ${changedWord}` : ""}</p>)}
      </ItemContent><div className="flex gap-2"><Button variant="outline" onClick={() => void review(item.id)}>{i18n._({ id: "Review tools", message: "Review tools" })}</Button>{reviews[item.id] ? <Button onClick={() => void approve(item.id)}>{i18n._({ id: "Approve", message: "Approve" })}</Button> : null}</div>
    </Item>)}</ItemGroup> : null}
  </Section>;
}
