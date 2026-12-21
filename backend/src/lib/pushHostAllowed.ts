// Which https hosts a browser push subscription endpoint may point at.
// Kept in one place so every caller of the push send path agrees on the list.

const EXACT_HOSTS = [
  "fcm.googleapis.com",
  "updates.push.services.mozilla.com",
  "web.push.apple.com",
];

const SUFFIX_HOST = ".notify.windows.com";

/** True only for an https endpoint URL on a known browser push service host. */
export function pushHostAllowed(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== "https:") return false;
  const host = url.hostname.toLowerCase();
  if (EXACT_HOSTS.includes(host)) return true;
  return host.endsWith(SUFFIX_HOST) && host.length > SUFFIX_HOST.length;
}