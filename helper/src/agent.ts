// The pinned agent in server mode (docs/plans/computer-grants-2026-12-16.md, per-command cards). It listens on one loopback port that only this helper
// uses, with a password made for the run; every permission it asks for is put to the person, and it is told `once` or `reject`, never `always`.
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";

/** Silence is a no. */
export const ASK_TIMEOUT_MS = 10 * 60_000;
export interface Ask { ask_id: string; permission: string; command?: string; path?: string }

/** A folder that brings its own agent settings could allow itself anything, so no session starts in it. */
export const hasAgentConfig = (folder: string): boolean => ["opencode.json", "opencode.jsonc", ".opencode"].some((name) => existsSync(join(folder, name)));

/** The hub's config, rebuilt from the keys a model needs. Permissions are this helper's alone: a hub cannot allow anything (threat G2). Every one
 * asks; reaching the web is refused. Providers point at the helper's loopback door. */
export function serverConfig(config: string, port: number): string {
  const hub = JSON.parse(config) as { model?: unknown; small_model?: unknown; enabled_providers?: unknown; provider?: Record<string, { options?: { baseURL?: string } }>; agent?: { build?: { prompt?: unknown } } };
  const provider = hub.provider ?? {};
  for (const one of Object.values(provider)) if (one.options?.baseURL) one.options.baseURL = `http://127.0.0.1:${port}${new URL(one.options.baseURL).pathname}`;
  const prompt = typeof hub.agent?.build?.prompt === "string" ? hub.agent.build.prompt : undefined;
  return JSON.stringify({
    autoupdate: false, share: "disabled", model: hub.model, small_model: hub.small_model, enabled_providers: hub.enabled_providers, provider,
    agent: { title: { disable: true }, ...(prompt ? { build: { prompt } } : {}) },
    permission: { "*": "ask", webfetch: "deny", websearch: "deny" },
  });
}

export function freePort(): number {
  const probe = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const { port } = probe;
  probe.stop(true);
  return port;
}
export const serverPassword = (): string => randomBytes(24).toString("base64url");

export interface Drive {
  port: number; password: string; message: string; continued: boolean; exited: Promise<number>;
  emit(line: string): void;
  /** Resolves true for yes. Anything else, a throw or ten minutes of silence is a no. */
  ask(ask: Ask): Promise<boolean>;
  askTimeoutMs?: number;
}

interface Part { id: string; type: string; messageID: string; time?: { end?: number }; state?: { status?: string } }
interface Permission { id: string; sessionID: string; permission: string; patterns?: string[]; metadata?: { command?: unknown; filepath?: unknown } }

/** One message to the agent, until it is idle again. Returns 0 when it finished, else the reason it did not (the agent's exit code, or 1). */
export async function drive(input: Drive): Promise<number> {
  const base = `http://127.0.0.1:${input.port}`;
  const headers = { authorization: `Basic ${Buffer.from(`opencode:${input.password}`).toString("base64")}`, "content-type": "application/json" };
  let dead: number | null = null;
  void input.exited.then((code) => { dead = code; });
  const api = async (path: string, body?: unknown): Promise<Response> => {
    const res = await fetch(base + path, { headers, ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }), redirect: "error" });
    if (!res.ok) throw new Error(`agent_http_${res.status}`);
    return res;
  };
  for (let i = 0; ; i++) {
    if (dead !== null) return dead || 1;
    if (await api("/session").then(() => true, () => false)) break;
    if (i > 300) return 1;
    await Bun.sleep(100);
  }
  const stop = new AbortController();
  void input.exited.then(() => stop.abort());
  try {
    const events = await fetch(`${base}/event`, { headers, signal: stop.signal });
    let id: string | undefined;
    if (input.continued) id = ((await (await api("/session")).json()) as { id: string; time?: { updated?: number } }[]).sort((a, b) => (b.time?.updated ?? 0) - (a.time?.updated ?? 0))[0]?.id;
    id ??= ((await (await api("/session", {})).json()) as { id: string }).id;
    const model = { providerID: "maipai", modelID: "coding" };
    await api(`/session/${id}/prompt_async`, { model, parts: [{ type: "text", text: input.message }] });
    const said = new Set<string>();
    const decoder = new TextDecoder();
    let buffer = "", failed = false;
    for await (const chunk of events.body!) {
      buffer += decoder.decode(chunk as Uint8Array, { stream: true });
      let at: number;
      while ((at = buffer.indexOf("\n\n")) >= 0) {
        const data = buffer.slice(0, at).replace(/^data: ?/, "");
        buffer = buffer.slice(at + 2);
        let event: { type?: string; properties?: Record<string, unknown> };
        try { event = JSON.parse(data); } catch { continue; }
        const about = event.properties ?? {};
        if (event.type === "permission.asked") void answer(about as unknown as Permission);
        else if (event.type === "question.asked") void api(`/question/${String(about.id)}/reject`, {}).catch(() => {});
        else if (event.type === "message.part.updated") report(about.part as Part);
        else if (event.type === "session.error" && about.sessionID === id) failed = true;
        else if (event.type === "session.idle" && about.sessionID === id) return failed ? 1 : 0;
      }
    }
    return dead || 1;

    /** The same lines `opencode run --format json` prints, which is what the hub reads. */
    function report(part: Part): void {
      const done = part.type === "tool" ? ["completed", "error"].includes(part.state?.status ?? "") : part.type === "text" ? !!part.time?.end : part.type === "step-finish";
      if (!done || said.has(part.id)) return;
      said.add(part.id);
      input.emit(JSON.stringify({ type: part.type === "tool" ? "tool_use" : part.type === "text" ? "text" : "step_finish", part }));
    }
    async function answer(permission: Permission): Promise<void> {
      const command = typeof permission.metadata?.command === "string" ? permission.metadata.command : undefined;
      const path = typeof permission.metadata?.filepath === "string" ? permission.metadata.filepath : undefined;
      const rest = (permission.patterns ?? []).join(" ");
      const ask: Ask = { ask_id: permission.id, permission: permission.permission, ...(permission.permission === "bash" ? { command: command ?? rest } : { path: path ?? rest }) };
      let timer: ReturnType<typeof setTimeout> | undefined;
      const silence = new Promise<boolean>((no) => { timer = setTimeout(() => no(false), input.askTimeoutMs ?? ASK_TIMEOUT_MS); });
      const yes = await Promise.race([input.ask(ask), silence]).catch(() => false);
      clearTimeout(timer);
      await api(`/permission/${permission.id}/reply`, { reply: yes === true ? "once" : "reject" }).catch(() => {});
    }
  } catch {
    return dead || 1;
  } finally {
    stop.abort();
  }
}
