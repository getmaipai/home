// P2-T3 gap D: sign in to an outside agent (Codex) for ONE person on a headless hub, from a phone. The program's own device sign-in runs
// inside that person's private config home. Home shows only the link and the one-time code the program prints for the person to type at the
// provider, and polls the program's own state. Home never reads, logs, stores or passes along a token, an authorization code or the login
// file: the program's output is scanned in memory for the link and the display code, the rest is dropped, and nothing here writes a log
// line, a row or an event. One attempt at a time per person and program; an unfinished attempt ends after LIFE_MS.
// Claude Code's login needs a code pasted back into the program, and Home must not carry that code, so it is not offered here: the person
// signs in with the program in a terminal on the hub (state `terminal_required`).
import { disconnectPersonLogin, personAgentEnv } from "@/lib/codingPersonHome";
import { forgetLoginState, loginReadyFor, type LoginAgent } from "@/lib/codingAccounts";
import { allowOwnOutsideWorker } from "@/lib/codingOutsideAdmin";
import { resumeAfterReconnect } from "@/lib/codingReconnect";
import { codingProgramPath } from "@/lib/codingAgentInstall";

const ARGS: Partial<Record<LoginAgent, string[]>> = { codex: ["codex", "login", "--device-auth"] };
let WAIT_MS = 15_000; let LIFE_MS = 10 * 60_000;
export function __setLoginTimingForTests(t: { waitMs?: number; lifeMs?: number } | null): void { WAIT_MS = t?.waitMs ?? 15_000; LIFE_MS = t?.lifeMs ?? 10 * 60_000; }
export type Spawner = (cmd: string[], env: Record<string, string>) => { stdout: ReadableStream<Uint8Array> | null; stderr: ReadableStream<Uint8Array> | null; kill(): void; exited: Promise<number> };
const realSpawner: Spawner = (cmd, env) => Bun.spawn(cmd, { env, stdin: "ignore", stdout: "pipe", stderr: "pipe" }) as never;
let spawner: Spawner = realSpawner; let stubbed = false;

export type ConnectState = "idle" | "starting" | "waiting" | "signed_in" | "failed" | "timed_out" | "cancelled" | "terminal_required";
export type ConnectView = { state: ConnectState; url: string | null; code: string | null; expires_at: string | null; message: string | null; command: string | null };
type Attempt = { refused?: boolean; endedAt?: number; proc: { kill(): void }; state: ConnectState; url: string | null; code: string | null; expiresAt: number; message: string | null; seen: Promise<void> };
const attempts = new Map<string, Attempt>();
const key = (personId: string, agent: LoginAgent): string => `${personId}:${agent}`;
export function __setLoginSpawnerForTests(s: Spawner | null): void {
  spawner = s ?? realSpawner; stubbed = s !== null;
  for (const a of attempts.values()) a.proc.kill();
  attempts.clear();
}

// A link or code counts as whole only once whitespace follows it (a chunk may end mid-link); `LOOSE` also accepts one at the very end of the output.
const URL_DONE = /https:\/\/[^\s"'<>)]+(?=\s)/; const CODE_DONE = /\b[A-Z0-9]{4,5}-[A-Z0-9]{4,5}(?=\s)/;
const URL_LOOSE = /https:\/\/[^\s"'<>)]+/; const CODE_LOOSE = /\b[A-Z0-9]{4,5}-[A-Z0-9]{4,5}\b/;
/** The program's own words when the provider has device code sign-in switched off for the account. Only a yes or no is kept; the text is dropped. */
const DEVICE_OFF = /device[ -]code (?:login|log-in|sign[ -]?in|auth\w*)[^.\n]{0,40}(?:not enabled|disabled|turned off|not allowed)|enable device[ -]code/i;
const M = {
  notInstalled: "That program is not installed on this home yet. Ask an admin to install the coding component with the Stack, then try again.",
  noLink: "The sign-in did not start. Check the internet connection on this home, then tap Connect again.",
  timedOut: "The sign-in was not finished in time. Tap Connect to get a new link, then finish it within 10 minutes.",
  failed: "The sign-in did not finish. Tap Connect to try again, and make sure you approve it on the page the link opens.",
  // Measured 2026-12-26 with a real ChatGPT account: the provider turns a device code down until the person switches the feature on in their own security settings.
  deviceHint: "If ChatGPT says device code sign-in is turned off, open ChatGPT, go to Settings, then Security, turn on device code sign-in for Codex, then tap Connect again for a new code.",
  deviceOff: "ChatGPT turned the code down because device code sign-in is turned off for this account. Open ChatGPT, go to Settings, then Security, turn on device code sign-in for Codex, then tap Connect again.",
  terminal: "This program signs in with a code you paste back, which Home does not carry. Run the command below in a terminal on this home, finish the sign-in there, then tap Check.",
};
/** Claude Code: nothing is spawned. The exact command for this person's own folders only; the program's authorize link is never seen by Home.
 *  It sets the same two folders the launch and Home's own check set (the person's home and config home), so the sign-in lands where both look.
 *  Proven with a real sign-in on 2026-12-26: made with both set, Home's check reads it as signed in. */
const shellQuote = (value: string): string => `'${value.replace(/'/g, "'\\''")}'`;
const terminalView = (personId: string): ConnectView => { const env = personAgentEnv(personId); return { ...IDLE, state: "terminal_required", message: M.terminal, command: `HOME=${shellQuote(env.HOME!)} CLAUDE_CONFIG_DIR=${shellQuote(env.CLAUDE_CONFIG_DIR!)} claude auth login` }; };
const view = (a: Attempt): ConnectView => ({
  state: a.state,
  url: a.state === "waiting" ? a.url : null, code: a.state === "waiting" ? a.code : null,
  expires_at: a.state === "waiting" || a.state === "starting" ? new Date(a.expiresAt).toISOString() : null,
  message: a.state === "waiting" ? M.deviceHint : a.message, command: null,
});
const IDLE: ConnectView = { state: "idle", url: null, code: null, expires_at: null, message: null, command: null };
const active = (a: Attempt | undefined): a is Attempt => !!a && (a.state === "starting" || a.state === "waiting");

export async function startConnect(personId: string, agent: LoginAgent): Promise<ConnectView> {
  const args = ARGS[agent];
  if (!args) return terminalView(personId);
  const k = key(personId, agent);
  const existing = attempts.get(k);
  if (active(existing)) { await existing.seen; return view(existing); }
  const bin = stubbed ? args[0]! : codingProgramPath(args[0]!, { path: [process.env.PATH ?? "", `${process.env.HOME ?? ""}/.local/bin`, "/opt/homebrew/bin", "/usr/local/bin"].join(":") });
  if (!bin) return { ...IDLE, state: "failed", message: M.notInstalled };
  const env = { PATH: process.env.PATH ?? "", NO_COLOR: "1", BROWSER: "/usr/bin/true", ...personAgentEnv(personId) };
  let proc: ReturnType<Spawner>;
  try { proc = spawner([bin, ...args.slice(1)], env); } catch { return { ...IDLE, state: "failed", message: M.notInstalled }; }
  const a: Attempt = { proc, state: "starting", url: null, code: null, expiresAt: Date.now() + LIFE_MS, message: null, seen: Promise.resolve() };
  attempts.set(k, a);
  const finish = (state: ConnectState, message: string | null): void => { if (active(a)) { a.endedAt = Date.now(); a.state = state; a.message = message; a.url = null; a.code = null; } };
  const timer = setTimeout(() => { if (active(a)) { finish("timed_out", M.timedOut); proc.kill(); } }, LIFE_MS);
  let linkSeen: () => void = () => undefined;
  a.seen = new Promise<void>((r) => { const w = setTimeout(r, WAIT_MS); linkSeen = () => { clearTimeout(w); r(); }; });
  // The program may quit before its last words were read: wait a moment for the output to end, so a refusal it printed is not missed.
  let drained: () => void = () => undefined; const outputEnded = new Promise<void>((r) => { drained = r; });
  void proc.exited.then(async (exit) => {
    clearTimeout(timer);
    await Promise.race([outputEnded, new Promise((r) => setTimeout(r, 500))]);
    linkSeen();
    if (!active(a)) return;
    const ready = exit === 0 ? await loginReadyFor(personId, agent).catch(() => false) : false;
    if (!active(a)) return;
    if (ready) { if (agent === "codex") allowOwnOutsideWorker(personId, "codex"); finish("signed_in", null); void resumeAfterReconnect(personId, agent).catch(() => undefined); } else finish("failed", a.refused ? M.deviceOff : M.failed);
  }, () => { clearTimeout(timer); linkSeen(); finish("failed", M.failed); });
  // Only the link and the display code are kept; the output is held in memory just until both are whole, then dropped.
  let tail = "";
  const settle = (loose: boolean): void => {
    if (a.state !== "starting") return;
    a.url = tail.match(loose ? URL_LOOSE : URL_DONE)?.[0] ?? null; a.code = tail.match(loose ? CODE_LOOSE : CODE_DONE)?.[0] ?? null;
    if (a.url && a.code) { a.state = "waiting"; tail = ""; linkSeen(); }
  };
  let open = 0;
  for (const s of [proc.stdout, proc.stderr]) {
    if (!s) continue;
    open++;
    void (async () => {
      const r = s.getReader(); const dec = new TextDecoder();
      try {
        for (;;) {
          const { value, done } = await r.read();
          if (done) break;
          // The program colors its output even with NO_COLOR, so the color codes are taken out before anything is read.
          const text = dec.decode(value).replace(/\x1b\[[0-9;]*m/g, "");
          if (DEVICE_OFF.test(text)) a.refused = true;
          if (a.state !== "starting") continue;
          tail = (tail + text).slice(-2000); settle(false);
        }
      } catch { /* a closed stream ends the read */ }
      if (--open === 0) { drained(); settle(true); if (a.state === "starting") { a.url = null; a.code = null; } }
    })();
  }
  if (open === 0) drained();
  await a.seen;
  if (a.state === "starting") {
    settle(true);
    if (a.state === "starting") { if (a.url || a.code) a.state = "waiting"; else { finish("failed", a.refused ? M.deviceOff : M.noLink); proc.kill(); } }
  }
  return view(a);
}

/** Where this person's sign-in attempt stands. Never probes the login by itself. */
export function connectState(personId: string, agent: LoginAgent): ConnectView {
  if (!ARGS[agent]) return terminalView(personId);
  const a = attempts.get(key(personId, agent));
  if (a?.endedAt && Date.now() - a.endedAt > 10 * 60_000) { attempts.delete(key(personId, agent)); return IDLE; }
  return a ? view(a) : IDLE;
}

/** Ends an unfinished attempt (the person closed the screen). The program is stopped; nothing else is touched. */
export function cancelConnect(personId: string, agent: LoginAgent): ConnectView {
  const a = attempts.get(key(personId, agent));
  if (active(a)) { a.endedAt = Date.now(); a.state = "cancelled"; a.url = null; a.code = null; a.message = null; a.proc.kill(); }
  return connectState(personId, agent);
}

export function disconnect(personId: string, agent: LoginAgent): void {
  const a = attempts.get(key(personId, agent)); a?.proc.kill(); attempts.delete(key(personId, agent));
  disconnectPersonLogin(personId, agent); forgetLoginState(personId, agent);
}
