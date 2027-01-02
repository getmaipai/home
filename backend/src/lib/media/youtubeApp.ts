// MEDIA-ONLINE-01: the Videos app's "From YouTube" page reads its two lists (two scopes of `channels`: a manifest holds 16 data ids and Video is full). Adults only; anyone else gets nothing.
import { queryItems, registerMediaAppData } from "./appHost";
import { accountRows } from "@/lib/linkedVideoScreen";
import { filterWebVideos } from "./webWatch";
import { webVideoLookup } from "./youtubeLookup";
import { hiddenRows, homeLevels, markShownChannel } from "./youtubeBrowse";
import { activeYouTubeDownloads, WAITING, followName, followStateText, followTargets, listFollows } from "./youtubeSaved";
import { downloadWindow, sourceNotifies } from "./downloads";
import { noSkipChannels } from "./youtubeExtras";
import { youtubeHistory } from "@/lib/videos/history";
import { db } from "@/db";
import { trashedWebVideos } from "./items";
import { isGuestRole } from "@/lib/audience";
import { knownWebVideo } from "./youtubeBrowse";
import { mediaSources } from "@/db/schema";

registerMediaAppData("video", (person, dataId, params) => {
  if (dataId !== "channels") return null;
  if (params.scope === "youtube-save-options") {
    const url = (params as { value?: string }).value;
    if (!url) return [];
    const quality = (choice: string) => ({ id: choice, choice, url, title: `Video up to ${choice}p`, meta: choice === "1080" ? "Best picture" : "Smaller file" });
    return [...["1080", "720", "480", "360"].map(quality), { id: "audio", choice: "audio", url, title: "Sound only", meta: "Smallest file, for listening" }];
  }
  if (params.scope === "youtube-history") return youtubeHistory(person, params.query ?? "", false);
  if (params.scope?.startsWith("youtube-account-")) return accountRows(person, params.scope);
  if (params.scope === "youtube-hidden") return hiddenRows(person);
  if (params.scope === "youtube-save-window") {
    const names = { any: "Any time", night: "Night, 10 pm to 6 am", early: "Early, midnight to 6 am", day: "Day, 8 am to 6 pm" } as const;
    return listFollows(person).length ? [{ id: "window", title: "Background downloads run", meta: names[downloadWindow()] }] : [];
  }
  if (params.scope === "youtube-problems") {
    return listFollows(person).filter(({ row }) => !row.paused && (row.lastStatus === "failed" || row.lastStatus === "quiet"))
      .map(({ row }) => {
        const name = followName(row);
        // A source that never loaded has only an id or address for a name: say what it is instead.
        const unnamed = !!row.url?.includes(name) && !name.startsWith("@");
        return { id: row.id, title: !unnamed ? name : row.kind === "channel" ? "A channel that could not be checked" : knownWebVideo(name)?.title ?? "A video that could not be saved", meta: followStateText(row) };
      });
  }
  if (params.scope === "youtube-targets") {
    // The typed link travels with each row, so the row's button sends both the link and the person.
    return followTargets(person).map((target) => ({ id: target.id, label: target.id === person.id ? "Save for me" : `Save for ${target.displayName}`, url: params.query ?? "" }));
  }
  if (params.scope === "youtube-follow-switches" || params.scope === "youtube-follow-settings") {
    const found = listFollows(person).find(({ row }) => row.id === params.query && row.kind === "channel");
    if (!found) return [];
    const auto = JSON.parse(found.row.auto) as { keep_latest?: number | null; remove_watched?: boolean; skip_shorts?: boolean; save?: string; quality_max_height?: number | null; min_duration_s?: number | null; max_duration_s?: number | null; cutoff_date?: string | null };
    const level = homeLevels(person.id)[found.row.id];
    const name = followName(found.row);
    if (params.scope === "youtube-follow-settings") return [{ id: found.row.id, label: name, state: followStateText(found.row), skip_shorts: auto.skip_shorts === true, min_minutes: Math.round((auto.min_duration_s ?? 0) / 60), max_minutes: Math.round((auto.max_duration_s ?? 0) / 60), cutoff_date: auto.cutoff_date ?? null, save: auto.save ?? "video", quality: auto.quality_max_height ?? 1080, keep_count: auto.keep_latest ?? 0 }];
    const on: Record<string, [string, boolean]> = {
      checking: ["Check for new videos", !found.row.paused],
      remove_watched: ["Remove videos once they are watched", auto.remove_watched === true],
      latest_only: ["Keep only the newest 5", auto.keep_latest != null],
      skip_shorts: ["Skip Shorts", auto.skip_shorts === true],
      no_skip: ["Never skip segments for me", noSkipChannels(person.id).includes(found.row.url?.split("/channel/")[1] ?? "")],
      notify: ["Tell me about new videos", sourceNotifies("youtube", found.row.id)],
      home_shown: ["Show on YouTube Home", !level?.hidden],
      home_newest: ["Only the newest video on YouTube Home", level?.newest === true],
    };
    return Object.entries(on).map(([id, [label, value]]) => ({ id, follow: found.row.id, label, on: value }));
  }
  if (params.scope !== "youtube-follows" && params.scope !== "youtube-channels") return null;
  const levels = homeLevels(person.id);
  return listFollows(person)
    .filter(({ row }) => row.kind === "channel" || params.scope === "youtube-follows")
    .map(({ row, follower }) => {
      const auto = JSON.parse(row.auto) as { keep_latest?: number | null; remove_watched?: boolean; save?: string; quality_max_height?: number | null };
      const channelId = row.url?.split("/channel/")[1] ?? "";
      if (channelId) markShownChannel(person.id, channelId);
      const picture = channelId ? `/api/media/channel-art/${channelId}` : "";
      return { id: row.id, thumbnail: picture, channel_avatar: picture, label: `${followName(row)} (${follower?.displayName ?? "no one"})`, state: followStateText(row), checking: !row.paused, remove_watched: auto.remove_watched === true, latest_only: auto.keep_latest != null, keep_count: auto.keep_latest ?? 5, quality: auto.quality_max_height ?? 1080, audio_only: auto.save === "audio", home_shown: !levels[row.id]?.hidden, home_newest: levels[row.id]?.newest === true, keep_line: "Videos to keep", watched_line: "Remove videos once they are watched", home_line: "Show on YouTube Home", newest_line: "Only the newest video on YouTube Home" };
    });
});

registerMediaAppData("video", (person, dataId, params) => {
  if (dataId !== "channels" || params.scope !== "youtube-downloads") return null;
  return activeYouTubeDownloads(person).map((job) => ({ id: job.source_id, title: job.title, meta: job.waiting ? WAITING : `${job.percent === null ? "Starting" : `${Math.round(job.percent)}%`} · ${job.bytes === null ? "Size pending" : `${(job.bytes / 1024 / 1024).toFixed(1)} MB`}${job.total_bytes === null ? "" : ` of ${(job.total_bytes / 1024 / 1024).toFixed(1)} MB`}`, percent: job.percent, active: "running" }));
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

registerMediaAppData("video", (person, dataId, params) => {
  if (dataId !== "channels" || params.scope !== "youtube-offline-removed") return null;
  if (isGuestRole(person.role)) return [];
  return trashedWebVideos(person).map(({ item, videoId }) => ({ id: videoId, title: item.title, thumbnail: `/api/media/youtube/thumb/${videoId}`, meta: `${item.subtitle ?? "YouTube"} · kept until ${item.trash_until?.slice(0, 10)}` }));
});

// The offline shelf is a saved-copy list. Keep the origin and on-disk size beside each row so its controls can be decided in place.
registerMediaAppData("video", (person, dataId, params) => {
  if (dataId !== "channels" || !params.scope?.startsWith("youtube-offline") || params.scope === "youtube-offline-removed") return null;
  const saved = queryItems(person, "video").filter((item) => item.external?.extractor === "youtube" && item.location.file_id);
  const sourceRows = new Map(db.select().from(mediaSources).all().map((source) => [source.id, source]));
  return saved.map((item) => {
    const source = sourceRows.get(item.source_id);
    return { id: item.id, video_id: item.external?.id ?? "", title: item.title, meta: `${item.subtitle ?? "YouTube"} · ${item.size ? `${(item.size / 1024 / 1024).toFixed(1)} MB` : "Size unknown"}`, thumbnail: item.external?.id ? `/api/media/youtube/thumb/${item.external.id}` : null, duration: item.duration_s ? `${Math.round(item.duration_s)} sec` : "", badge: source?.kind === "channel" ? "Channel auto-save" : "Saved by hand", progress: "Complete" };
  }).filter((item) => params.scope === "youtube-offline" || item.badge === (params.scope === "youtube-offline-automatic" ? "Channel auto-save" : "Saved by hand"));
});
