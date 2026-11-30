// NEEDS-ATTENTION-HOME-01: Home's `StackClient` for the Stack's needs-attention list (`@maipai/ui` `StackHealthPage`, screen `health`). Each method is one
// call to Home's forwarder (`/api/stack/health/*`, backend/src/routes/healthStack.ts), which checks who is asking and passes it to the Stack's
// `/stack/v1/health` routes unchanged. No logic here: a refusal becomes a `StackClientError` carrying the Stack's own sentence.
import { ApiError, requestJson } from "@/lib/api";
import { StackClientError } from "@maipai/ui/src/stack/StackClient";
import type { StackClient, StackHealthItem } from "@maipai/ui/src/stack/StackClient";
import { createHomeStackClient } from "@/lib/stackModelsClient";

export const HEALTH_BASE = "/api/stack/health";
const post: RequestInit = { method: "POST", headers: { "content-type": "application/json" }, body: "{}" };

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  try { return await requestJson<T>(`${HEALTH_BASE}${path}`, { timeoutMs: 30_000, ...init }); }
  catch (error) {
    if (error instanceof ApiError) throw new StackClientError(error.message, error.code ?? null);
    throw error;
  }
}

export function createHomeHealthClient(): StackClient {
  const health: NonNullable<StackClient["health"]> = {
    read: async () => (await call<{ health: StackHealthItem[] }>("")).health,
    fix: (code) => call(`/${encodeURIComponent(code)}/fix`, post),
    snooze: async (code) => { await call(`/${encodeURIComponent(code)}/snooze`, post); },
  };
  return { ...createHomeStackClient(), health };
}
