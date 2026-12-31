// SHB-08 (docs/design/smart-home-bots-and-cameras-2026-12-31.md, section 2, "Loose names").
// Asks Home Assistant to match a sentence against its own intent matcher, without acting on anything.
import { getHouseholdSettingValue } from "@/lib/settings";
import { isLanHomeAssistantUrl } from "@/lib/integrations/homeAssistant";

export type ParseSocket = {
  addEventListener(type: string, listener: (event: { data?: unknown }) => void): void;
  send(data: string): void;
  close(): void;
};

export type ParseResult = { ok: true; intent: string | null; matched: string[] } | { ok: false };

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
    const baseUrl = getHouseholdSettingValue("home.base_url");
    const accessToken = getHouseholdSettingValue("home.access_token");
    // The stored address must be on the home network: the access token is never sent anywhere else.
    config = typeof baseUrl === "string" && typeof accessToken === "string" && baseUrl && accessToken && isLanHomeAssistantUrl(baseUrl) ? { baseUrl, accessToken } : null;
  }
  if (!config) return Promise.resolve({ ok: false });

  const wsBase = config.baseUrl.replace(/^http/, "ws").replace(/\/+$/, "");
  const url = `${wsBase}/api/websocket`;
  const makeSocket = deps?.socket ?? ((value: string) => new WebSocket(value) as unknown as ParseSocket);
  const timeoutMs = deps?.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  return new Promise<ParseResult>((resolvePromise) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let socket: ParseSocket;

    const finish = (result: ParseResult) => {
      if (settled) return;
      settled = true;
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
      finish({ ok: false });
      return;
    }

    timer = setTimeout(() => finish({ ok: false }), timeoutMs);

    socket.addEventListener("error", () => finish({ ok: false }));
    socket.addEventListener("close", () => finish({ ok: false }));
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
        finish({ ok: false });
        return;
      }
      if (frame.type === "result" && frame.id === 1) {
        if (frame.success !== true) {
          finish({ ok: false });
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
        finish({ ok: true, intent: typeof intentName === "string" ? intentName : null, matched });
      }
    });
  });
}
