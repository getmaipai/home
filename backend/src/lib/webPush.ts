import { createPrivateKey, createPublicKey, sign, generateKeyPairSync } from "node:crypto";
import { pushHostAllowed } from "@/lib/pushHostAllowed";
import { pushTtlSeconds } from "@/lib/pushTtlSeconds";

export type WebPushSender = (url: string, init: RequestInit) => Promise<Response>;
const b64url = (value: Buffer | string) => Buffer.from(value).toString("base64url");

function vapidToken(endpoint: string, publicKey: string, privateKey: string, now: number): string {
  const header = b64url(JSON.stringify({ typ: "JWT", alg: "ES256" }));
  const claims = b64url(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 60 * 60, sub: "mailto:home@localhost" }));
  const der = Buffer.from(privateKey, "base64url");
  const key = createPrivateKey({ key: der, format: "der", type: "pkcs8" });
  const signature = sign("sha256", Buffer.from(`${header}.${claims}`), { key, dsaEncoding: "ieee-p1363" });
  return `${header}.${claims}.${b64url(signature)}`;
}

export async function webPushRequest(input: { endpoint: string; publicKey: string; privateKey: string; expiresAt: string | null; now: number }, sender: WebPushSender = (url, init) => fetch(url, init)): Promise<Response> {
  if (!pushHostAllowed(input.endpoint)) throw new Error("Push endpoint host is not allowed");
  const token = vapidToken(input.endpoint, input.publicKey, input.privateKey, input.now);
  const response = await sender(input.endpoint, { method: "POST", headers: { authorization: `vapid t=${token}, k=${input.publicKey}`, ttl: String(pushTtlSeconds(input.expiresAt, input.now)) }, signal: AbortSignal.timeout(5000), redirect: "error" });
  return response;
}

export function generateVapidKeys(): { publicKey: string; privateKey: string } {
  const pair = generateKeyPairSync("ec", { namedCurve: "prime256v1", publicKeyEncoding: { format: "der", type: "spki" }, privateKeyEncoding: { format: "der", type: "pkcs8" } });
  // Web Push expects the uncompressed SEC1 point, not SPKI DER.
  const publicDer = createPublicKey({ key: pair.publicKey, format: "der", type: "spki" }).export({ format: "der", type: "spki" });
  const point = Buffer.from(publicDer).subarray(-65);
  return { publicKey: point.toString("base64url"), privateKey: Buffer.from(pair.privateKey).toString("base64url") };
}
