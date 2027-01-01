import { useEffect } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { codeApi } from "./codeApi";
import { TRANSCRIPT_PAGE } from "./transcriptWindow";

/** How many of the newest coding chats are fetched ahead of a click. */
export const PREFETCH_CODING_CHATS = 5;

/** What SessionView draws from first, under its own query keys. A chat already cached is left alone, and a failed
 * fetch is left to the screen. */
export async function loadCodingChat(client: QueryClient, id: string): Promise<void> {
  await Promise.all([
    client.getQueryData(["code-session", id]) ? undefined : client.prefetchQuery({ queryKey: ["code-session", id], queryFn: () => codeApi.view(id), retry: false }),
    client.getQueryData(["code-messages", id]) ? undefined : client.prefetchQuery({ queryKey: ["code-messages", id], queryFn: async () => {
      const page = await codeApi.messagePage(id, undefined, TRANSCRIPT_PAGE);
      return { messages: page.messages, hasEarlier: page.has_earlier };
    }, retry: false }),
  ]);
}

/** I12: fetch the newest coding chats' session and last messages after first paint, so opening one paints its thread
 * at once. Same query keys as SessionView; a chat already cached is left alone. A failed fetch is left to the screen. */
export function usePrefetchCodingChats(sessionIds: readonly string[]): void {
  const client = useQueryClient();
  const wanted = sessionIds.slice(0, PREFETCH_CODING_CHATS).join(" ");
  useEffect(() => {
    if (!wanted) return;
    const timer = setTimeout(() => {
      for (const id of wanted.split(" ")) {
        void loadCodingChat(client, id);
      }
    }, 0);
    return () => clearTimeout(timer);
  }, [client, wanted]);
}
