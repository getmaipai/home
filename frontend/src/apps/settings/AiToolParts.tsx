// PICTURE-TOOLS-HOME: the picture tools (Remove background, Erase, Upscale, Depth) are Stack parts in the "tools" group, and Settings > Stack > Models is
// where a person puts them on this computer. Home only forwards: `/api/components` answers the rows, install and uninstall do the work, and the Stack's own
// sentence explains anything that stopped. The shared page keeps a host's own sections behind a collapsed "More", so this section draws itself open under the
// page, title and description included, and says nothing at all when the Stack lists no tool.
import { i18n } from "@lingui/core";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Badge } from "@maipai/ui/src/ui/badge";
import { Button } from "@maipai/ui/src/ui/button";
import { Alert, AlertDescription } from "@maipai/ui/src/ui/alert";
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from "@maipai/ui/src/dashboard/components/ui/item";
import { componentsApi, type ComponentRow, type ComponentsOverview } from "@/lib/componentsApi";
import { errorLine } from "@/lib/hubReachability";

/** Where one tool stands, in one word; the percent comes along while it downloads. */
function stateWord(row: ComponentRow): string {
  switch (row.state) {
    case "installed": return i18n._({ id: "Installed", message: "Installed" });
    case "installing": return row.percent === null ? i18n._({ id: "Installing", message: "Installing" }) : i18n._({ id: "Installing {percent}%", message: "Installing {percent}%", values: { percent: Math.round(row.percent) } });
    case "failed": return i18n._({ id: "Failed", message: "Failed" });
    case "notInstalled": return i18n._({ id: "Not installed", message: "Not installed" });
  }
}

export function AiToolParts() {
  const queryClient = useQueryClient();
  const [problem, setProblem] = useState("");
  // Asked again every 3 s while any tool is downloading, so the percent climbs on its own and stops as soon as none is.
  const parts = useQuery<ComponentsOverview>({ queryKey: ["components"], queryFn: () => componentsApi.list(), refetchInterval: (query) => (query.state.data?.components.some((row) => row.state === "installing") ? 3_000 : false) });
  const run = useMutation({
    mutationFn: async ({ id, action }: { id: string; action: "install" | "uninstall" }) => (action === "install" ? componentsApi.install(id) : componentsApi.uninstall(id)),
    onSuccess: () => { setProblem(""); void queryClient.invalidateQueries({ queryKey: ["components"] }); },
    onError: (error) => setProblem(errorLine(error, i18n._({ id: "That didn't work. Try again.", message: "That didn't work. Try again." }))),
  });
  const tools = (parts.data?.components ?? []).filter((row) => row.group === "tools");
  if (tools.length === 0) return null;
  return <section className="flex flex-col gap-2" data-testid="extra-picture-tools">
    <h3 className="font-semibold">{i18n._({ id: "Picture tools", message: "Picture tools" })}</h3>
    <p className="text-supporting">{i18n._({ id: "Remove a background, erase an object, upscale and more in the Picture Studio.", message: "Remove a background, erase an object, upscale and more in the Picture Studio." })}</p>
    {problem ? <Alert variant="destructive" role="alert"><AlertDescription>{problem}</AlertDescription></Alert> : null}
    <ItemGroup variant="card" aria-label={i18n._({ id: "Picture tools", message: "Picture tools" })}>
      {tools.map((row) => {
        const installed = row.state === "installed";
        return <Item key={row.id} data-testid={`picture-tool-${row.id}`}>
          <ItemContent>
            <ItemTitle>{row.label}</ItemTitle>
            <ItemDescription>{row.summary}</ItemDescription>
            {row.state === "failed" && row.failure ? <ItemDescription>{row.failure}</ItemDescription> : null}
            {!installed && !row.can_install && row.install_block ? <ItemDescription>{row.install_block}</ItemDescription> : null}
          </ItemContent>
          <ItemActions>
            <Badge variant={installed ? "secondary" : "outline"}>{stateWord(row)}</Badge>
            {installed
              ? (row.can_uninstall ? <Button type="button" variant="outline" size="sm" disabled={run.isPending} onClick={() => run.mutate({ id: row.id, action: "uninstall" })}>{i18n._({ id: "Remove", message: "Remove" })}</Button> : null)
              : <Button type="button" variant="outline" size="sm" disabled={run.isPending || !row.can_install} onClick={() => run.mutate({ id: row.id, action: "install" })}>{i18n._({ id: "Install", message: "Install" })}</Button>}
          </ItemActions>
        </Item>;
      })}
    </ItemGroup>
  </section>;
}
