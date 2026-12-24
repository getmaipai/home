// BROWSER-TOOL-01a: Home's client for the Stack's browser HTTP API (POST /stack/v1/browser/sessions and its routes).
// One client per model run: it owns a single session, refuses live video hosts before any request, keeps a signed-in
// session on its owner's sign-in, spends the run's page, action and minute budgets, and closes the session once. Every
// request goes through the injected `http` seam, so tests record calls without a network; `stackBrowserHttp` is the
// production seam on top of `stackFetch` (Home's token on writes). Session ids are Home's to mint, never the model's.
import { randomBytes } from "node:crypto";
import { BROWSER_RELAY_TIMEOUT_MS } from "../timeouts";

/** The injected transport seam: one request to the Stack, answer read as JSON. Tests pass a fake that records every request. */
export type BrowserHttp = (req: { method: "GET" | "POST" | "DELETE"; path: string; body?: unknown }) => Promise<{ status: number; body: unknown }>;

/** Why a browser call stopped: the codes Home acts on. `status` is set only for a Stack refusal (`stack_refused`). */
export type BrowserAgentErrorCode =
  | "live_video_refused"
  | "not_your_sign_in"
  | "budget_pages"
  | "budget_actions"
  | "budget_time"
  | "no_session"
  | "allow_hosts_required"
  | "session_open"
  | "no_stack"
  | "stack_refused";

const ERROR_MESSAGES: Record<Exclude<BrowserAgentErrorCode, "stack_refused">, string> = {
  live_video_refused: "That address is a live video stream; open a normal web page instead.",
  not_your_sign_in: "That sign-in belongs to someone else in this home; ask them to open it.",
  budget_pages: "This task has opened enough pages; work from what you have or close the session.",
  budget_actions: "This task has taken enough actions; summarize what you have and close the session.",
  budget_time: "This browsing session has run out of time; close it and summarize what you have.",
  no_session: "No browser session is open; open one before using the browser.",
  allow_hosts_required: "A signed-in browsing session needs at least one allowed host; list the sites to allow.",
  session_open: "A browser session is already open; close it before opening another.",
  no_stack: "No engine is configured, so Home cannot start a browsing session.",
};

export class BrowserAgentError extends Error {
  code: BrowserAgentErrorCode;
  /** The HTTP status, set when the Stack itself refused (`stack_refused`); unset for Home-side refusals. */
  status?: number;
  constructor(code: BrowserAgentErrorCode, message: string, status?: number) {
    super(message);
    this.name = "BrowserAgentError";
    this.code = code;
    this.status = status;
  }
}

export interface BrowserAgentLimits { pages: number; actions: number; minutes: number }
export interface BrowserAgentUsage { pages: number; actions: number; elapsedMs: number }
export type BrowserProfileOwner = (profile: string) => string | null | undefined;

export interface BrowserAgentOptions {
  http: BrowserHttp;
  personId: string;
  profileOwner: BrowserProfileOwner;
  newId?: () => string;
  now?: () => number;
  limits?: Partial<BrowserAgentLimits>;
}

export interface BrowserActInput { action: string; ref?: string; text?: string }

/** The Stack's act body (ActBody): the model's one `text` field goes to `key` for press and `value` for select. */
function actBody(input: BrowserActInput): Record<string, unknown> {
  const { action, ref, text } = input;
  return { action, ...(ref === undefined ? {} : { ref }), ...(text === undefined ? {} : action === "press" ? { key: text } : action === "select" ? { value: text } : { text }) };
}

export interface BrowserAgent {
  open(opts?: { profile?: string; allowHosts?: string[] }): Promise<void>;
  goto(url: string): Promise<unknown>;
  snapshot(): Promise<unknown>;
  extract(): Promise<unknown>;
  act(input: BrowserActInput): Promise<unknown>;
  close(): Promise<void>;
  usage(): BrowserAgentUsage;
}

/** Hosts whose pages are live video streams rather than documents worth reading. Subdomains count too. */
const LIVE_VIDEO_HOSTS = new Set([
  "youtube.com", "youtu.be", "youtube-nocookie.com", "ytimg.com", "googlevideo.com", "youtubei.googleapis.com",
  "twitch.tv", "ttvnw.net", "jtvnw.net", "vimeo.com", "vimeocdn.com", "dailymotion.com", "dai.ly", "kick.com",
  "rumble.com", "bilibili.com", "tiktok.com",
]);
/** Instance networks: any host whose first labels start with these words (invidious.snopyta.org, pipedapi.kavin.rocks). */
const LIVE_VIDEO_LABEL = /^(invidious|piped)[a-z0-9-]*$/;

/** True when the url or host serves live video, so the browser should not open it. Unparsable input returns true (refuse). */
export function isLiveVideoHost(urlOrHost: string): boolean {
  const trimmed = String(urlOrHost ?? "").trim().toLowerCase();
  if (!trimmed) return true;
  let host = trimmed.includes("://") ? trimmed.split("://")[1]!.split("/")[0] : trimmed.split("/")[0];
  host = (host?.split("?")[0] ?? "").split(":")[0]!.replace(/\.$/, "");
  if (!host || ! /^[a-z0-9.-]+$/.test(host)) return true;
  const labels = host.split(".");
  if (labels.some((label) => LIVE_VIDEO_LABEL.test(label))) return true;
  return LIVE_VIDEO_HOSTS.has(host) || [...LIVE_VIDEO_HOSTS].some((h) => host.endsWith(`.${h}`));
}

const SESSION_ID_PATTERN = /^[a-z0-9][a-z0-9-]{5,39}$/;
const DEFAULT_LIMITS: BrowserAgentLimits = { pages: 10, actions: 20, minutes: 5 };
const newSessionId = (): string => `ba-${randomBytes(6).toString("hex")}`;

/** Home's fixed sentence for a code the Stack was not asked about (the Stack's own words only come with `stack_refused`). */
function errorMessage(code: Exclude<BrowserAgentErrorCode, "stack_refused">): string {
  return ERROR_MESSAGES[code];
}

export function createBrowserAgent(options: BrowserAgentOptions): BrowserAgent {
  const limits: BrowserAgentLimits = { ...DEFAULT_LIMITS, ...(options.limits ?? {}) };
  const newId = options.newId ?? newSessionId;
  const now = options.now ?? (() => Date.now());
  let sessionId: string | null = null;
  let openedAt = 0;
  let closed = false;
  let pages = 0;
  let actions = 0;

  const refuse = (code: Exclude<BrowserAgentErrorCode, "stack_refused">): BrowserAgentError => new BrowserAgentError(code, errorMessage(code));

  /** A non-2xx answer: the Stack's own `error` sentence when its body carries one, else the fixed sentence. */
  const stackRefusal = (res: { status: number; body: unknown }): BrowserAgentError => {
    const text = (res.body as { error?: unknown } | null)?.error;
    return new BrowserAgentError("stack_refused", typeof text === "string" && text ? text : "The engine refused the browsing request.", res.status);
  };

  /** The shared front door: the clock runs out before anything else is checked, and expiry closes the session once. */
  async function guard(): Promise<void> {
    if (sessionId && !closed && now() - openedAt > limits.minutes * 60_000) {
      await close().catch(() => undefined); // best effort; close clears the session, so the DELETE goes out once
      throw refuse("budget_time");
    }
    if (!sessionId || closed) throw refuse("no_session");
  }

  /** Reads and writes share the non-2xx mapping: the Stack's own sentence when it has one. */
  async function call(method: "GET" | "POST" | "DELETE", path: string, body?: unknown): Promise<{ status: number; body: unknown }> {
    const res = await options.http({ method, path, ...(body === undefined ? {} : { body }) });
    if (res.status < 200 || res.status >= 300) throw stackRefusal(res);
    return res;
  }

  async function open(opts: { profile?: string; allowHosts?: string[] } = {}): Promise<void> {
    if (sessionId && !closed) throw refuse("session_open");
    const profile = opts.profile;
    const allowHosts = opts.allowHosts ?? [];
    if (profile) {
      const owner = options.profileOwner(profile);
      if (owner !== options.personId) throw refuse("not_your_sign_in");
      if (allowHosts.length === 0) throw refuse("allow_hosts_required");
      for (const host of allowHosts) if (isLiveVideoHost(host)) throw refuse("live_video_refused");
    }
    const id = newId();
    if (!SESSION_ID_PATTERN.test(id)) throw new BrowserAgentError("stack_refused", "The generated session id is not usable.");
    const body: Record<string, unknown> = {
      id,
      driver: "agent",
      confirm: profile ? "all-actions" : "mutating",
      max_minutes: limits.minutes,
      max_actions: limits.actions,
      history: false,
    };
    if (profile) body.profile = profile;
    if (allowHosts.length > 0) body.allow_hosts = allowHosts;
    await call("POST", "/stack/v1/browser/sessions", body);
    sessionId = id;
    openedAt = now();
    closed = false;
  }

  async function goto(url: string): Promise<unknown> {
    await guard();
    let parsed: URL;
    try { parsed = new URL(url); } catch { throw refuse("live_video_refused"); }
    if (!["http:", "https:"].includes(parsed.protocol) || isLiveVideoHost(parsed.hostname)) throw refuse("live_video_refused");
    if (pages >= limits.pages) throw refuse("budget_pages");
    const res = await call("POST", `/stack/v1/browser/sessions/${sessionId}/goto`, { address: url });
    pages += 1;
    return res.body;
  }

  async function snapshot(): Promise<unknown> {
    await guard();
    return (await call("GET", `/stack/v1/browser/sessions/${sessionId}/snapshot`)).body;
  }

  async function extract(): Promise<unknown> {
    await guard();
    return (await call("GET", `/stack/v1/browser/sessions/${sessionId}/extract`)).body;
  }

  async function act(input: BrowserActInput): Promise<unknown> {
    await guard();
    if (actions >= limits.actions) throw refuse("budget_actions");
    const res = await options.http({ method: "POST", path: `/stack/v1/browser/sessions/${sessionId}/act`, body: actBody(input) });
    if (res.status < 200 || res.status >= 300) throw stackRefusal(res);
    actions += 1;
    if (res.status === 202) return { needsApproval: true };
    return res.body;
  }

  async function close(): Promise<void> {
    if (!sessionId || closed) return;
    closed = true;
    const id = sessionId;
    sessionId = null;
    try { await options.http({ method: "DELETE", path: `/stack/v1/browser/sessions/${id}` }); } catch { /* a Stack that will not answer still loses the session here */ }
  }

  function usage(): BrowserAgentUsage {
    return { pages, actions, elapsedMs: openedAt ? now() - openedAt : 0 };
  }

  return { open, goto, snapshot, extract, act, close, usage };
}

/** The production seam: the configured Stack over `stackFetch` (Home's token on writes), 20 s per call, JSON in and out.
 * The engine setting and `stackFetch` load on the first request, so a test that only builds an agent never reaches the database. */
export function stackBrowserHttp(): BrowserHttp {
  return async ({ method, path, body }) => {
    const { getStackUrl } = await import("@/lib/stackEngine");
    const base = getStackUrl();
    if (!base) throw new BrowserAgentError("no_stack", errorMessage("no_stack"));
    const { stackFetch } = await import("./stackFetch");
    const init: RequestInit = { method, signal: AbortSignal.timeout(BROWSER_RELAY_TIMEOUT_MS) };
    if (body !== undefined) {
      init.headers = { "content-type": "application/json" };
      init.body = JSON.stringify(body);
    }
    const res = await stackFetch(`${base.replace(/\/$/, "")}${path}`, init);
    const text = await res.text();
    let parsed: unknown = null;
    if (text) {
      try { parsed = JSON.parse(text); } catch { parsed = text; }
    }
    return { status: res.status, body: parsed };
  };
}
