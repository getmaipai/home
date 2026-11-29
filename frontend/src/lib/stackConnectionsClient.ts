// CONN-UI-03: Home's `StackClient` for the shared Connections page (`@maipai/ui` `StackConnectionsPage`). Each call is one call to Home's forwarder
// (`/api/connections/stack/*`, backend/src/routes/connectionsStack.ts), which checks who is asking and passes it to the Stack's `/stack/v1/egress/*` and
// `/stack/v1/connections` routes unchanged. No record or screen logic here: a refusal becomes a `StackClientError` carrying the Stack's own sentence.
import { ApiError, requestJson } from "@/lib/api";
import { StackClientError } from "@maipai/ui/src/stack/StackClient";
import { createHomeStackClient } from "@/lib/stackModelsClient";
import type { StackClient } from "@maipai/ui/src/stack/StackClient";

export const CONNECTIONS_BASE = "/api/connections/stack";
const part = (value: string) => encodeURIComponent(value);
const send = (method: "POST" | "PUT" | "PATCH" | "DELETE", body?: unknown): RequestInit => ({ method, ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) });

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  try { return await requestJson<T>(`${CONNECTIONS_BASE}${path}`, { timeoutMs: 60_000, ...init }); }
  catch (error) {
    if (error instanceof ApiError) throw new StackClientError(error.message, error.code ?? null);
    throw error;
  }
}

export function createHomeConnectionsClient(): StackClient {
  return {
    ...createHomeStackClient(),
    egress: {
      routes: () => call("/egress/routes"),
      rules: () => call("/egress/rules"),
      purposes: () => call("/egress/purposes"),
      createRoute: (body) => call("/egress/routes", send("POST", body)),
      updateRoute: (id, body) => call(`/egress/routes/${part(id)}`, send("PATCH", body)),
      deleteRoute: (id) => call(`/egress/routes/${part(id)}`, send("DELETE")),
      pauseRoute: (id) => call(`/egress/routes/${part(id)}/pause`, send("POST", {})),
      resumeRoute: (id) => call(`/egress/routes/${part(id)}/resume`, send("POST", {})),
      testRoute: (id) => call(`/egress/routes/${part(id)}/test`, send("POST", {})),
      putRule: (body) => call("/egress/rules", send("PUT", body)),
      deleteRule: (match) => call(`/egress/rules?match=${part(match)}`, send("DELETE")),
      resolve: (query) => call(`/egress/resolve?${new URLSearchParams(query as Record<string, string>)}`),
    },
    connections: {
      list: () => call("/connections"),
      addMcp: (body) => call("/connections", send("POST", body)),
      pause: (id) => call(`/connections/${part(id)}/pause`, send("POST", {})),
      resume: (id) => call(`/connections/${part(id)}/resume`, send("POST", {})),
      remove: (id) => call(`/connections/${part(id)}`, send("DELETE")),
      test: (id) => call(`/connections/${part(id)}/test`, send("POST", {})),
    },
  };
}
