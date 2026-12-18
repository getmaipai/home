// W3-F: the live terminal of a coding session, `/api/code/sessions/{id}/terminal`. Home holds no shell: it relays bytes between the person's page
// and the Stack's sandbox terminal socket, after the same admission the rest of Code uses. Keystrokes and output are never logged or stored.
import { eq } from "drizzle-orm";
import { getCookie } from "hono/cookie";
import { upgradeWebSocket } from "hono/bun";
import { db } from "@/db";
import { people } from "@/db/schema";
import { apiRouter } from "@/lib/openapi";
import { requireAuth } from "@/middleware/auth";
import { sessionKeyOf } from "@/lib/adultLock";
import { audienceBand } from "@/lib/audience";
import { getPersonSettingValue } from "@/lib/settings";
import { getStackUrl } from "@/lib/stackEngine";
import { homeViewToken, HOME_TOKEN_HEADER } from "@/lib/stack/homeViewToken";
import { inputKind, stackErrorReason, terminalRefusal, TerminalRelays, terminalUpstream } from "@/lib/codingTerminalRelay";
import { warmCodingSession } from "@/lib/codingTurns";
import { closeAgentWindow, openAgentWindow } from "@/lib/codingAgentWindow";
import type { PersonRow } from "@/types";

export const codingTerminalRoutes = apiRouter();
export const terminalRelays = new TerminalRelays();
/** How often an open terminal asks again whether its person may still hold it (Coding paused, access taken away, session deleted). */
export const RECHECK_MS = 5_000;

const refusalFor = (person: PersonRow, sessionId: string, origin: string | undefined, host: string | undefined, isDeviceToken: boolean) =>
  terminalRefusal({ person, sessionId, origin, host, isDeviceToken, minor: audienceBand(person) !== "adult", terminalOn: getPersonSettingValue(person, "coding.person.terminal") === true });

codingTerminalRoutes.get("/:id/terminal",
  requireAuth,
  async (c, next) => {
    const refusal = refusalFor(c.get("person") as PersonRow, c.req.param("id") ?? "", c.req.header("origin"), c.req.header("host"), !sessionKeyOf(getCookie(c, "session")));
    return refusal ? c.json({ error: refusal.error }, refusal.status) : next();
  },
  upgradeWebSocket((c) => {
    const sessionId = c.req.param("id") ?? "";
    const personId = (c.get("person") as PersonRow).id;
    const origin = c.req.header("origin"), host = c.req.header("host");
    // T5: the second window runs the agent's own interface; the same refusals apply as to the shell.
    const agent = c.req.query("window") === "agent";
    let upstream: WebSocket | null = null;
    let page: { close(code?: number, reason?: string): void; send(data: string | ArrayBuffer | Uint8Array): void } | null = null;
    let ended = false;
    let agentWindow: number | null = null;
    let recheck: ReturnType<typeof setInterval> | null = null;
    let release: () => void = () => undefined;
    // Keys typed before the Stack's side is open wait here, so the first characters are not lost.
    const early: (string | Uint8Array)[] = [];
    const end = (code: number, reason: string): void => {
      if (ended) return;
      ended = true;
      if (recheck) clearInterval(recheck);
      release();
      if (agentWindow !== null) void closeAgentWindow(sessionId, agentWindow);
      try { upstream?.close(); } catch { /* already gone */ }
      try { page?.close(code, reason); } catch { /* already gone */ }
    };
    const stillAllowed = (): boolean => {
      const person = db.select().from(people).where(eq(people.id, personId)).get();
      return !!person && !refusalFor(person, sessionId, origin, host, false);
    };
    return {
      async onOpen(_event, ws) {
        page = ws as never;
        release = terminalRelays.add(sessionId, personId, () => end(1000, "replaced"));
        recheck = setInterval(() => { if (!stillAllowed()) end(1008, "not_allowed"); }, RECHECK_MS);
        // A session that has not run a turn yet has no sandbox machine to attach to: start it first (the same start a turn uses).
        const person = db.select().from(people).where(eq(people.id, personId)).get();
        if (!person || !(await warmCodingSession(person, sessionId))) { end(1011, "no_sandbox"); return; }
        if (ended) return;
        if (agent) {
          const opened = await openAgentWindow(person, sessionId);
          if (typeof opened !== "number") { end(1011, opened); return; }
          if (ended) { void closeAgentWindow(sessionId, opened); return; }
          agentWindow = opened;
        }
        const base = getStackUrl();
        const token = await homeViewToken().catch(() => null);
        if (ended) return;
        if (!base || !token) { end(1011, "no_stack"); return; }
        try {
          upstream = new WebSocket(`${terminalUpstream(base, sessionId)}${agent ? "?window=agent" : ""}`, { headers: { [HOME_TOKEN_HEADER]: token } } as never);
        } catch { end(1011, "unreachable"); return; }
        upstream.binaryType = "arraybuffer";
        upstream.onopen = () => { for (const frame of early.splice(0)) upstream?.send(frame); };
        upstream.onmessage = (message) => {
          if (ended) return;
          // The Stack's refusal is a JSON frame meant for Home, not for the screen: the page gets the close code and its own words.
          if (typeof message.data === "string" && message.data.startsWith('{"t":"error"')) { end(1011, stackErrorReason(message.data)); return; }
          page?.send(message.data as string | ArrayBuffer);
        };
        upstream.onclose = () => end(1000, "closed");
        upstream.onerror = () => end(1011, "unreachable");
      },
      onMessage(event) {
        if (ended) return;
        const data = event.data;
        const frame = typeof data === "string" ? data : data instanceof ArrayBuffer ? new Uint8Array(data) : null;
        if (frame === null) return end(1003, "bad_frame");
        const kind = inputKind(frame);
        if (kind === "too_big") return end(1009, "too_big");
        if (kind === "bad") return end(1003, "bad_frame");
        if (upstream?.readyState === WebSocket.OPEN) upstream.send(frame);
        else if (early.length < 64) early.push(frame);
      },
      onClose() { end(1000, "closed"); },
    };
  }),
);
