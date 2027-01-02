// The one list of live video services: the browsing agent refuses them, and the test guard and lint (YT-GUARD-01) block them.
// No imports, so scripts can read it.
const YOUTUBE_HOSTS = ["youtube.com", "youtu.be", "youtube-nocookie.com", "ytimg.com", "googlevideo.com", "youtubei.googleapis.com"];

/** YouTube's own hosts and CDNs, subdomains included: the only ones the 24 hour block applies to (RULES.md V2). */
export function isYouTubeHost(host: string): boolean {
  const name = host.toLowerCase().split(":")[0]!.replace(/\.$/, "");
  return YOUTUBE_HOSTS.some((known) => name === known || name.endsWith(`.${known}`));
}

/** Hosts whose pages are live video streams rather than documents worth reading. Subdomains count too. */
const LIVE_VIDEO_HOSTS = new Set([
  ...YOUTUBE_HOSTS,
  "twitch.tv", "ttvnw.net", "jtvnw.net", "vimeo.com", "vimeocdn.com", "dailymotion.com", "dai.ly", "kick.com",
  "rumble.com", "bilibili.com", "tiktok.com",
]);
/** Instance networks: any host whose first labels start with these words (invidious.snopyta.org, pipedapi.kavin.rocks). */
const LIVE_VIDEO_LABEL = /^(invidious|piped)[a-z0-9-]*$/;

/** True for a live video service's host name. Home's own fetchers refuse these: only the Stack's household limiter reaches one (RULES.md V1, V2). */
export function isLiveVideoName(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  if (host.split(".").some((label) => LIVE_VIDEO_LABEL.test(label))) return true;
  return LIVE_VIDEO_HOSTS.has(host) || [...LIVE_VIDEO_HOSTS].some((known) => host.endsWith(`.${known}`));
}

/** True when the url or host serves live video, so the browser should not open it. Unparsable input returns true (refuse). */
export function isLiveVideoHost(urlOrHost: string): boolean {
  const trimmed = String(urlOrHost ?? "").trim().toLowerCase();
  if (!trimmed) return true;
  let host = trimmed.includes("://") ? trimmed.split("://")[1]!.split("/")[0] : trimmed.split("/")[0];
  host = (host?.split("?")[0] ?? "").split(":")[0]!.replace(/\.$/, "");
  if (!host || ! /^[a-z0-9.-]+$/.test(host)) return true;
  return isLiveVideoName(host);
}
