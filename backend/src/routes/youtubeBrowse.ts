// YT-SEARCH-01 and companion browse rows: person-started reads only. The Stack owns all upstream access.
import { Hono } from "hono";
import { requireAuth } from "@/middleware/auth";
import { getStackClient } from "@/lib/stackEngine";
import { filterWebVideos, type WebVideo } from "@/lib/media/webWatch";
import { onSharedScreen } from "@/lib/media/webWatch";
import { getHouseholdSettingValue, getPersonSettingValue } from "@/lib/settings";
import { audienceBand, isAdultBand } from "@/lib/audience";
import type { PersonRow } from "@/types";

export const youtubeBrowseRoutes = new Hono();
const knownVideos = new Map<string, WebVideo>();
const knownChannels = new Map<string, Set<string>>();
const MAX_KNOWN = 512;
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const ID = /^[A-Za-z0-9_-]{1,128}$/;
const noShorts = (person: PersonRow) => getPersonSettingValue(person, "youtube.no_shorts") === true || getHouseholdSettingValue("youtube.no_shorts") === true;
const enabled = () => getHouseholdSettingValue("youtube.enabled") !== false;
const audience = (person: PersonRow): "adult" | "child" => isAdultBand(audienceBand(person)) ? "adult" : "child";
const remember = (row: Record<string, unknown>) => {
  if (row.type !== "video" || typeof row.id !== "string" || !VIDEO_ID.test(row.id)) return;
  knownVideos.set(row.id, { videoId: row.id, channelId: typeof row.channel_id === "string" ? row.channel_id : null, title: typeof row.title === "string" ? row.title : "", channelTitle: typeof row.author === "string" ? row.author : null });
  while (knownVideos.size > MAX_KNOWN) knownVideos.delete(knownVideos.keys().next().value!);
};
const viewer = (person: PersonRow, shared: boolean) => ({ person, shared });
const safeItems = (person: PersonRow, shared: boolean, items: Array<Record<string, unknown>>, includeShorts = true) => {
  const rows = items.filter((row) => includeShorts || (row.short !== true && row.type !== "short"));
  for (const row of rows) remember(row);
  return filterWebVideos(viewer(person, shared), rows.map((row) => ({ ...row, videoId: String(row.id ?? ""), channelId: typeof row.channel_id === "string" ? row.channel_id : null, title: typeof row.title === "string" ? row.title : "" }))).map(({ videoId: _v, channelId: _c, ...row }) => row);
};

youtubeBrowseRoutes.use("/*", requireAuth);
youtubeBrowseRoutes.post("/search", async (c) => {
  const person = c.get("person") as PersonRow;
  if (!enabled()) return c.json({ items: [] }, 200);
  const body = await c.req.json().catch(() => ({})) as Record<string, unknown>;
  if (typeof body.query !== "string" || body.query.trim().length < 1 || body.query.length > 200) return c.json({ error: "Enter a search of up to 200 characters." }, 400);
  const filter = ["all", "video", "short", "playlist", "channel"].includes(String(body.filter)) ? body.filter as "all" | "video" | "short" | "playlist" | "channel" : "all";
  if (filter === "short" && noShorts(person)) return c.json({ items: [] }, 200);
  const result = await getStackClient().youtubeSearch?.({ query: body.query.trim(), filter, safe: audience(person) === "adult" ? "off" : "strict", audience: audience(person), ...(typeof body.continuation === "string" ? { continuation: body.continuation } : {}) });
  if (!result) return c.json({ error: "Search is unavailable. Check that the AI engine is running and updated." }, 503);
  const items = safeItems(person, onSharedScreen(c.get("deviceId")), result.items, !noShorts(person));
  return c.json({ items, continuation: result.continuation ?? null }, 200);
});

youtubeBrowseRoutes.post("/channel", async (c) => {
  const person = c.get("person") as PersonRow;
  if (!enabled()) return c.json({ error: "That channel is not available." }, 404);
  const body = await c.req.json().catch(() => ({})) as Record<string, unknown>;
  if (typeof body.id !== "string" || !ID.test(body.id)) return c.json({ error: "Enter a valid channel id." }, 400);
  const tab = ["videos", "shorts", "playlists", "live"].includes(String(body.tab)) ? body.tab as "videos" | "shorts" | "playlists" | "live" : "videos";
  if (tab === "shorts" && noShorts(person)) return c.json({ header: null, items: [] }, 200);
  const result = await getStackClient().youtubeChannel?.({ id: body.id, tab, audience: audience(person), ...(typeof body.continuation === "string" ? { continuation: body.continuation } : {}) });
  if (!result) return c.json({ error: "Channel browsing is unavailable. Check that the AI engine is running and updated." }, 503);
  const items = safeItems(person, onSharedScreen(c.get("deviceId")), result.items, !noShorts(person));
  knownChannels.set(body.id, new Set(items.filter((row) => row.type === "video").map((row) => String(row.id))));
  return c.json({ header: result.header, items, continuation: result.continuation ?? null }, 200);
});

youtubeBrowseRoutes.post("/playlist", async (c) => {
  const person = c.get("person") as PersonRow;
  if (!enabled()) return c.json({ error: "That playlist is not available." }, 404);
  const body = await c.req.json().catch(() => ({})) as Record<string, unknown>;
  if (typeof body.id !== "string" || !ID.test(body.id)) return c.json({ error: "Enter a valid playlist id." }, 400);
  const result = await getStackClient().youtubePlaylist?.({ id: body.id, audience: audience(person), ...(typeof body.continuation === "string" ? { continuation: body.continuation } : {}) });
  if (!result) return c.json({ error: "Playlist browsing is unavailable. Check that the AI engine is running and updated." }, 503);
  return c.json({ items: safeItems(person, onSharedScreen(c.get("deviceId")), result.items, !noShorts(person)), continuation: result.continuation ?? null }, 200);
});

youtubeBrowseRoutes.post("/comments", async (c) => {
  const person = c.get("person") as PersonRow;
  if (!enabled()) return c.json({ items: [] }, 200);
  const body = await c.req.json().catch(() => ({})) as Record<string, unknown>;
  if (typeof body.video !== "string" || !VIDEO_ID.test(body.video) || !knownVideos.has(body.video)) return c.json({ items: [] }, 200);
  if (!isAdultBand(audienceBand(person)) && getPersonSettingValue(person, "youtube.allow_comments") !== true && getHouseholdSettingValue("youtube.allow_comments") !== true) return c.json({ items: [] }, 200);
  if (!filterWebVideos(viewer(person, onSharedScreen(c.get("deviceId"))), [knownVideos.get(body.video)!]).length) return c.json({ items: [] }, 200);
  const result = await getStackClient().youtubeComments?.({ video: body.video, audience: audience(person), ...(typeof body.continuation === "string" ? { continuation: body.continuation } : {}) });
  if (!result) return c.json({ error: "Comments are unavailable. Check that the AI engine is running and updated." }, 503);
  return c.json({ items: result.items.filter((row) => row.type === "comment" && typeof row.text === "string"), continuation: result.continuation ?? null }, 200);
});

