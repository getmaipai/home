// Read-only: whether the programs for the outside coding agents are on this Home. The answer is the readiness check's own "agents" row; Home installs nothing.
import { i18n } from "@lingui/core";
import { useQuery } from "@tanstack/react-query";
import { Badge } from "@maipai/ui/src/ui/badge";
import { codeApi } from "@/apps/code/codeApi";

export function CodingAgentsLine() {
  const ready = useQuery({ queryKey: ["coding-ready-agents"], queryFn: codeApi.ready, staleTime: 15_000 });
  const item = ready.data?.items?.find((entry) => entry.id === "agents");
  if (!item) return null;
  return <div className="flex flex-col gap-1" aria-live="polite">
    <p className="text-body">{i18n._({ id: "Outside coding agents", message: "Outside coding agents" })} <Badge variant={item.ok ? "secondary" : "outline"}>{item.ok ? i18n._({ id: "Installed", message: "Installed" }) : i18n._({ id: "Not installed", message: "Not installed" })}</Badge></p>
    <p className="text-body text-muted-foreground">{item.say}</p>
  </div>;
}
