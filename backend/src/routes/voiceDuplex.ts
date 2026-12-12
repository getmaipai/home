import { HTTPException } from "hono/http-exception";
import { upgradeWebSocket } from "hono/bun";
import { requireAuth } from "@/middleware/auth";
import { apiRouter } from "@/lib/openapi";
import { createDuplexSession, type DuplexDeps, type DuplexSession } from "@/lib/duplexSession";
import { makeDuplexDeps } from "@/lib/duplexDeps";
import { getHouseholdSettingValue } from "@/lib/settings";
import type { PersonRow } from "@/types";

export const voiceDuplexRoutes = apiRouter();

export const voiceDuplexConfig: {
  isEnabled: () => boolean;
  makeDeps: null | ((actor: PersonRow) => DuplexDeps);
} = {
  isEnabled: () => getHouseholdSettingValue("voice.duplex") === true,
  makeDeps: (actor: PersonRow) => makeDuplexDeps(actor),
};

const TICK_INTERVAL_MS = 20;

export function createDuplexSocket(
  deps: DuplexDeps,
  ws: { send(data: string | ArrayBuffer): void },
): { message(data: string | ArrayBuffer): void; tick(): void; close(): void } {
  let session: DuplexSession | null = null;
  let closed = false;

  const sendJson = (payload: unknown): void => {
    ws.send(JSON.stringify(payload));
  };

  const sendEvent = (event: unknown): void => {
    if (event instanceof Uint8Array) {
      ws.send(event.buffer.slice(event.byteOffset, event.byteOffset + event.byteLength) as ArrayBuffer);
      return;
    }
    sendJson(event);
  };

  const ensureSession = (): DuplexSession => {
    if (!session) {
      session = createDuplexSession(deps, sendEvent);
    }
    return session;
  };

  return {
    message(data) {
      if (closed) return;
      if (typeof data !== "string") {
        // Binary frames are raw PCM s16le, 16 kHz mono.
        ensureSession().audio(new Int16Array(data));
        return;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(data);
      } catch {
        // Bad JSON is ignored.
        return;
      }
      if (parsed === null || typeof parsed !== "object") return;
      const record = parsed as Record<string, unknown>;
      if (record.type === "hello") {
        // endpoint is any string; device may be absent. Nothing to do yet.
        return;
      }
      if (record.type === "played") {
        const generation = record.generation;
        const ms = record.ms;
        if (typeof generation !== "number" || typeof ms !== "number") return;
        ensureSession().played(generation, ms);
      }
    },
    tick() {
      if (closed) return;
      session?.tick();
    },
    close() {
      if (closed) return;
      closed = true;
      session?.close();
      session = null;
    },
  };
}

// WS handshake itself has no cookie-friendly way to fail with a JSON
// body, so auth is checked as a real precondition (requireAuth's own
// middleware, same as every other route) - a rejected upgrade never
// reaches the socket lifecycle below at all.
voiceDuplexRoutes.get(
  "/duplex",
  requireAuth,
  upgradeWebSocket((c) => {
    const makeDeps = voiceDuplexConfig.makeDeps;
    if (!voiceDuplexConfig.isEnabled() || !makeDeps) {
      throw new HTTPException(404, { message: "Voice duplex is not enabled." });
    }
    const deps = makeDeps(c.get("person") as PersonRow);
    let handle: ReturnType<typeof createDuplexSocket> | null = null;
    let timer: ReturnType<typeof setInterval> | null = null;
    return {
      onOpen(_e, ws) {
        handle = createDuplexSocket(deps, ws);
        timer = setInterval(() => handle?.tick(), TICK_INTERVAL_MS);
      },
      onMessage(evt, ws) {
        handle?.message(evt.data as string | ArrayBuffer);
      },
      onClose() {
        if (timer) clearInterval(timer);
        timer = null;
        handle?.close();
        handle = null;
      },
    };
  }),
);