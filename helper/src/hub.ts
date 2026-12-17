// Everything that talks to the hub. It dials out only, over HTTPS pinned to the household certificate saved at pairing (threat P6).
// Plain http is accepted for this computer itself and nowhere else. The helper opens no port another computer can reach.
import { X509Certificate } from "node:crypto";
import { hostname, networkInterfaces } from "node:os";
import type { Keys } from "./keychain";
import type { State } from "./state";

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

export function hubOrigin(input: string): string {
  const url = new URL(input.includes("://") ? input : `https://${input}`);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && LOOPBACK.has(url.hostname))) throw new Error("The hub address must start with https. Copy the address shown on the hub.");
  return url.origin;
}

/** Whether the hub's address is this very computer, so its own data needs keeping out of reach. */
export function onThisComputer(hub: string): boolean {
  const host = new URL(hub).hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const own = hostname().toLowerCase().replace(/\.local$/, "");
  return LOOPBACK.has(host) || host === "::1" || host.replace(/\.local$/, "") === own || Object.values(networkInterfaces()).some((list) => list?.some((i) => i.address === host));
}

export const tlsFor = (ca?: string) => (ca ? { tls: { ca, rejectUnauthorized: true } } : {});

export function fingerprint(pem: string): string {
  return new X509Certificate(pem).fingerprint256;
}

/** The one unverified request: it asks the hub for its certificate, which the person then checks by fingerprint before it is trusted. */
export async function fetchHubCertificate(hub: string): Promise<string> {
  const res = await fetch(`${hubOrigin(hub)}/api/setup/ca`, { redirect: "error", tls: { rejectUnauthorized: false } });
  const body = (await res.json()) as { certificate?: string };
  if (!res.ok || !body.certificate) throw new Error("The hub did not send its certificate. Check the address, then try again.");
  return body.certificate;
}

export async function pair(input: { state: State; keys: Keys; hub: string; code: string; name: string; ca?: string }): Promise<string> {
  const origin = hubOrigin(input.hub);
  if (origin.startsWith("https:") && !input.ca) throw new Error("No household certificate to trust. Run pair again and confirm the fingerprint.");
  const res = await fetch(`${origin}/api/code/computers/pair`, {
    method: "POST", redirect: "error", headers: { "content-type": "application/json" },
    body: JSON.stringify({ code: input.code, name: input.name, platform: process.platform === "linux" ? "linux" : "macos" }), ...tlsFor(input.ca),
  });
  if (!res.ok) throw new Error(`The hub refused to pair (status ${res.status}). Ask for a new code on the hub, then try again.`);
  const body = (await res.json()) as { computer_id?: unknown; key?: unknown };
  if (typeof body.computer_id !== "string" || typeof body.key !== "string") throw new Error("The hub's answer was not a pairing. Update the hub, then try again.");
  await input.keys.set(body.key);
  input.state.write({ ...input.state.read(), hub: origin, computerId: body.computer_id, ca: input.ca });
  return body.computer_id;
}

/** A loopback door to the hub's coding gateway and nothing else. The sandbox may reach only this port, because a macOS sandbox profile cannot
 * name a remote host. */
export function gatewayProxy(hub: string, ca?: string) {
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0, idleTimeout: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (!url.pathname.startsWith("/code/v1/")) return new Response("not found", { status: 404 });
      const headers = new Headers(req.headers);
      headers.delete("host");
      try {
        const res = await fetch(`${hub}${url.pathname}${url.search}`, { method: req.method, headers, body: req.body, redirect: "error", signal: req.signal, ...tlsFor(ca) });
        const out = new Headers(res.headers);
        out.delete("content-encoding"); out.delete("content-length");
        return new Response(res.body, { status: res.status, headers: out });
      } catch {
        return new Response("The hub could not be reached.", { status: 502 });
      }
    },
  });
  return { port: server.port!, stop: () => { void server.stop(true); } };
}
