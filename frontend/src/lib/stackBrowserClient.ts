// HOME-BROWSER-01: Home's `StackClient` for the shared Hosted browser page (`@maipai/ui` `StackBrowserPage`). Each call is one call to Home's
// forwarder (`/api/browser/stack/*`, backend/src/routes/browserStack.ts), which checks who is asking and passes the call to the Stack. The live
// picture and a person's input travel on one websocket to Home's relay (`/api/browser/stack/sessions/{id}/stream`), never to the Stack directly.
// No logic here: a refusal becomes a `StackClientError` carrying the Stack's own sentence so the page can show it as it is.
import { ApiError, requestJson } from "@/lib/api";
import { StackClientError } from "@maipai/ui/src/stack/StackClient";
import { decodeBrowserStreamMessage } from "@maipai/ui/src/stack/browserAudio";
import type { StackBrowserClient, StackBrowserSession, StackClient } from "@maipai/ui/src/stack/StackClient";
import { createHomeStackClient } from "@/lib/stackModelsClient";

export const BROWSER_BASE = "/api/browser/stack";
const send = (method: "POST" | "DELETE", body?: unknown): RequestInit => ({ method, ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) });
const part = (value: string) => encodeURIComponent(value);

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  try { return await requestJson<T>(`${BROWSER_BASE}${path}`, { timeoutMs: 60_000, ...init }); }
  catch (error) {
    if (error instanceof ApiError) throw new StackClientError(error.message, error.code ?? null);
    throw error;
  }
}

/** The relay's address for one session, on this page's own host (`ws` on http, `wss` on https). */
export function streamAddress(id: string, location: Pick<Location, "protocol" | "host"> = window.location): string {
  return `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}${BROWSER_BASE}/sessions/${part(id)}/stream`;
}

export function createHomeBrowserClient(): StackClient {
  const browser: StackBrowserClient = {
    // The page's picture numbers (never an address or page content): kept by Home for diagnosis, see backend/src/lib/browserTelemetry.ts. A failure is ignored.
    report: (sample) => { void call("/telemetry", send("POST", sample)).catch(() => undefined); },
    list: () => call("/sessions"),
    connections: () => call("/connections"),
    suggest: (id, text, profile) => call(`/sessions/${id === null ? "suggest" : `${part(id)}/suggest`}?q=${encodeURIComponent(text)}${id === null && profile ? `&profile=${encodeURIComponent(profile)}` : ""}`),
    create: (body) => call<StackBrowserSession>("/sessions", send("POST", body)),
    handoff: (id, reason) => call<StackBrowserSession>(`/sessions/${part(id)}/handoff`, send("POST", { reason })),
    resume: (id) => call<StackBrowserSession>(`/sessions/${part(id)}/resume`, send("POST", {})),
    answerHeld: async (id, approve) => { await call(`/sessions/${part(id)}/${approve ? "approve" : "refuse"}`, send("POST", {})); },
    close: async (id) => { await call(`/sessions/${part(id)}`, send("DELETE")); },
    openStream(id, onEvent, onClose) {
      const socket = new WebSocket(streamAddress(id));
      socket.binaryType = "arraybuffer";
      socket.onmessage = (message) => {
        const event = decodeBrowserStreamMessage(message.data as string | ArrayBuffer);
        if (event !== null) onEvent(event);
      };
      socket.onclose = onClose;
      return { send: (input) => { if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(input)); }, close: () => socket.close() };
    },
  };
  return { ...createHomeStackClient(), browser };
}
