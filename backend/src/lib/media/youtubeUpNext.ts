// The Up next list: saved videos of the same source first, then related ones from the Stack, every row through the viewer's gate.
import { audienceBand, isAdultBand } from "@/lib/audience";
import { getStackClient } from "@/lib/stackEngine";
import type { PersonRow } from "@/types";
import { mediaAppData } from "./appHost";
import { filterWebVideos, webWatchEntry } from "./webWatch";
import { markShownChannel } from "./youtubeBrowse";
import { webVideoLookup } from "./youtubeLookup";

type Row = { id: string; title: string; channel: string; thumbnail: string; channel_avatar: string | null };

export async function upNextRows(person: PersonRow, device: string | undefined, videoId: string): Promise<Row[]> {
  // Nothing is asked for a video this person may not watch.
  if (!await webWatchEntry(person, device, videoId, webVideoLookup)) return [];
  const saved = (mediaAppData(person, "video", "library", { scope: "youtube-next", id: videoId }) as Row[] | null) ?? [];
  const answer = await (async () => getStackClient().youtubeRelated?.({ video: videoId, audience: isAdultBand(audienceBand(person)) ? "adult" : "child" }))().catch(() => undefined);
  const seen = new Set([videoId, ...saved.map((row) => row.id)]);
  const related = (Array.isArray(answer?.items) ? answer.items : []).flatMap((row) => {
    const id = typeof row.id === "string" ? row.id : "", title = typeof row.title === "string" ? row.title : "";
    if (!/^[A-Za-z0-9_-]{11}$/.test(id) || !title || seen.has(id)) return [];
    seen.add(id);
    const channelId = typeof row.channel_id === "string" ? row.channel_id : null;
    return filterWebVideos({ person }, [{ videoId: id, channelId, title, channelTitle: typeof row.author === "string" ? row.author : null }]).map((safe) => {
      if (channelId) markShownChannel(person.id, channelId);
      return { id: safe.videoId, title: safe.title, channel: safe.channelTitle ?? "YouTube", thumbnail: `/api/media/youtube/thumb/${safe.videoId}`, channel_avatar: channelId ? `/api/media/channel-art/${channelId}` : null };
    });
  });
  return [...saved, ...related].slice(0, 60);
}
