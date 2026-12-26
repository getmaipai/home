import { i18n } from "@lingui/core";
import { workStateWords } from "@/shell/workStateWords";

// PRESENCE-01: the companion's avatar ring and one state word for THIS chat only. A coding chat reads its own session's state;
// a plain chat is idle or thinking, nothing else. Rings are the kit's own (idle, thinking, working, needs-you, done): no new status system.
export type PresenceRing = "idle" | "thinking" | "working" | "needs-you" | "done" | null;
export type ChatPresence = { ring: PresenceRing; word: string | undefined };

export function chatPresence({ session, thinking, childStates = [] }: { session: { state: string } | null; thinking: boolean; childStates?: readonly string[] }): ChatPresence {
  const state = session?.state;
  if (session && state !== "needs_you" && childStates.includes("needs_you")) return { ring: "needs-you", word: i18n._({ id: "A helper needs you", message: "A helper needs you" }) };
  if (state === "needs_you") return { ring: "needs-you", word: workStateWords("needs_you") };
  if (state === "failed") return { ring: "needs-you", word: workStateWords("failed") };
  if (state === "working" || state === "starting" || state === "queued") return { ring: "working", word: workStateWords("working") };
  if (thinking) return { ring: "thinking", word: i18n._({ id: "Thinking", message: "Thinking" }) };
  if (!session) return { ring: null, word: undefined };
  if (state === "done") return { ring: "done", word: workStateWords("done") };
  return { ring: "idle", word: workStateWords("idle") };
}
