import { audienceBand, isAdultBand } from "@/lib/audience";
import { getHouseholdSettingValue } from "@/lib/settings";
import { getStackClient } from "@/lib/stackEngine";
import type { PersonRow } from "@/types";
import { queryItems, type DataParams } from "./appHost";
import { markShownChannel, rememberSubscribers } from "./youtubeBrowse";
import { filterWebVideos, onSharedScreen, webCollectionAllowed } from "./webWatch";
import { listFollows } from "./youtubeSaved";

const CHANNEL_ID = /^UC[A-Za-z0-9_-]{22}$/;
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
type StackRow = Record<string, unknown>;
type PageRow = Record<string, unknown>;
const text = (value: unknown) => typeof value === "string" ? value : "";
const youtubeEnabled = () => getHouseholdSettingValue("youtube.enabled") === true;
const duration = (value: unknown) => {
  const seconds = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(seconds) || seconds <= 0) return text(value);
  const n = Math.floor(seconds), h = Math.floor(n / 3600), m = Math.floor(n % 3600 / 60), s = n % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${m}:${String(s).padStart(2, "0")}`;
};
const art = (id: string) => `/api/media/channel-art/${id}`;
const audience = (person: PersonRow) => isAdultBand(audienceBand(person)) ? "adult" as const : "child" as const;
// Share the same short lived Stack read between same-person shelves/tabs.
const reads = new Map<string, { until: number; promise: Promise<unknown> }>();
function sharedRead<T>(key: string, load: () => Promise<T>): Promise<T> {
  for (const [old, entry] of reads) if (entry.until <= Date.now()) reads.delete(old);
  const held = reads.get(key);
  if (held) return held.promise as Promise<T>;
  const entry = { until: Date.now() + 3000, promise: Promise.resolve().then(load) };
  reads.set(key, entry);
  void entry.promise.catch(() => { if (reads.get(key) === entry) reads.delete(key); });
  return entry.promise;
}

type StackPage = { items: StackRow[]; continuation?: string };
export function sharedSearchCall(person: PersonRow, key: string, load: () => Promise<StackPage> | undefined): Promise<StackPage | undefined> {
  return sharedRead(`${person.id}:${key}`, async () => await load());
}

export function sharedChannelRead(person: PersonRow, id: string, tab: "videos" | "shorts" | "playlists" | "live", continuation?: string) {
  const who = audience(person);
  return sharedRead(`channel:${person.id}:${id}:${tab}:${continuation ?? ""}:${who}`, async () => {
    const result = await getStackClient().youtubeChannel?.({ id, tab, audience: who, ...(continuation ? { continuation } : {}) });
    rememberSubscribers(id, (result as { header?: { subscribers?: unknown } } | undefined)?.header?.subscribers);
    return result;
  });
}

const followIdOf = (person: PersonRow, id: string): string | undefined =>
  listFollows(person).find(({ row }) => row.kind === "channel" && row.url?.endsWith(`/channel/${id}`))?.row.id;
function followed(person: PersonRow, id: string): boolean {
  return followIdOf(person, id) !== undefined;
}

export async function youtubeSearchChannelData(person: PersonRow, params: DataParams, deviceId?: string): Promise<unknown[] | Record<string, unknown> | null> {
  const scope = params.scope ?? "";
  const shared = onSharedScreen(deviceId);
  if (scope === "youtube-search-title") {
    const q = params.query?.trim();
    return q ? { title: `Results for “${q}”` } : null;
  }
  if (scope === "youtube-channel-header") {
    const id = params.id ?? "";
    if (!youtubeEnabled() || shared || audience(person) === "child" || !CHANNEL_ID.test(id)) return null;
    try {
      const response = await sharedChannelRead(person, id, "videos");
      const header = response?.header;
      if (!header || text(header.type) === "notice") return null;
      const title = text(header.title);
      if (!webCollectionAllowed({ person, shared }, { channelId: id, title })) return null;
      markShownChannel(person.id, id);
      const handleValue = text(header.handle ?? header.channel_url ?? header.url);
      const addressHandle = /^https?:\/\/(?:www\.)?youtube\.com\/@([A-Za-z0-9._-]{2,})\/?$/i.exec(handleValue)?.[1];
      const plainHandle = /^@?([A-Za-z0-9._-]{2,})$/.exec(handleValue)?.[1];
      const handle = addressHandle ?? plainHandle;
      // One line under the name: the handle, whether this person follows it, and the start of its description.
      const description = text(header.description).replace(/\s+/g, " ").trim();
      const facts = [handle ? `@${handle}` : "", text(header.subscribers), description.length > 120 ? `${description.slice(0, 119)}…` : description].filter(Boolean).join(" · ");
      const followId = followIdOf(person, id);
      return { id, title, ...(facts ? { facts } : {}), subscribed: followId !== undefined, ...(followId ? { follow_id: followId } : {}), art: art(id), ...(header.has_banner === true ? { banner: `/api/media/channel-banner/${id}` } : {}), person_id: person.id, url: `https://www.youtube.com/channel/${id}` };
    } catch { return null; }
  }
  if (scope === "youtube-channel-saved") {
    const id = params.id ?? "";
    if (!youtubeEnabled() || shared || !CHANNEL_ID.test(id)) return [];
    const order = ["newest", "oldest", "longest", "title"].includes(params.order ?? "") ? params.order : "newest";
    const rows = queryItems(person, "video").flatMap((item) => {
      const external = item?.external as { extractor?: string; id?: string; channel_id?: string | null; channel_name?: string | null; published_at?: string | null } | null | undefined;
      if (!item || external?.extractor !== "youtube" || external.channel_id !== id || !VIDEO_ID.test(external.id ?? "")) return [];
      const video = { videoId: external.id!, channelId: id, title: item.title, channelTitle: external.channel_name ?? null, durationS: item.duration_s ?? undefined };
      if (!filterWebVideos({ person }, [video]).length) return [];
      markShownChannel(person.id, id);
      const storedThumbnail = item.artwork?.thumbnail;
      return [{ id: item.id, title: item.title, label: item.title, type: "saved", page: "watch", author: external.channel_name ?? "", duration: duration(item.duration_s), duration_s: item.duration_s ?? 0, thumbnail: typeof storedThumbnail === "string" && storedThumbnail.startsWith("/") && !storedThumbnail.startsWith("//") ? storedThumbnail : "", channel_avatar: art(id), meta: [external.channel_name, external.published_at].filter(Boolean).join(" · "), badge: "", progress: 0, published: external.published_at ?? item.added_at }];
    });
    rows.sort((a, b) => order === "oldest" ? a.published.localeCompare(b.published) : order === "longest" ? b.duration_s - a.duration_s : order === "title" ? a.title.localeCompare(b.title) : b.published.localeCompare(a.published));
    return rows.map(({ published: _published, duration_s: _duration, ...row }) => row);
  }
  return null;
}
