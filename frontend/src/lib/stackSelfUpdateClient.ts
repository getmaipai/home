// STACK-SELFUPDATE-HOME-01: Home's `StackClient` for the Stack's own update screen (`@maipai/ui` `StackSelfUpdate`, screen `stack-version`). Each method is one
// call to Home's forwarder (`/api/stack/self-update/*`, backend/src/routes/selfUpdateStack.ts), which checks who is asking and passes it to the Stack's
// `/stack/v1/self-update` routes unchanged. No logic here: a refusal becomes a `StackClientError` carrying the Stack's own sentence.
import { ApiError, requestJson } from "@/lib/api";
import { StackClientError } from "@maipai/ui/src/stack/StackClient";
import type { StackClient, StackSelfUpdate, StackSelfUpdateClient } from "@maipai/ui/src/stack/StackClient";
import { createHomeStackClient } from "@/lib/stackModelsClient";

export const SELF_UPDATE_BASE = "/api/stack/self-update";
const post = (body: unknown): RequestInit => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

async function call(path: string, init?: RequestInit): Promise<StackSelfUpdate> {
  try { return await requestJson<StackSelfUpdate>(`${SELF_UPDATE_BASE}${path}`, { timeoutMs: 60_000, ...init }); }
  catch (error) {
    if (error instanceof ApiError) throw new StackClientError(error.message, error.code ?? null);
    throw error;
  }
}

export function createHomeSelfUpdateClient(): StackClient {
  const selfUpdate: StackSelfUpdateClient = {
    read: () => call(""),
    check: (force) => call("/check", post(force ? { force: true } : {})),
    apply: (tag) => call("/apply", post({ tag })),
    rollback: () => call("/rollback", post({})),
  };
  return { ...createHomeStackClient(), selfUpdate };
}
