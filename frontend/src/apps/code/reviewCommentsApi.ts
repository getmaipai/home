// CODE-PR-08: the Changes tab's one call for the git host's review comments (backend route GET /api/code/sessions/{id}/review-comments). Thin: every rule lives on the hub.
import { request } from "@/lib/api";

export type ReviewComment = { path: string; line: number | null; side: "left" | "right"; author: string; body: string; created_at: string; resolved: boolean; outdated: boolean };
export type ReviewComments = { comments: ReviewComment[]; message: string | null; partial?: boolean };

export const reviewCommentsApi = {
  list: (sessionId: string) => request<ReviewComments>(`/api/code/sessions/${sessionId}/review-comments`),
};
