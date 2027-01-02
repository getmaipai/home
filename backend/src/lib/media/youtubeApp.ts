// MEDIA-ONLINE-01: the Videos app's "From YouTube" page reads its two lists (two scopes of `channels`: a manifest holds 16 data ids and Video is full). Adults only; anyone else gets nothing.
import { queryItems, registerMediaAppData } from "./appHost";
import { accountRows } from "@/lib/linkedVideoScreen";
import { filterWebVideos } from "./webWatch";
import { webVideoLookup } from "./youtubeLookup";
import { homeLevels, markShownChannel } from "./youtubeBrowse";
import { followName, followStateText, followTargets, listFollows } from "./youtubeSaved";
import { youtubeHistory } from "@/lib/videos/history";

registerMediaAppData("video", (person, dataId, params) => {
  if (dataId !== "channels") return null;
  if (params.scope === "youtube-history") return youtubeHistory(person, params.query ?? "", false);
  if (params.scope?.startsWith("youtube-account-")) return accountRows(person, params.scope);
  if (params.scope === "youtube-targets") {
    // The typed link travels with each row, so the row's button sends both the link and the person.
    return followTargets(person).map((target) => ({ id: target.id, label: target.id === person.id ? "Save for me" : `Save for ${target.displayName}`, url: params.query ?? "" }));
  }
  if (params.scope !== "youtube-follows" && params.scope !== "youtube-channels") return null;
  const levels = homeLevels(person.id);
  return listFollows(person)
    .filter(({ row }) => row.kind === "channel" || params.scope === "youtube-follows")
    .map(({ row, follower }) => {
      const auto = JSON.parse(row.auto) as { keep_latest?: number | null; remove_watched?: boolean };
      return { id: row.id, label: `${followName(row)} (${follower?.displayName ?? "no one"})`, state: followStateText(row), checking: !row.paused, remove_watched: auto.remove_watched === true, latest_only: auto.keep_latest != null, home_shown: !levels[row.id]?.hidden, home_newest: levels[row.id]?.newest === true, keep_line: "Keep only the newest five videos", watched_line: "Remove videos once they are watched", home_line: "Show on YouTube Home", newest_line: "Only the newest video on YouTube Home" };
    });
});

/** A row's pictures come from this hub's own routes; the kit draws initials when the channel has none. */
const card = (person: { id: string }, video: { videoId: string; channelId?: string | null; channelTitle?: string | null }) => ({
  channel: video.channelTitle ?? "YouTube",
  thumbnail: `/api/media/youtube/thumb/${video.videoId}`,
  channel_avatar: video.channelId ? (markShownChannel(person.id, video.channelId), `/api/media/channel-art/${video.channelId}`) : null,
});

// YT-WATCH-01: saved web videos, and the ones from the same source as the video open now. Both lists pass the gate (C5).
registerMediaAppData("video", (person, dataId, params) => {
  if (dataId !== "library" || (params.scope !== "youtube-saved" && params.scope !== "youtube-next")) return null;
  const saved = queryItems(person, "video").filter((item) => item.external?.extractor === "youtube");
  const open = saved.find((item) => item.external?.id === params.id);
  if (params.scope === "youtube-next" && open) return saved.filter((item) => item !== open && item.source_id === open.source_id).flatMap((item) => {
    const video = item.external?.id ? webVideoLookup(item.external.id) : null;
    return video ? filterWebVideos({ person }, [video]).map((safe) => ({ id: safe.videoId, title: safe.title, ...card(person, safe) })) : [];
  }).slice(0, 60);
  const wanted = saved;
  const videos = wanted.flatMap((item) => webVideoLookup(item.external!.id) ?? []);
  return filterWebVideos({ person }, videos).slice(0, 60).map((video) => ({ id: video.videoId, title: video.title, ...card(person, video) }));
});
