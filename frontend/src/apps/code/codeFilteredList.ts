// CODE-09: the Code list under `coding.legacy_redirect = filtered_view` reads the chat list's Code filter (GET /api/conversations?kind=workspace). This is the ONE adapter from that
// conversation row to the Code row the old list draws (`CodeSession`), so the sort, the day groups and the row itself are the old code, not a copy. CODE-08 step 9 removes this
// file with the old list.
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { api, type ConversationSummary } from "@/lib/api";
import type { CodeSession, CodeState } from "./codeApi";
import { pollDelay } from "./codeShared";

export const CODE_FILTERED_KEY = ["code-filtered-list"];

/** A Code filter row as the old list's row. Null for a row that holds no session. A conversation that is archived is an archived session (the list keeps them in step). */
export function codeSessionOfRow(row: ConversationSummary): CodeSession | null {
  if (!row.coding_session_id) return null;
  const last = row.coding_session_last_activity_at ?? row.last_turn_at ?? row.created_at;
  return {
    id: row.coding_session_id,
    title: row.title ?? "",
    repo: row.coding_session_repo ?? { kind: "none", base_branch: "", work_branch: "" },
    mode: (row.coding_session_mode ?? "ask") as CodeSession["mode"],
    state: (row.coding_session_state ?? "idle") as CodeState,
    ...(row.coding_session_tier ? { tier: row.coding_session_tier as CodeSession["tier"] } : {}),
    changes: { files: 0, additions: 0, deletions: 0 },
    last_activity_at: last,
    pinned_at: row.coding_session_pinned_at ?? (row.pinned ? last : null),
    archived_at: row.archived ? last : null,
    unread: row.coding_session_unread === true,
    reviews_waiting: row.coding_session_reviews_waiting ?? 0,
    failure: row.coding_session_failure ?? null,
    waiting_reason: row.coding_session_waiting_reason ?? null,
  };
}

export interface FilteredCodeList {
  sessions: CodeSession[];
  /** The conversation that holds each session: where a row opens. */
  conversationOf: (sessionId: string) => string | undefined;
  needsYouTotal: number; archivedTotal: number;
  hasMore: boolean; loadMore: () => void; loadingMore: boolean;
  isError: boolean; isPending: boolean;
  /** Why the list failed to load (null while it loads), and one call that asks for it again. */
  error: unknown; refetch: () => void;
}

/** The pages of the Code filter for the current search, Needs you switch and archived switch. The hub does all three; the totals come from the first page.
 *  The archived rows are asked for only when the toggle is open (`archived=only`, one page of up to 100), so they show at once however many live sessions page first. */
export function useCodeFilteredList({ enabled, query, needsYouOnly, includeArchived }: { enabled: boolean; query: string; needsYouOnly: boolean; includeArchived: boolean }): FilteredCodeList {
  const list = useInfiniteQuery({
    queryKey: [...CODE_FILTERED_KEY, query, needsYouOnly],
    queryFn: ({ pageParam }) => api.conversationWorkspacePage({ query, needsYou: needsYouOnly, cursor: pageParam }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next_cursor,
    enabled,
    // 30 s in view (the open session refreshes the list from its stream), a minute hidden, doubling after a failure: the cadence of the Code list.
    refetchInterval: (q) => pollDelay({ hidden: typeof document !== "undefined" && document.hidden, failures: q.state.fetchFailureCount + q.state.errorUpdateCount }),
    refetchIntervalInBackground: true, retry: false,
  });
  const archived = useQuery({
    queryKey: [...CODE_FILTERED_KEY, "archived", query, needsYouOnly],
    queryFn: () => api.conversationWorkspacePage({ query, needsYou: needsYouOnly, archived: "only", limit: 100 }),
    enabled: enabled && includeArchived, retry: false,
    refetchInterval: (q) => pollDelay({ hidden: typeof document !== "undefined" && document.hidden, failures: q.state.fetchFailureCount + q.state.errorUpdateCount }),
  });
  const pages = list.data?.pages;
  const archivedItems = includeArchived ? archived.data?.items : undefined;
  return useMemo(() => {
    const seen = new Set<string>(); const conversations = new Map<string, string>(); const sessions: CodeSession[] = [];
    for (const row of [...(pages ?? []).flatMap((page) => page.items), ...(archivedItems ?? [])]) {
      const session = codeSessionOfRow(row);
      if (!session || seen.has(session.id)) continue;
      seen.add(session.id); conversations.set(session.id, row.id); sessions.push(session);
    }
    return {
      sessions, conversationOf: (id: string) => conversations.get(id),
      needsYouTotal: pages?.[0]?.needs_you_total ?? 0, archivedTotal: pages?.[0]?.archived_total ?? 0,
      hasMore: list.hasNextPage === true, loadMore: () => { void list.fetchNextPage(); }, loadingMore: list.isFetchingNextPage,
      isError: list.isError, isPending: list.isPending && enabled,
      error: list.error, refetch: () => { void list.refetch(); },
    };
  }, [pages, archivedItems, list, enabled]);
}
