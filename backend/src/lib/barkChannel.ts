import { TIMEOUTS } from "@/lib/timeouts";
import { getHouseholdSettingValue, getSettingValueForPerson } from "@/lib/settings";
import { raiseIssue, resolveIssue } from "@/lib/issues";

const BARK_TIMEOUT_MS = TIMEOUTS.pushNotifyMs;
const isKey = (value: unknown): value is string => typeof value === "string" && value.length === 32;
const isDeviceKey = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9_-]{1,256}$/.test(value);

export function barkConfigured(personId: string): boolean {
  return Boolean(serverAddress() && isDeviceKey(getSettingValueForPerson(personId, "notifications.bark.device_key")) && isKey(getSettingValueForPerson(personId, "notifications.bark.encryption_key")));
}

export function serverAddress(): string {
  const raw = String(getHouseholdSettingValue("notifications.bark.server") ?? "").trim();
  try {
    const url = new URL(raw);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash || url.pathname !== "/") return "";
    return url.toString().replace(/\/$/, "");
  } catch { return ""; }
}

export async function sendBarkMessage(personId: string, title: string, body: string, level: "active" | "timeSensitive" = "active", alarm = false): Promise<boolean> {
  const server = serverAddress();
  const device = getSettingValueForPerson(personId, "notifications.bark.device_key");
  const key = getSettingValueForPerson(personId, "notifications.bark.encryption_key");
  if (!server || !isDeviceKey(device) || !isKey(key)) return false;
  try {
    const { createCipheriv, randomBytes } = await import("node:crypto");
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
    const random = randomBytes(16);
    const iv = Array.from(random, (byte) => alphabet[byte! % alphabet.length]).join("");
    const cipher = createCipheriv("aes-256-cbc", Buffer.from(key, "ascii"), Buffer.from(iv, "ascii"));
    const payload: Record<string, unknown> = { title, body, level };
    if (alarm) Object.assign(payload, { call: 1, sound: "alarm" });
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(payload), "utf8"), cipher.final()]).toString("base64");
    const form = new URLSearchParams({ ciphertext, iv });
    const response = await fetch(`${server}/${encodeURIComponent(device)}`, {
      method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: form, redirect: "error",
      signal: AbortSignal.timeout(BARK_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error("Bark server returned an unsuccessful response");
    void resolveIssue("bark", "server", { suppressNotification: true });
    return true;
  } catch {
    void raiseIssue({ source: "bark", key: "server", severity: "error", title: "Bark server is not responding", detail: "Home could not deliver an encrypted Bark notification. Check the server address and Bark service." }).catch(() => {});
    return false;
  }
}
