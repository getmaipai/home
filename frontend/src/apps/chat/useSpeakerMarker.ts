import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAuiState } from "@assistant-ui/react";
import type { ThreadComponents } from "@maipai/ui/src/elements/thread.aui";
import { api } from "@/lib/api";
import { companionImageUrl } from "@/apps/chat/companionImage";
import { useCompanionStills } from "@/apps/chat/useCompanionAvatar";

/** PREP-26: the header names the companion, so a reply is marked only where the speaker changes (or a mention joins). */
export function useSpeakerMarker(): NonNullable<ThreadComponents["speakerMarker"]> {
  const messages = useAuiState((state) => state.thread.messages);
  const ids = [...new Set(messages.map((message) => (message.metadata.custom?.answered_by as { companion_id?: string } | undefined)?.companion_id).filter((id): id is string => Boolean(id)))];
  const stills = useCompanionStills(ids);
  // The same query the chat page and the directory use (one key, one fetch): its cards carry each companion's portrait key.
  const companionList = useQuery({ queryKey: ["companions"], queryFn: api.companions, retry: false });
  const companions = useMemo(() => companionList.data?.companions ?? [], [companionList.data?.companions]);
  return useMemo(() => ({
    changesOnly: true,
    // This turn's own retained portrait, else the companion's current portrait, else its still, else nothing (the kit draws the seeded face).
    fallbackPoster: (speaker) => companionImageUrl(speaker.portrait ?? companions.find(({ id }) => id === speaker.companion_id)?.portrait, stills[speaker.companion_id]),
    joinedLabel: (name) => `${name} joined for one question`,
  }), [companions, stills]);
}
