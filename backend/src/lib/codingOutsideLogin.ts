// P2-T3: connect and disconnect an outside agent for one person. The program's own sign-in runs inside that person's config home;
// Home shows the link or code it prints and types no credential. Disconnect removes only that person's folder for that program.
import { disconnectPersonLogin, personAgentEnv } from "@/lib/codingPersonHome";
import { forgetLoginState, type LoginAgent } from "@/lib/codingAccounts";
import { codingProgramPath, type CodingProgram } from "@/lib/codingAgentInstall";

const ARGS: Record<LoginAgent, string[]> = { claude_code: ["claude", "auth", "login"], codex: ["codex", "login", "--device-auth"] };
const WAIT_MS = 15_000; const LIFE_MS = 15 * 60_000;
export type Spawner = (cmd: string[], env: Record<string, string>) => { stdout: ReadableStream<Uint8Array> | null; stderr: ReadableStream<Uint8Array> | null; kill(): void; exited: Promise<number> };
let spawner: Spawner = (cmd, env) => Bun.spawn(cmd, { env, stdin: "ignore", stdout: "pipe", stderr: "pipe" }) as never;
export function __setLoginSpawnerForTests(s: Spawner | null): void { spawner = s ?? ((cmd, env) => Bun.spawn(cmd, { env, stdin: "ignore", stdout: "pipe", stderr: "pipe" }) as never); running.clear(); }
const running = new Map<string, { kill(): void }>();
const key = (personId: string, agent: LoginAgent): string => `${personId}:${agent}`;

export type ConnectStart = { ok: true; url: string | null; code: string | null } | { ok: false; message: string };
const URL_RE = /https:\/\/[^\s"'<>)]+/; const CODE_RE = /\b[A-Z0-9]{4,5}-[A-Z0-9]{4,5}\b/;

export async function startConnect(personId: string, agent: LoginAgent): Promise<ConnectStart> {
  running.get(key(personId, agent))?.kill();
  const bin = codingProgramPath(ARGS[agent][0] as CodingProgram, { path: [process.env.PATH ?? "", `${process.env.HOME ?? ""}/.local/bin`, "/opt/homebrew/bin", "/usr/local/bin"].join(":") });
  if (!bin) return { ok: false, message: "That program is part of the coding component, which is not installed on this home yet. Ask an admin to install the coding component with the Stack." };
  const env = { PATH: process.env.PATH ?? "", NO_COLOR: "1", BROWSER: "/usr/bin/true", ...personAgentEnv(personId) };
  const proc = spawner([bin, ...ARGS[agent].slice(1)], env);
  running.set(key(personId, agent), proc);
  const timer = setTimeout(() => proc.kill(), LIFE_MS);
  void proc.exited.then(() => { clearTimeout(timer); if (running.get(key(personId, agent)) === proc) running.delete(key(personId, agent)); forgetLoginState(personId, agent); });
  let seen = ""; let url: string | null = null; let code: string | null = null;
  const reads = [proc.stdout, proc.stderr].filter((s): s is ReadableStream<Uint8Array> => !!s).map(async (s) => {
    const r = s.getReader(); const dec = new TextDecoder();
    for (;;) { const { value, done } = await r.read(); if (done) return; seen = (seen + dec.decode(value)).slice(-4000); url = url ?? seen.match(URL_RE)?.[0] ?? null; code = code ?? seen.match(CODE_RE)?.[0] ?? null; }
  });
  void reads;
  const until = Date.now() + WAIT_MS;
  while (Date.now() < until && !url) await new Promise((r) => setTimeout(r, 100));
  if (!url && !code) { proc.kill(); return { ok: false, message: "The sign-in did not start. Try again in a moment." }; }
  return { ok: true, url, code };
}

export function disconnect(personId: string, agent: LoginAgent): void {
  running.get(key(personId, agent))?.kill(); running.delete(key(personId, agent));
  disconnectPersonLogin(personId, agent); forgetLoginState(personId, agent);
}
