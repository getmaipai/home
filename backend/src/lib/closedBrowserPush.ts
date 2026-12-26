import { and, eq, isNull } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { db } from "@/db";
import { people, webPushDevices, webPushPresence } from "@/db/schema";
import { pushAllowed } from "@/lib/pushAllowed";
import { pushHostAllowed } from "@/lib/pushHostAllowed";
import { staleDeviceIds } from "@/lib/staleDeviceIds";
import { webPushRequest, generateVapidKeys, type WebPushSender } from "@/lib/webPush";
import { decryptSecret, encryptSecret } from "@/lib/secrets";
import { isAdultRole } from "@/lib/audience";
import { classDir } from "@/lib/paths";
import { makeDir } from "@/lib/classFolders";

let cachedKeys: { publicKey: string; privateKey: string } | null = null;
function keys() {
  if (cachedKeys) return cachedKeys;
  const file = join(classDir("credentials"), "closed-browser-push-vapid.enc");
  try { cachedKeys = JSON.parse(decryptSecret(readFileSync(file, "utf8"))); }
  catch {
    // Kept only once it is saved: a pair that could not be written (the credentials drive is away) would be handed to browsers and lost at the next restart.
    const fresh = generateVapidKeys();
    makeDir(classDir("credentials"), { recursive: true, mode: 0o700 });
    writeFileSync(file, encryptSecret(JSON.stringify(fresh)), { mode: 0o600 });
    cachedKeys = fresh;
  }
  return cachedKeys!;
}

export function closedPushPublicKey() { return keys().publicKey; }
export function closedPushEnabled() { return db.select({ id: webPushDevices.id }).from(webPushDevices).all().length > 0; }
export function saveClosedPushDevice(personId: string, deviceId: string, endpoint: string, expiresAt: string | null, now = new Date()) {
  if (!pushHostAllowed(endpoint)) throw new Error("Push provider is not allowed");
  db.insert(webPushDevices).values({ id: randomUUID(), personId, deviceId, endpoint, expiresAt, lastSeenAt: now.toISOString() })
    .onConflictDoUpdate({ target: [webPushDevices.personId, webPushDevices.deviceId], set: { endpoint, expiresAt, lastSeenAt: now.toISOString() } }).run();
}
export function removeClosedPushDevice(personId: string, deviceId: string) {
  db.delete(webPushDevices).where(and(eq(webPushDevices.personId, personId), eq(webPushDevices.deviceId, deviceId))).run();
}
export function removeClosedPushDevices(personId: string) { db.delete(webPushDevices).where(eq(webPushDevices.personId, personId)).run(); }
let pushSender: WebPushSender | undefined;
export function __setClosedPushSenderForTests(sender?: WebPushSender) { pushSender = sender; }
export function __resetClosedPushKeysForTests() { cachedKeys = null; }
export function __setClosedPushKeysForTests(value: { publicKey: string; privateKey: string }) { cachedKeys = value; }
export function noteClosedPushPresence(personId: string, now = new Date()) {
  db.insert(webPushPresence).values({ personId, seenAt: now.toISOString() }).onConflictDoUpdate({ target: webPushPresence.personId, set: { seenAt: now.toISOString() } }).run();
}
export function hasOpenHomePage(personId: string, now = Date.now()) {
  const row = db.select().from(webPushPresence).where(eq(webPushPresence.personId, personId)).get();
  return Boolean(row && now - Date.parse(row.seenAt) < 90_000);
}

export async function sendClosedPush(personId: string, deviceId: string, count: number, sender: WebPushSender | undefined = pushSender, now = new Date()): Promise<boolean> {
  if (hasOpenHomePage(personId, now.getTime())) return false;
  const person = db.select().from(people).where(and(eq(people.id, personId), isNull(people.deletedAt))).get();
  const rows = db.select().from(webPushDevices).where(and(eq(webPushDevices.personId, personId), eq(webPushDevices.deviceId, deviceId))).all();
  if (!person || !isAdultRole(person.role) || !pushAllowed({ optedIn: true, devices: rows.length, child: false, guardianAllowed: false })) return false;
  const row = rows[0]!;
  if (!pushHostAllowed(row.endpoint)) { removeClosedPushDevice(personId, deviceId); return false; }
  try {
    const pair = keys();
    const result = await webPushRequest({ endpoint: row.endpoint, ...pair, expiresAt: row.expiresAt, now: now.getTime() }, sender);
    if (result.status === 404 || result.status === 410) removeClosedPushDevice(personId, deviceId);
    return result.ok;
  } catch { return false; }
}

export function pruneClosedPushDevices(now = Date.now()) {
  const rows = db.select({ id: webPushDevices.id, lastSeenAt: webPushDevices.lastSeenAt }).from(webPushDevices).all();
  const stale = new Set(staleDeviceIds(rows, now));
  if (!stale.size) return 0;
  for (const id of stale) db.delete(webPushDevices).where(eq(webPushDevices.id, id)).run();
  return stale.size;
}
