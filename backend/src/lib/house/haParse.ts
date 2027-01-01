// SHB-08 (docs/design/smart-home-bots-and-cameras-2026-12-31.md, section 2, "Loose names").
// Asks Home Assistant to match a sentence against its own intent matcher, without acting on anything.
import { houseLanFetch } from "./connection";

export type ParseSocket = {
  addEventListener(type: string, listener: (event: { data?: unknown }) => void): void;
  send(data: string): void;
  close(): void;
};

/** `why` is a fixed code for the diagnostics trace (SHB-20); it never holds an address, a name or a word. */
/** `detail` (SHB-29) is for the diagnostics trace only: fixed codes and counts from Home Assistant's answer, never a name or a word. */
export type ParseResult = { ok: true; intent: string | null; matched: string[]; detail?: string } | { ok: false; why?: string };

const DEFAULT_TIMEOUT_MS = 3000;

/** One short-lived websocket per call: auth, run the match-only debug command, resolve once, close. */
export function parseSentenceWithHomeAssistant(
  sentence: string,
  deps?: { config?: { baseUrl: string; accessToken: string } | null; socket?: (url: string) => ParseSocket; timeoutMs?: number },
): Promise<ParseResult> {
  let config: { baseUrl: string; accessToken: string } | null;
  if (deps && "config" in deps) {
    config = deps.config ?? null;
  } else {
    // SHB-20: the same connection the House page and the house tool use (one definition), not a second read of the settings keys.
    // The address is checked as a home-network one there; the access token is never sent anywhere else.
    const connection = houseLanFetch();
    if (!connection.ok) return Promise.resolve({ ok: false, why: `connection_${connection.reason}` });
    config = { baseUrl: `http://${connection.host}:${connection.port}`, accessToken: connection.token };
  }
  if (!config) return Promise.resolve({ ok: false, why: "no_connection" });

  const wsBase = config.baseUrl.replace(/^http/, "ws").replace(/\/+$/, "");
  const url = `${wsBase}/api/websocket`;
  const makeSocket = deps?.socket ?? ((value: string) => new WebSocket(value) as unknown as ParseSocket);
  const timeoutMs = deps?.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  return new Promise<ParseResult>((resolvePromise) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let socket: ParseSocket;
    let pending: { ok: true; intent: string | null; matched: string[]; detail: string } | null = null;

    const finish = (given: ParseResult) => {
      if (settled) return;
      settled = true;
      // SHB-31: a timeout or a closed socket while the exposed count is pending still returns the match answer already in hand.
      const result: ParseResult = !given.ok && pending ? { ...pending, detail: `${pending.detail}_exposed=unknown` } : given;
      if (timer !== undefined) clearTimeout(timer);
      try {
        socket?.close();
      } catch {
        // closing twice or a dead socket is fine here
      }
      resolvePromise(result);
    };

    try {
      socket = makeSocket(url);
    } catch {
      finish({ ok: false, why: "socket_open_failed" });
      return;
    }

    timer = setTimeout(() => finish({ ok: false, why: "timeout" }), timeoutMs);

    socket.addEventListener("error", () => finish({ ok: false, why: "socket_error" }));
    socket.addEventListener("close", () => finish({ ok: false, why: "socket_closed" }));
    socket.addEventListener("message", (event) => {
      if (typeof event.data !== "string") return;
      let frame: Record<string, unknown>;
      try {
        frame = JSON.parse(event.data) as Record<string, unknown>;
      } catch {
        return;
      }
      if (frame.type === "auth_required") {
        socket.send(JSON.stringify({ type: "auth", access_token: config!.accessToken }));
        return;
      }
      if (frame.type === "auth_ok") {
        socket.send(JSON.stringify({ id: 1, type: "conversation/agent/homeassistant/debug", sentences: [sentence] }));
        return;
      }
      if (frame.type === "auth_invalid") {
        finish({ ok: false, why: "auth_invalid" });
        return;
      }
      if (frame.type === "result" && frame.id === 1) {
        if (frame.success !== true) {
          finish({ ok: false, why: "command_refused" });
          return;
        }
        const result = frame.result as { results?: Array<Record<string, unknown> | null> } | undefined;
        const first = result?.results?.[0] ?? null;
        if (!first) {
          finish({ ok: true, intent: null, matched: [] });
          return;
        }
        const intentName = (first.intent as { name?: unknown } | undefined)?.name;
        const targets = (first.targets ?? {}) as Record<string, { matched?: unknown }>;
        const matched = Object.entries(targets).filter(([, value]) => value?.matched === true).map(([id]) => id);
        // SHB-29: why Home Assistant matched nothing. `match` false with an unmatched name or area means Home Assistant does not know
        // that name (for example the device is not exposed to its voice assistant). Slot KEYS only, never their values.
        const keys = (value: unknown): string => (value && typeof value === "object" ? Object.keys(value as object).filter((key) => /^[a-z_]{1,16}$/.test(key)).sort().slice(0, 6).join("+") : "") || "none";
        const detail = `ha_match=${first.match === true ? "yes" : first.match === false ? "no" : "unset"}_targets=${Object.keys(targets).length}_slots=${keys(first.slots)}_unmatched=${keys(first.unmatched_slots)}`;
        const answer = { ok: true as const, intent: typeof intentName === "string" ? intentName : null, matched };
        if (matched.length > 0) {
          finish({ ...answer, detail });
          return;
        }
        // SHB-31: Home Assistant's matcher only returns devices that are exposed to its own voice assistant (its code passes
        // assistant="conversation"). When nothing matched, ask how many devices are exposed, so the trace can tell "none are exposed"
        // from "this name is unknown". A count only, never an id or a name.
        pending = { ...answer, detail };
        socket.send(JSON.stringify({ id: 2, type: "homeassistant/expose_entity/list" }));
        return;
      }
      if (frame.type === "result" && frame.id === 2 && pending) {
        const exposed = (frame.result as { exposed_entities?: unknown } | undefined)?.exposed_entities;
        const count = frame.success === true && exposed && typeof exposed === "object"
          ? String(Object.values(exposed as Record<string, { conversation?: unknown }>).filter((entry) => entry?.conversation === true).length)
          : "unknown";
        finish({ ...pending, detail: `${pending.detail}_exposed=${count}` });
      }
    });
  });
}
