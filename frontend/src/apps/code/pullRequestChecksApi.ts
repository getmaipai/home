// CODE-PR-06: the Changes tab's calls for a pull request's checks (backend routes /api/code/sessions/{id}/checks/*, CODE-PR-05). Thin: every rule lives on the hub.
import { request } from "@/lib/api";

export type CheckState = "pending" | "passing" | "failing" | "skipped" | "unknown";
export type CheckItem = { name: string; state: CheckState; link?: string };
export type ChecksCard = {
  type: "checks"; request_id: string; pull_request: number; head: string; state: "none" | "pending" | "passing" | "failing" | "unknown";
  status: "waiting" | "fixing" | "dismissed" | "superseded" | "info" | "stopped"; message?: string; items: CheckItem[];
};

const base = (id: string) => `/api/code/sessions/${id}/checks`;

export const pullRequestChecksApi = {
  fix: (sessionId: string) => request<{ turn_id: string }>(`${base(sessionId)}/fix`, { method: "POST", body: JSON.stringify({ confirm: true }) }),
  dismiss: (sessionId: string) => request<{ ok: true }>(`${base(sessionId)}/dismiss`, { method: "POST" }),
  autoFix: {
    get: (sessionId: string) => request<{ enabled: boolean }>(`${base(sessionId)}/auto-fix`),
    on: (sessionId: string) => request<{ enabled: boolean }>(`${base(sessionId)}/auto-fix`, { method: "POST", body: JSON.stringify({ confirm: true }) }),
    off: (sessionId: string) => request<{ enabled: boolean }>(`${base(sessionId)}/auto-fix`, { method: "DELETE" }),
  },
  recheck: (sessionId: string) => request<{ ok: true }>(`${base(sessionId)}/recheck`, { method: "POST" }),
};
