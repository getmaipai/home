import { useQuery } from "@tanstack/react-query";
import { codeApi, type WorkerOptions } from "@/apps/code/codeApi";
import { workerRoute, type CodeAgentId } from "./composerPick";

/** S1: the one worker-agnostic options hook. A worker is a route name; the lists are whatever the program reports, never hard-coded.
 * The local coder has no route (its levels come from /api/code/sessions/tiers), so it stays disabled here. */
export function useWorkerOptions(agent: CodeAgentId) {
  const route = workerRoute(agent);
  return useQuery<WorkerOptions>({ queryKey: ["code-worker-options", route], queryFn: () => codeApi.workerOptions(route!), enabled: route !== null, staleTime: 60_000, retry: false });
}
