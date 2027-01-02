import { useContext } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { WakeWordPersonContext } from "@/apps/chat/chatThreadContexts";
import { codingAccountsApi } from "@/apps/settings/codingAccountsApi";
import { codeApi, type WorkerOptions } from "@/apps/code/codeApi";
import { api, ApiError } from "@/lib/api";
import { workerUsage, type WorkerUsage } from "./workerUsage";
import { codeAgentFixtures, mergeLiveAgents, workerRoute, type CodeAgentFixture, type CodeAgentId } from "./composerPick";

/** S1: the one worker-agnostic options hook. A worker is a route name; the lists are whatever the program reports, never hard-coded.
 * The local coder has no route (its levels come from /api/code/sessions/tiers), so it stays disabled here. */
export function useWorkerOptions(agent: CodeAgentId, enabled = true) {
  const route = workerRoute(agent);
  return useQuery<WorkerOptions>({ queryKey: ["code-worker-options", route], queryFn: () => codeApi.workerOptions(route!), enabled: enabled && route !== null, staleTime: 60_000, refetchInterval: 60_000, retry: false }); // the interval is what moves the usage bars after a turn; the hub remembers each program's lists
}

/** Retry: ask the program again, past what the hub remembered. */
export function useRetryWorkerOptions(): (agent: CodeAgentId) => void {
  const client = useQueryClient();
  return (agent) => {
    const route = workerRoute(agent);
    if (route) void client.fetchQuery({ queryKey: ["code-worker-options", route], queryFn: () => codeApi.workerOptions(route, true), staleTime: 0 }).catch(() => undefined);
  };
}

/** PREP-52: the levels the hub offers this person for chat. No answer: none beyond Standard. */
export function useChatLevels(enabled = true): readonly string[] {
  return useQuery({ queryKey: ["chat-levels"], queryFn: () => api.chatLevels(), enabled, staleTime: 60_000, retry: false }).data?.levels ?? [];
}

const ACCOUNT_OF = { codex: "codex", "claude-code": "claude_code", "claude-api": "claude_api" } as const;

/** S1: the picker's agent list with the live lists merged in. A route the hub refuses (403: off for this person) keeps that agent's fixture, which
 * the menu does not list. One that only fails, for an agent the person has connected or saved a key for, is listed with the reason. */
export function useLiveAgents(codingOn: boolean, sessionId?: string | null): readonly CodeAgentFixture[] {
  const routes = { codex: useWorkerOptions("codex"), "claude-code": useWorkerOptions("claude-code"), "claude-api": useWorkerOptions("claude-api") };
  const person = useContext(WakeWordPersonContext);
  const accounts = useQuery({ queryKey: ["coding-accounts", person?.id], queryFn: codingAccountsApi.status, enabled: codingOn && Boolean(person?.id), retry: false, staleTime: 60_000 }).data;
  const live = Object.fromEntries(Object.entries(routes).flatMap(([route, query]): [string, Pick<WorkerOptions, "state" | "line" | "models" | "efforts" | "current" | "limits">][] => {
    if (query.data) return [[route, query.data]];
    const setUp = accounts?.agents?.some((a) => a.id === ACCOUNT_OF[route as keyof typeof ACCOUNT_OF] && a.state === "ready");
    return setUp && query.error && !(query.error instanceof ApiError && query.error.status === 403) ? [[route, { state: "offline", line: query.error.message, models: [], efforts: [], current: { model: null, effort: null }, limits: null }]] : [];
  }));
  // A session's levels are coding's; with none open the next message is a chat turn, so the chat levels are the menu's.
  const coding = useQuery({ queryKey: ["code-tiers"], queryFn: () => codeApi.tiers(), enabled: Boolean(sessionId), staleTime: 60_000, retry: false }).data;
  const chat = useChatLevels(!sessionId);
  const tiers = sessionId ? coding?.tiers : chat.length > 0 ? chat : undefined;
  return mergeLiveAgents(codingOn ? codeAgentFixtures() : [], { ...live, ...(tiers ? { tiers } : {}) });
}

/** The usage meters from what the hub reports (the options routes the picker already loads). Nothing reported: no meter. */
export function useWorkerUsage(codingOn: boolean): WorkerUsage[] {
  const codex = useWorkerOptions("codex", codingOn).data;
  const claude = useWorkerOptions("claude-code", codingOn).data;
  return workerUsage(codingOn, { codex, "claude-code": claude });
}
