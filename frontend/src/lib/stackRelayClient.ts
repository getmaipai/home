// STACK-RELAY-01: Home's `StackClient` over the one generic relay (`/api/stack/relay/*`, backend/src/routes/stackRelay.ts), which passes a call to the Stack's
// `/stack/v1/*` routes unchanged after checking who is asking. Each entry maps a client method to the Stack path the Stack admin page uses for the same
// method (`admin-ui/src/stackClient.ts`); no logic and no record here. A refusal becomes a `StackClientError` carrying the Stack's own sentence.
import type { StackClient, StackNotificationEvent, StackNotifierRecord } from "@maipai/ui/src/stack/StackClient";
import { StackClientError } from "@maipai/ui/src/stack/StackClient";
import { ApiError, requestJson } from "@/lib/api";

export const RELAY_BASE = "/api/stack/relay";
const send = (method: "POST" | "PUT" | "PATCH" | "DELETE", body?: unknown): RequestInit => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) });
const enc = encodeURIComponent;

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  try { return await requestJson<T>(`${RELAY_BASE}${path}`, { timeoutMs: 60_000, ...init }); }
  catch (error) {
    if (error instanceof ApiError) throw new StackClientError(error.message, error.code ?? null);
    throw error;
  }
}

/** The client parts the relay can serve, by the `StackClient` key a kit page reads. A page whose key is missing here is not drawn in Home (see `stackRelayScreens`). */
export const RELAY_CLIENT_PARTS: { [K in keyof StackClient]?: () => StackClient[K] } = {
  notifications: () => ({
    notifiers: () => call("/notify/notifiers"),
    add: (body) => call("/notify/notifiers", send("POST", body)),
    pause: (id) => call(`/notify/notifiers/${enc(id)}`, send("PATCH", { enabled: false })),
    resume: (id) => call(`/notify/notifiers/${enc(id)}`, send("PATCH", { enabled: true })),
    remove: (id) => call(`/notify/notifiers/${enc(id)}`, { method: "DELETE" }),
    test: async (id) => { const r = await call<{ ok: boolean; why: string | null }>(`/notify/notifiers/${enc(id)}/test`, send("POST")); return { ok: r.ok, why: r.why ?? "" }; },
    events: async () => ({ events: (await call<{ events: Array<Omit<StackNotificationEvent, "enabled"> & { on: boolean }> }>("/notify/catalog")).events.map(({ on, ...rest }) => ({ ...rest, enabled: on })) }),
    setEvent: async (id, enabled) => { await call("/settings", send("PUT", { [`stack.notify.event.${id.replace(/-/g, "_")}`]: enabled })); return { ok: true as const }; },
    // No `log` and no `inbox`: the sent log and the bell inbox are the Stack admin's own (the page hides those tabs in Home).
  }),
};

export type { StackNotifierRecord };

/** A `StackClient` for a relay screen: the generic parts it names, nothing else. */
export function createHomeRelayClient(parts: ReadonlyArray<keyof StackClient>): StackClient {
  const client: Record<string, unknown> = {};
  for (const key of parts) { const make = RELAY_CLIENT_PARTS[key]; if (make) client[key] = make(); }
  return client as unknown as StackClient;
}
