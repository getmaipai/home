// The left rail's Chat icon carries the total of conversations waiting on the person (decision 19): top-level sessions that wait, or whose sub-session waits.
import { i18n } from "@lingui/core";
import { SHELL_CODE_SESSIONS_POLL_MS } from "@/shell/useShellCodeAttention";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { codeApi, type CodeSession } from "@/apps/code/codeApi";
import { waitsOnOwner } from "@/apps/code/codeList";
import { CODE_SESSIONS_KEY } from "@/apps/code/NewSession";
import { approvalBadge } from "@/apps/chat/approvalBadge";

export function waitingConversationCount(sessions: readonly CodeSession[]): number {
  const live = sessions.filter((s) => !s.archived_at);
  const waitingParents = new Set(live.filter((s) => s.parent_session_id && waitsOnOwner(s)).map((s) => s.parent_session_id!));
  return live.filter((s) => !s.parent_session_id && (waitsOnOwner(s) || waitingParents.has(s.id))).length;
}

export function chatCountProps(count: number): { count: string; countLabel: string } | undefined {
  const badge = approvalBadge(count);
  return badge ? { count: badge, countLabel: i18n._({ id: "{count, plural, one {# conversation needs you} other {# conversations need you}}", message: "{count, plural, one {# conversation needs you} other {# conversations need you}}", values: { count } }) } : undefined;
}

/** Zero for a person with coding off: the same cached read the chat list makes, no extra request. */
export function useChatWaitingCount(personId: string, adult: boolean): number {
  const access = useQuery({ queryKey: ["coding-access", personId], queryFn: api.codingAccess, enabled: adult, retry: false });
  const sessions = useQuery({ queryKey: CODE_SESSIONS_KEY, queryFn: codeApi.list, enabled: access.data?.allowed === true, refetchInterval: SHELL_CODE_SESSIONS_POLL_MS, retry: false });
  return access.data?.allowed === true ? waitingConversationCount(Array.isArray(sessions.data) ? sessions.data : []) : 0;
}
