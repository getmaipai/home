// INTEG-P9: https to a LAN server with a self-signed certificate, trusted only by a fingerprint the person confirmed.
// The check runs inside the real connection (Bun calls checkServerIdentity only while verification is on, and it accepts the
// pinned certificate as a trust anchor), so a different server on the request's own socket is refused. The probe below only
// SHOWS the fingerprint for the person to confirm and fetches the PEM to trust; nothing is decided from it.
import { isIP } from "node:net";
import { connect, rootCertificates } from "node:tls";

export type PinnedTlsOptions = { ca: string[]; checkServerIdentity: (host: string, cert: { fingerprint256?: string }) => Error | undefined };

/** Fingerprints compare without colons and in upper case, so any spelling of the same one matches. */
export const normalizePin = (value: string): string => value.replaceAll(":", "").toUpperCase();
export const sameFingerprint = (a: string | undefined, b: string): boolean => typeof a === "string" && a !== "" && normalizePin(a) === normalizePin(b) && normalizePin(b) !== "";

const toPem = (der: Buffer): string => `-----BEGIN CERTIFICATE-----\n${der.toString("base64").replace(/(.{64})/g, "$1\n").trimEnd()}\n-----END CERTIFICATE-----\n`;

/** Reads the server certificate over a raw handshake (no verification: this only shows it). Null when it cannot. */
export function probeCertificate(address: string, timeoutMs = 5000): Promise<{ fingerprint256: string; pem: string } | null> {
  let host: string;
  let port: number;
  try {
    const url = new URL(address);
    host = url.hostname;
    port = url.port === "" ? 443 : Number(url.port);
  } catch { return Promise.resolve(null); }
  return new Promise((resolve) => {
    let settled = false;
    const done = (value: { fingerprint256: string; pem: string } | null): void => { if (!settled) { settled = true; resolve(value); } };
    const socket = connect({ host, port, ...(isIP(host) === 0 ? { servername: host } : {}), rejectUnauthorized: false });
    socket.setTimeout(timeoutMs, () => { socket.destroy(); done(null); });
    socket.on("error", () => done(null));
    socket.on("secureConnect", () => {
      const cert = socket.getPeerCertificate(true) as { fingerprint256?: string; raw?: Buffer };
      socket.destroy();
      done(cert.fingerprint256 && cert.raw ? { fingerprint256: cert.fingerprint256, pem: toPem(cert.raw) } : null);
    });
  });
}

/** The tls options for fetch: verification stays on, the pinned certificate is a trust anchor, and the fingerprint decides. */
export function pinnedTls(pin: string, pem: string): PinnedTlsOptions {
  return {
    ca: [...rootCertificates, pem],
    checkServerIdentity: (_host, cert) => sameFingerprint(cert.fingerprint256, pin) ? undefined : new Error("pin mismatch"),
  };
}

const pemCache = new Map<string, string>();
/** The PEM to trust for an address and pin: probed once, kept in memory, and used only when the probe shows the pinned fingerprint. */
export async function pemForPin(address: string, pin: string, probe: typeof probeCertificate = probeCertificate): Promise<string | null> {
  const key = `${address}|${normalizePin(pin)}`;
  const cached = pemCache.get(key);
  if (cached !== undefined) return cached;
  const seen = await probe(address);
  if (seen === null || !sameFingerprint(seen.fingerprint256, pin)) return null;
  pemCache.set(key, seen.pem);
  return seen.pem;
}
export const clearPemCache = (): void => pemCache.clear();
