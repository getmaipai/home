import { useQuery, useQueryClient } from "@tanstack/react-query";
import { codeApi, type WorkerOptions } from "@/apps/code/codeApi";
import { workerUsage, type WorkerUsage } from "./workerUsage";
import { codeAgentFixtures, mergeLiveAgents, workerRoute, type CodeAgentFixture, type CodeAgentId } from "./composerPick";

/** S1: the one worker-agnostic options hook. A worker is a route name; the lists are whatever the program reports, never hard-coded.
 * The local coder has no route (its levels come from /api/code/sessions/tiers), so it stays disabled here. */
export function useWorkerOptions(agent: CodeAgentId, enabled = true) {
  const route = workerRoute(agent);
  return useQuery<WorkerOptions>({ queryKey: ["code-worker-options", route], queryFn: () => codeApi.workerOptions(route!), enabled: enabled && route !== null, staleTime: 60_000, retry: false });
}

/** Retry: ask the program again, past what the hub remembered. */
export function useRetryWorkerOptions(): (agent: CodeAgentId) => void {
  const client = useQueryClient();
  return (agent) => {
    const route = workerRoute(agent);
    if (route) void client.fetchQuery({ queryKey: ["code-worker-options", route], queryFn: () => codeApi.workerOptions(route, true), staleTime: 0 }).catch(() => undefined);
  };
}

/** S1: the picker's agent list with the live lists merged in; a 404 or an error on any route keeps that agent's fixture. */
export function useLiveAgents(codingOn: boolean): readonly CodeAgentFixture[] {
  const codex = useWorkerOptions("codex").data;
  const claude = useWorkerOptions("claude-code").data;
  const tiers = useQuery({ queryKey: ["code-tiers"], queryFn: () => codeApi.tiers(), staleTime: 60_000, retry: false }).data;
  return mergeLiveAgents(codingOn ? codeAgentFixtures() : [], { ...(codex ? { codex } : {}), ...(claude ? { "claude-code": claude } : {}), ...(tiers ? { tiers: tiers.tiers } : {}) });
}

/** The usage meters from what the hub reports (the options routes the picker already loads). Nothing reported: no meter. */
export function useWorkerUsage(codingOn: boolean): WorkerUsage[] {
  const codex = useWorkerOptions("codex", codingOn).data;
  const claude = useWorkerOptions("claude-code", codingOn).data;
  return workerUsage(codingOn, { codex, "claude-code": claude });
}
