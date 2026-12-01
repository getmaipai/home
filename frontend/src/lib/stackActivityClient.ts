// ACTIVITY-HOME-01: Home's `StackClient` for the Stack's Activity screen (`@maipai/ui` `StackActivityPage`, screen `activity`). Each method is one call to Home's
// forwarder (`/api/stack/activity/*`, backend/src/routes/activityStack.ts), which checks who is asking and passes it to the Stack unchanged. No logic here:
// a refusal becomes a `StackClientError` carrying the Stack's own sentence.
import type { StackActivity } from "@maipai/spec/stack/ts/stack-activity";
import { ApiError, requestJson } from "@/lib/api";
import { StackClientError } from "@maipai/ui/src/stack/StackClient";
import type { StackClient } from "@maipai/ui/src/stack/StackClient";
import { createHomeStackClient } from "@/lib/stackModelsClient";

export const ACTIVITY_BASE = "/api/stack/activity";
const post: RequestInit = { method: "POST", headers: { "content-type": "application/json" }, body: "{}" };

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  try { return await requestJson<T>(`${ACTIVITY_BASE}${path}`, { timeoutMs: 15_000, ...init }); }
  catch (error) {
    if (error instanceof ApiError) throw new StackClientError(error.message, error.code ?? null);
    throw error;
  }
}

export function createHomeActivityClient(): StackClient {
  const id = encodeURIComponent;
  const activity: NonNullable<StackClient["activity"]> = {
    read: () => call<StackActivity>(""),
    pause: async (job) => { await call(`/jobs/${id(job)}/pause`, post); },
    resume: async (job) => { await call(`/jobs/${id(job)}/resume`, post); },
    cancel: async (job) => { await call(`/jobs/${id(job)}`, { method: "DELETE" }); },
  };
  return { ...createHomeStackClient(), activity };
}
