// CODE-03: what the engine says about the sites the coding helper may reach. Saved sites are never shown as protection unless the engine reports it enforces them.
import { i18n } from "@lingui/core";
import { useQuery } from "@tanstack/react-query";
import { Badge } from "@maipai/ui/src/ui/badge";
import { codeApi } from "@/apps/code/codeApi";

export function CodingNetworkLine({ value }: { value?: unknown } = {}) {
  const ready = useQuery({ queryKey: ["coding-ready-network", value ?? null], queryFn: codeApi.ready, staleTime: 15_000 });
  const reading = ready.data?.network_allowlist;
  const hosts = reading?.hosts ?? [];
  if (ready.isLoading) return null;
  if (!reading || reading.state === "none" || hosts.length === 0) return <p className="text-body text-muted-foreground">{i18n._({ id: "No sites allowed. The coding helper has no network.", message: "No sites allowed. The coding helper has no network." })}</p>;
  const enforced = reading.state === "enforced";
  return <div className="flex flex-col gap-1" aria-live="polite">
    <p className="text-body"><Badge variant={enforced ? "secondary" : "outline"}>{enforced ? i18n._({ id: "Enforced by the engine", message: "Enforced by the engine" }) : reading.state === "not_enforced" ? i18n._({ id: "Not enforced yet by this engine", message: "Not enforced yet by this engine" }) : i18n._({ id: "Not confirmed right now", message: "Not confirmed right now" })}</Badge></p>
    <p className="text-body text-muted-foreground">{hosts.join(", ")}</p>
    {enforced ? null : <p className="text-body text-muted-foreground">{reading.state === "not_enforced"
      ? i18n._({ id: "The sites are saved and sent to the engine, but the coding helper still has no network until the engine is updated.", message: "The sites are saved and sent to the engine, but the coding helper still has no network until the engine is updated." })
      : i18n._({ id: "Home cannot ask the engine right now, so it cannot say whether these sites are enforced. They are saved.", message: "Home cannot ask the engine right now, so it cannot say whether these sites are enforced. They are saved." })}</p>}
  </div>;
}
