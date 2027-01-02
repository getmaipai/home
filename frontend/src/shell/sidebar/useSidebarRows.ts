// The sidebar's row details for the one conversation list: the sessions behind coding chats (kept fresh by the Code list's own query), the companions' pictures and the chat projects' names.
import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import type { ThreadListRowInfo } from "@maipai/ui/src/elements/thread-list.aui";
import { api } from "@/lib/api";
import { useCodeSessions } from "@/apps/code/SessionList";
import { useCodeComputers } from "@/apps/code/codeComputers";
import { buildSidebarRows, kindFromHub, rowFacets, type RowFacet, type SidebarThread } from "./sidebarRows";

interface ThreadState { threadIds: readonly string[]; threadItems: Readonly<Record<string, { custom?: unknown } | undefined>> }
type Custom = { coding_session_id?: string | null; companion_id?: string | null; folder_id?: string | null; last_kind?: string | null };

export function useSidebarRows({ state, codingOn, folders }: { state: ThreadState; codingOn: boolean; folders: readonly { id: string; name: string }[] }): { rows: Record<string, ThreadListRowInfo>; facets: Record<string, RowFacet>; waiting: number } {
  const sessions = useCodeSessions(codingOn);
  const computers = useCodeComputers(codingOn);
  const companions = useQuery({ queryKey: ["companions"], queryFn: api.companions, staleTime: 60_000 });
  return useMemo(() => {
    const byCompanion = new Map((companions.data?.companions ?? []).map((c) => [c.id, c] as const));
    const folderName = new Map(folders.map((f) => [f.id, f.name] as const));
    const threads: SidebarThread[] = state.threadIds.map((id) => {
      const custom = (state.threadItems[id]?.custom ?? {}) as Custom;
      const companion = custom.companion_id ? byCompanion.get(custom.companion_id) : undefined;
      return { id, codingSessionId: custom.coding_session_id ?? null, projectName: custom.folder_id ? folderName.get(custom.folder_id) ?? null : null, ...(kindFromHub(custom.last_kind) ? { lastKind: kindFromHub(custom.last_kind)! } : {}), ...(companion ? { companion: { name: companion.name, ...(companion.portrait ? { src: companion.portrait } : {}) } } : {}) };
    });
    const list = codingOn && Array.isArray(sessions.data) ? sessions.data : [];
    const rows = buildSidebarRows({ threads, sessions: list, codingOn, computers });
    const facets = rowFacets({ threads, sessions: list, codingOn, computers });
    const waiting = Object.values(rows).filter((r) => r.attention === true).length;
    return { rows, facets, waiting };
  }, [state, codingOn, folders, sessions.data, companions.data, computers]);
}
