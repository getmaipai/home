// CODE-UX-02: the computers coding sessions run on, from the one list the hub gives (GET /api/code/sessions/environments). The hub itself answered, so it
// is online; a paired computer is online only while its channel is open. Nothing is said while the list is unknown or the last read failed.
import { i18n } from "@lingui/core";
import { useQuery } from "@tanstack/react-query";
import { codeApi, type CodeEnvironments } from "./codeApi";
import { CODE_ENVIRONMENTS_KEY } from "./NewSession";

export interface CodeComputer {
  /** Matches a session's `environment_id`. */
  environmentId: string;
  name: string;
  state: "online" | "offline" | null;
}

const PAIRED_ID = "computer:";
const PAIRED_ENVIRONMENT = "cenv-pc";

export function toComputers(reply: CodeEnvironments): CodeComputer[] {
  return reply.environments.map((e) => {
    const paired = e.id.startsWith(PAIRED_ID);
    const state = !paired && e.id === reply.default_id ? "online" : e.online === true ? "online" : e.online === false ? "offline" : null;
    return { environmentId: paired ? `cenv-${e.id.slice(PAIRED_ID.length)}` : e.id, name: e.computer, state };
  });
}

/** The computer a session is on, once there is something to tell apart: more than one computer, or a session on a paired one the list no longer has. */
export function computerOf(environmentId: string | undefined, computers: readonly CodeComputer[] | undefined): { environmentId: string; name: string } | null {
  if (!environmentId || !computers) return null;
  const found = computers.find((c) => c.environmentId === environmentId);
  if (found) return computers.length > 1 ? { environmentId, name: found.name } : null;
  return environmentId.startsWith(PAIRED_ENVIRONMENT) ? { environmentId, name: i18n._({ id: "Another computer", message: "Another computer" }) } : null;
}

export function useCodeComputers(enabled: boolean): CodeComputer[] | undefined {
  const query = useQuery({ queryKey: CODE_ENVIRONMENTS_KEY, queryFn: codeApi.environments, enabled, retry: false, refetchInterval: 15_000, select: toComputers });
  return enabled && !query.isError ? query.data : undefined;
}
