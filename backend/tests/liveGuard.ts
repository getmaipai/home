// YT-GUARD-01 (RULES.md V1): no test reaches a live video service or a skip service. The preload installs this over fetch,
// sockets and child programs, so a mistake fails by name before anything leaves the computer. Mirrors the Stack's guard.
import http from "node:http";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";
import net from "node:net";
import tls from "node:tls";
import { isLiveVideoHost } from "../src/lib/liveVideoHosts";

const MORE_HOSTS = ["yewtu.be", "sponsor.ajay.app", "dearrow.ajay.app", "dearrow-thumb.ajay.app", "returnyoutubedislikeapi.com"];

export function isBlockedHost(host: string): boolean {
  const name = host.toLowerCase().replace(/\.$/, "");
  if (!/^[a-z0-9.-]+$/.test(name) || name.endsWith(".invalid")) return false;
  return isLiveVideoHost(name) || MORE_HOSTS.some((base) => name === base || name.endsWith(`.${base}`));
}

export class LiveServiceRequestBlocked extends Error {
  override readonly name = "LiveServiceRequestBlocked";
  constructor(readonly host: string) { super(`A test tried to reach a live video service (${host}). Use a hand-written fixture and a fake Stack.`); }
}

const URL_IN_TEXT = /https?:\/\/([^/\s"'`:?#]+)/gi;

/** Throws when a URL, a host name or a command-line word names a blocked service. */
export function assertNoLiveRequest(target: unknown): void {
  const text = target instanceof Request ? target.url : target instanceof URL ? target.href : typeof target === "string" ? target : null;
  if (text === null) return;
  const hosts = text.includes("://") ? [...text.matchAll(URL_IN_TEXT)].map((match) => match[1]!) : [text];
  const blocked = hosts.find(isBlockedHost);
  if (blocked) throw new LiveServiceRequestBlocked(blocked);
}

const hostOf = (args: unknown[]): unknown => {
  const [first, second] = args;
  if (first && typeof first === "object") return (first as { host?: string; hostname?: string }).host ?? (first as { hostname?: string }).hostname;
  return typeof second === "string" ? second : first;
};

export function installLiveGuard(): void {
  const fetchBefore = globalThis.fetch;
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
    try { assertNoLiveRequest(input); } catch (error) { return Promise.reject(error); }
    return fetchBefore(input as Request, init);
  }) as typeof fetch;
  for (const key of ["connect", "createConnection"] as const) {
    const original = (net as unknown as Record<string, (...args: unknown[]) => unknown>)[key]!;
    (net as unknown as Record<string, unknown>)[key] = function (this: unknown, ...args: unknown[]) {
      assertNoLiveRequest(hostOf(args));
      return original.apply(this, args);
    };
  }
  const guard = (holder: object, key: string, check: (args: unknown[]) => void) => {
    const target = holder as Record<string, (...args: unknown[]) => unknown>;
    const original = target[key]!;
    target[key] = function (this: unknown, ...args: unknown[]) { check(args); return original.apply(this, args); };
  };
  guard(tls, "connect", (args) => assertNoLiveRequest(hostOf(args)));
  for (const module of [http, https]) for (const key of ["request", "get"]) guard(module, key, ([first]) => {
    if (typeof first === "string" || first instanceof URL) assertNoLiveRequest(first);
    else assertNoLiveRequest((first as { host?: string; hostname?: string } | undefined)?.hostname ?? (first as { host?: string } | undefined)?.host);
  });
  // node:child_process runs through Bun.spawn and Bun.spawnSync, guarded below.
  const Socket = globalThis.WebSocket;
  globalThis.WebSocket = class extends Socket {
    constructor(url: string | URL, options?: string | string[]) { assertNoLiveRequest(String(url).replace(/^ws/, "http")); super(url, options); }
  } as typeof WebSocket;
  syncBuiltinESMExports();
  const bun = Bun as unknown as Record<"spawn" | "spawnSync" | "connect", (...args: unknown[]) => unknown>;
  const connect = bun.connect;
  bun.connect = (...args) => { assertNoLiveRequest(hostOf(args)); return connect(...args); };
  for (const key of ["spawn", "spawnSync"] as const) {
    const original = bun[key];
    bun[key] = (...args) => {
      const command = Array.isArray(args[0]) ? args[0] : (args[0] as { cmd?: unknown[] } | undefined)?.cmd ?? [];
      // Only web addresses are read in a command line: a bare word is a file or a flag, not a host.
      for (const word of command) if (typeof word === "string" && word.includes("://")) assertNoLiveRequest(word);
      return original(...args);
    };
  }
}
