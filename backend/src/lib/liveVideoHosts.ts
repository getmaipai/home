// The one list of live video services: the browsing agent refuses them, and the test guard and lint (YT-GUARD-01) block them.
// No imports, so scripts can read it.
/** Hosts whose pages are live video streams rather than documents worth reading. Subdomains count too. */
const LIVE_VIDEO_HOSTS = new Set([
  "youtube.com", "youtu.be", "youtube-nocookie.com", "ytimg.com", "googlevideo.com", "youtubei.googleapis.com",
  "twitch.tv", "ttvnw.net", "jtvnw.net", "vimeo.com", "vimeocdn.com", "dailymotion.com", "dai.ly", "kick.com",
  "rumble.com", "bilibili.com", "tiktok.com",
]);
/** Instance networks: any host whose first labels start with these words (invidious.snopyta.org, pipedapi.kavin.rocks). */
const LIVE_VIDEO_LABEL = /^(invidious|piped)[a-z0-9-]*$/;

/** True when the url or host serves live video, so the browser should not open it. Unparsable input returns true (refuse). */
export function isLiveVideoHost(urlOrHost: string): boolean {
  const trimmed = String(urlOrHost ?? "").trim().toLowerCase();
  if (!trimmed) return true;
  let host = trimmed.includes("://") ? trimmed.split("://")[1]!.split("/")[0] : trimmed.split("/")[0];
  host = (host?.split("?")[0] ?? "").split(":")[0]!.replace(/\.$/, "");
  if (!host || ! /^[a-z0-9.-]+$/.test(host)) return true;
  const labels = host.split(".");
  if (labels.some((label) => LIVE_VIDEO_LABEL.test(label))) return true;
  return LIVE_VIDEO_HOSTS.has(host) || [...LIVE_VIDEO_HOSTS].some((h) => host.endsWith(`.${h}`));
}
