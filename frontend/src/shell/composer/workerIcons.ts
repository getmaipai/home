// One generic icon per worker (never a service logo, docs/TRADEMARKS.md). Rows and sheets show the worker as this icon, not as words.
export const WORKER_ICON = { local: "cpu", "claude-code": "terminal", codex: "code", "claude-api": "key-round" } as const;
export type WorkerId = keyof typeof WORKER_ICON;

const OF_KIND: Record<string, WorkerId> = { local: "local", claude_code: "claude-code", codex: "codex", claude_helper: "claude-api", claude_api: "claude-api" };

/** The icon of a session's `agent_kind`; the plain code icon when the worker is not known. */
export function workerIconOfKind(kind: string | null | undefined): string {
  const id = kind ? OF_KIND[kind] : undefined;
  return id ? WORKER_ICON[id] : "code";
}
