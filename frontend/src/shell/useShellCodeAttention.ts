// P3-PORT-P4-ATTENTION: the tab-title count and the browser alert for a coding session that finished, stopped or needs the person, from the chat shell.
// Same hook and same list the rail's waiting count already reads (CODE_SESSIONS_KEY), so no new request, poll, banner or dot (RULES S6). Only an adult Code admits
// reads the list: a coding-off person, a teen without a grant and a child make no /api/code request and see no count.
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { codeApi, type CodeSession } from "@/apps/code/codeApi";
import { CODE_SESSIONS_KEY } from "@/apps/code/NewSession";
import { useCodeAttention } from "@/apps/code/useCodeAttention";
import { useChatWorkspace } from "@/shell/chatWorkspacePane";

const NONE: readonly CodeSession[] = [];
/** UI-SPEED-04: the shell's own read of the session list (tab-title count, rail count). The Code pages poll faster while they are open. */
export const SHELL_CODE_SESSIONS_POLL_MS = 30_000;

export function useShellCodeAttention(personId: string, adult: boolean): void {
  const access = useQuery({ queryKey: ["coding-access", personId], queryFn: api.codingAccess, enabled: adult, retry: false });
  const admitted = access.data?.allowed === true;
  const sessions = useQuery({ queryKey: CODE_SESSIONS_KEY, queryFn: codeApi.list, enabled: admitted, refetchInterval: SHELL_CODE_SESSIONS_POLL_MS, retry: false });
  const open = useChatWorkspace().sessionId;
  useCodeAttention(admitted && Array.isArray(sessions.data) ? sessions.data : NONE, open ?? undefined, "shell");
}
