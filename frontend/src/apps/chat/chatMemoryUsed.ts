import { formatDate } from "@/lib/format";
import { i18n } from "@lingui/core";
import { useContext } from "react";
import { useAuiState } from "@assistant-ui/react";
import { useQuery } from "@tanstack/react-query";
import type { Source } from "@maipai/ui/src/elements/sources";
import { api, type ConversationTurnWithMemoryIds } from "@/lib/api";
import { memoryChipsAllowed } from "@/apps/chat/chatMemoryChips";
import { ChatAgeBandContext, TemporaryChatContext } from "@/apps/chat/chatThreadContexts";

/** MEM-02: one memory a reply used; `gone` when it was forgotten or replaced since (its text is never sent). */
export type UsedMemory = ConversationTurnWithMemoryIds["memory_used"][number];

const dateOf = (iso: string): string => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? iso.slice(0, 10) : formatDate(d, { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" }); };

/** The memories this reply used: the reload row's own `memory_used` (carried in the message metadata), or, for a reply
 * that just streamed in, one read of the same stored turn. Empty when none, in a temporary chat, or for a child. */
export function useReplyMemoryUsed(): UsedMemory[] {
  const band = useContext(ChatAgeBandContext);
  const temporary = useContext(TemporaryChatContext).on;
  const allowed = memoryChipsAllowed(band, temporary);
  const turnId = useAuiState((s) => s.message.metadata?.custom?.turnId as string | undefined);
  const conversationId = useAuiState((s) => s.message.metadata?.custom?.conversationId as string | undefined);
  const carried = useAuiState((s) => s.message.metadata?.custom?.memoryUsed as UsedMemory[] | undefined);
  const finished = useAuiState((s) => s.message.status?.type !== "running");
  const live = useQuery({
    queryKey: ["chat-memory-used", conversationId, turnId],
    queryFn: async () => (await api.conversationTurns(conversationId!)).find((row) => row.id === turnId)?.memory_used ?? [],
    enabled: allowed && finished && carried === undefined && Boolean(turnId && conversationId),
    staleTime: Infinity,
  });
  if (!allowed) return [];
  return carried ?? live.data ?? [];
}

/** The plain list as the kit's own Sources rows: the fact, then the person's own words and date (or "Saved on"), each linking to Memory. */
export function usedMemorySources(used: readonly UsedMemory[]): Source[] {
  const memory = i18n._({ id: "Memory", message: "Memory" });
  return used.map((item): Source => "gone" in item
    ? { domain: memory, title: i18n._({ id: "A fact used here has been forgotten or replaced since.", message: "A fact used here has been forgotten or replaced since." }) }
    : {
      domain: memory,
      title: item.text,
      url: `/memory?ids=${encodeURIComponent(item.id)}`,
      detail: item.evidence
        ? i18n._({ id: "You said: \"{words}\" on {date}", message: "You said: \"{words}\" on {date}", values: { words: item.evidence, date: dateOf(item.learned_at) } })
        : i18n._({ id: "Saved on {date}", message: "Saved on {date}", values: { date: dateOf(item.learned_at) } }),
    });
}
