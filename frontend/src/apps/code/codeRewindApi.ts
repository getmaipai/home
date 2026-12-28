// CODE-REWIND-03: the four calls of backend/src/lib/codingRewind.ts (docs/design/code-rewind-fork-2026-12-26.md). Thin: every rule lives on the hub.
// A refusal comes back as an ApiError whose message is the hub's own sentence.
import { request } from "@/lib/api";

const base = "/api/code/sessions";
const post = (body: unknown): RequestInit => ({ method: "POST", body: JSON.stringify(body) });

export interface RewindPreview { files: string[]; count: number; thread_only: boolean }
export interface RewindDone { marker_id: string; prefill: string; safety_checkpoint_id: string | null }
export interface ForkDone { session_id: string; prefill: string }

export const rewindApi = {
  /** Which files a rewind to this message would change; nothing is touched. */
  preview: (sessionId: string, messageId: string) => request<RewindPreview>(`${base}/${sessionId}/rewind/preview`, post({ message_id: messageId })),
  rewind: (sessionId: string, messageId: string, confirm: true) => request<RewindDone>(`${base}/${sessionId}/rewind`, post({ message_id: messageId, confirm })),
  undo: (sessionId: string, markerId: string, confirm: true) => request<{ marker_id: string }>(`${base}/${sessionId}/rewind/undo`, post({ marker_id: markerId, confirm })),
  fork: (sessionId: string, messageId: string, confirm: true) => request<ForkDone>(`${base}/${sessionId}/fork`, post({ message_id: messageId, confirm })),
};
