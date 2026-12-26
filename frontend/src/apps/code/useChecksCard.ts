// The newest `checks` card for a pull request, read from the thread's own messages query (the one shared fetch, key ["code-messages", id]); never a second transcript request.
// `enabled: false` keeps this observer passive: it follows setQueryData and refetches of the thread's query, and never starts one.
import { useQuery } from "@tanstack/react-query";
import type { CodeMessage } from "./codeApi";
import type { ChecksCard } from "./pullRequestChecksApi";
import type { TranscriptWindow } from "./transcriptWindow";

export function newestChecksCard(messages: CodeMessage[], pullRequest: number): ChecksCard | null {
  for (let m = messages.length - 1; m >= 0; m--) {
    const parts = messages[m]!.parts as unknown as { type: string; pull_request?: number }[];
    for (let p = parts.length - 1; p >= 0; p--) if (parts[p]!.type === "checks" && parts[p]!.pull_request === pullRequest) return parts[p] as unknown as ChecksCard;
  }
  return null;
}

export function useChecksCard(sessionId: string, pullRequest: number | undefined): ChecksCard | null {
  const query = useQuery<TranscriptWindow | CodeMessage[]>({ queryKey: ["code-messages", sessionId], queryFn: () => Promise.reject(new Error("read-only observer")), enabled: false, retry: false });
  if (pullRequest === undefined || !query.data) return null;
  return newestChecksCard(Array.isArray(query.data) ? query.data : query.data.messages, pullRequest);
}
