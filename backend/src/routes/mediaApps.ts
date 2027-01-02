import { eq } from "drizzle-orm";
import { mediaItems } from "@/db/schema";
// MEDIA-VIDEOS-01: the route factory every media app mounts under /api/plugins/<appId>, ahead of the generic
// `POST /:id/data/:dataId` in routes/plugins.ts (app.ts mounts it first). It answers only an installed, visible media app: for any other
// package, or an id it does not know, it passes on, so the generic route (and its 404) still decide. The rules live in
// lib/media/appHost.ts; this file is the wire.
import { youtubeLiveRoutes } from "@/routes/youtubeLive";
import { getStackClient } from "@/lib/stackEngine";
import { channelSpeedKey } from "@/lib/media/youtubeStoryboard";
import { mayHaveExternalCredential } from "@/lib/codingAccounts";
import { forgetYouTubeAccount, pollYouTubeLink, startYouTubeLink, youtubeAccountStatus } from "@/lib/youtubeAccount";
import { enqueueYouTubePush, PUSH_ACTIONS, syncYouTubeAccount } from "@/lib/youtubeSync";
import { runYouTubeExport } from "@/lib/media/youtubeExport";
import { askAboutVideo, transcriptFor } from "@/lib/media/youtubeExtras";
import { clipsRows, studyRows, worthWithPromotion, applyPromotionChoice } from "@/lib/media/insights/index";
import { jsonBody } from "@/lib/validation";
import type { PersonRow } from "@/types";
import { ImageEditError, applyPreview, editErrorFrom } from "@/lib/imageEdit";
import { MediaOpRequest, startLibraryOp } from "@/lib/mediaOps/http";
import { studioApply, studioComment, studioMarkup, studioRun } from "@/lib/mediaOps/studio";
import { studioReference } from "@/lib/mediaOps/studioReference";
import { gateMediaApp } from "@/middleware/mediaAppGate";
import { apiRouter, respond, refuseWith } from "@/lib/openapi";
import { runMediaOp } from "@/lib/mediaOps/registry";
import { VIDEO_CLEARER_OP } from "@/lib/mediaOps/ids";
import { appRouteAllowed } from "@/lib/apps";
import { requireAuth } from "@/middleware/auth";
import { getCookie } from "hono/cookie";
import type { Context } from "hono";
import { hashSessionToken } from "@/lib/session";
import { CHARACTER_NAME_MAX, saveCharacterFromPicture } from "@/lib/characterFromPicture";
import "@/lib/media/podcastApp"; // registers the Podcasts data ids and item view with the shared host
import "@/lib/media/youtubeApp"; // registers Videos' adult-only followed-channel settings data
import { BROWSE_SCOPES, markNotInterested, snoozeChannel, setHomeLevel, setYouTubeChoice, youtubeChoice, youtubeBrowseRows, playlistNext } from "@/lib/media/youtubeBrowse";
import { videoBillboard } from "@/lib/videos/billboard";
import { momentsOf, keptVideo, keptMediaId } from "@/lib/videos/moments";
import "@/lib/media/musicApp"; // registers the Music lyrics fields with the shared host
import "@/lib/media/videoCreateApp"; // registers Videos' Create data ids (recipes, making, creations)
import "@/lib/media/radioRecordings"; // adds the Recordings scope to Music's existing radio data id
import { showSaveRows } from "@/lib/media/podcastParity";
import { getProgress, getProgressMany, percentOf } from "@/lib/media/progress";
import { activeYouTubeDownloads, cancelYouTubeDownload, setSaveWindow } from "@/lib/media/youtubeSaved";
import { videoPlaylistRoutes } from "./videoPlaylists";
import { addPictureToCollection, createImageCollection, imageCollections } from "@/lib/images/collections";
import { changeVideoPlaylistMembers, videoPlaylistFor } from "@/lib/videos/playlists";
import { podcastRoutes, podcastDirectoryRows, podcastDiscoveryRows, podcastShowRows, followedIdFor, podcastShowMakeRows, podcastShowEpisodeRows, podcastShowSeasonRows, podcastTranscriptRows } from "./podcastApp";
import { radioRoutes, radioDirectoryRows, radioSavedRows, radioStationRow, radioCountryRows, radioGenreRows } from "./radioApp";
import { fetchRadioArt, radioArtCard } from "@/lib/media/radioArt";
import { radioDirectoryAllowed, radioDirectoryHasFavicon } from "@/lib/media/radioDirectory";
import { listSavedStations } from "@/lib/media/radio";
import { radioRecordingRows } from "@/lib/media/radioRecordings";
import { mediaBandOf } from "@/lib/media/band";
import { changePlaylistMembers, musicPlaylistOps, playlistFor } from "@/lib/media/musicPlaylists";
import { mediaAppAllowed, queryItems } from "@/lib/media/appHost";
import { reportKeptSongs, clearMusicSearches, musicQueueAction, recentMusicSongs, pinMusicItem, recordMusicSearch } from "@/lib/media/musicLibrary";
import { getHouseholdSettingValue } from "@/lib/settings";
import { anotherTakeFor, bodyOfVideoJob, makeAudienceOf, makeTakesFor, makeVideoFor, readMakeBody } from "@/lib/videos/make";
import { makePictureFor, readPictureMakeBody } from "@/lib/pictures/make";
import { getPictureJob } from "@/lib/pictures/jobs";
import { cancelPictureJob } from "@/lib/pictures/jobs";
import { trashFile } from "@/lib/libraryTrash";
import { makeItMaxBody } from "@/lib/videos/editTool";
import { startSpatialSound } from "@/lib/videos/spatialStart";
import { addCredits, addTitle, burnCaptions, makeCaptions, saveCaptionText } from "@/lib/videos/captionsPage";
import { makeThisOneBetter, makeAgainHigher, defaultBetterDeps } from "@/lib/videos/draftFirst";
import { isReshape, startReshape, startSharpen, startSplit, startClipCreation, startColorize, EXTEND_MAX_CHARS, NEXT_SHOTS } from "@/lib/videos/clipEditStart";
import { ceilingFor, resumeLongTake, startLongTake, takeProgress } from "@/lib/videos/longTake";
import { startVoiceover } from "@/lib/videos/voiceoverStart";
import { startSwap } from "@/lib/videos/swapStart";
import { latestStudioProject, markStudioPieceStarted, openStudioProject, saveStudioProject, studioAdd } from "@/lib/videos/studio";
import { FILM_PAGE_ACTIONS, filmPageAction } from "@/lib/films/pageFilm";
import { deleteSavedTemplate, renameSavedTemplate, saveTemplate, shareSavedTemplate, SAVED_NOT_FOUND_LINE } from "@/lib/media/savedTemplateActions";
import { templateNameFromWords } from "@/lib/media/templateName";
import { startStudioExport } from "@/lib/videos/studioExport";
import { planClips } from "@/lib/videos/planClips";
import { makeStudioNleExport } from "@/lib/videos/studioNleExport";
import { setFavoriteFile } from "@/lib/videos/favorites";
import { listLibrary } from "@/lib/library";
import { meetsMinRole } from "@/lib/plugins";
import { adultMarkJobBody } from "@/lib/adultMarkRoute";
import { videoJobLockState, LOCKED_START_LINE } from "@/lib/videos/lock";
import { cancelVideoJob, getVideoJobByFileFor, getVideoJobFor, setVideoJobHidden } from "@/lib/videos/jobs";
import { editMediaItem } from "@/lib/media/mediaEdit";
import { saveMediaCover } from "@/lib/media/mediaCover";
import { lookupLyricsFor } from "@/lib/media/lyricsAction";
import { requestRealign } from "@/lib/music/libraryAlign";
import { previewEpisodeView, previewPodcastFeed } from "@/lib/media/podcasts";
import { musicPlaylistAction, startMusicQueue, coerceNumber, mediaAppData, saveProgress, setListed, setWatchlist, changeVideoCreationShare, changeMusicCreationShare, MEDIA_APP_IDS, itemViewFor, madeFileFor, type DataParams, type MediaAppId } from "@/lib/media/appHost";

import { catchUp, createFollow, pausePersonFollows, removeFollow, saveNow, startSave, updateFollow, mediaFetchResponse } from "@/lib/media/youtubeSaved";
import { FollowBody, FollowCountBody, FollowPatch, FollowPauseBody, FollowWindowBody, SHARED_SCREEN_LINE } from "@/lib/media/youtubeBody";
import { setNoSkipChannel } from "@/lib/media/youtubeExtras";
import { filterWebVideos, onSharedScreen, watchFlags, webVideoExportRoute, webVideoGuard, type WebVideoEnv, webWatchEntry } from "@/lib/media/webWatch";
import { storedWebVideo, lookupWebVideo } from "@/lib/media/webVideos";
import { webVideoLookup } from "@/lib/media/youtubeLookup";
import { knownWebVideo, setOwnAutoplay } from "@/lib/media/youtubeBrowse";
import { knownYouTubeMusic, searchYouTubeMusic, matchYouTubeMusicSong, saveYouTubeMusic, removeYouTubeMusic, youtubeMusicArt, youtubeMusicSearchRows, youtubeMusicSearchGroups, youtubeMusicBrowseSongs, youtubeMusicArtistAlbums, youtubeMusicCollectionHeader, youtubeMusicCollectionTracks, youtubeMusicStreamUrl, youtubeMusicRadioPage, saveYouTubeMusicStation, savedYouTubeMusicStations, removeYouTubeMusicStation, savedYouTubeMusicSongs, offlineYouTubeMusicSongs, importYouTubeMusicPlaylist, saveYouTubeMusicOffline, saveYouTubeMusicStationOffline, blockYouTubeMusic, unblockYouTubeMusic, blockedYouTubeMusic, youtubeMusicExplore, youtubeMusicGenre, youtubeMusicStationPreview, shareYouTubeMusicStation, youtubeMusicStationHeader } from "@/lib/media/youtubeMusic";
import { serveBytes } from "@/lib/media/serve";
import { isAdultBand, audienceBand, isGuestRole } from "@/lib/audience";
import { lookupWebVideoItem } from "@/lib/media/webVideos";
import { importFollows, exportFollows } from "@/lib/media/youtubePortability";
import { youtubeHistory, clearYoutubeHistory } from "@/lib/videos/history";
import { transcribeJob } from "@/lib/transcripts/stack";
import { createTranscript } from "@/lib/transcripts/store";
import { meterYoutubeBody } from "@/lib/media/byteMeter";
import { removeItem, restoreWebVideo } from "@/lib/media/items";

type Body = Record<string, unknown>;

/** VIDEO-STUDIO-07: Another take and Make it Max on a clip the Studio exported. */
const EDITED_CLIP_LINE = "This clip was made by editing others, so it has no words to make again. Open the original clip and try there.";

/** Which browser or device is asking: the paired device, else the hashed session (the key progress already uses). */
function deviceKeyOf(c: Context): string {
  const deviceId = c.get("deviceId") as string | undefined;
  return deviceId ? `d:${deviceId}` : `s:${hashSessionToken(getCookie(c, "session") ?? "-")}`;
}

function paramsOf(body: Body): DataParams {
  return {
    id: typeof body.id === "string" ? body.id : undefined,
    list: typeof body.list === "string" ? body.list : undefined,
    scope: typeof body.scope === "string" && body.scope !== "" ? body.scope : undefined,
    channel: typeof body.channel === "string" && body.channel !== "" ? body.channel : undefined,
    query: typeof body.query === "string" ? body.query.slice(0, 120) : typeof body.q === "string" ? body.q.slice(0, 120) : undefined,
    series: typeof body.series === "string" ? body.series : undefined,
    season: coerceNumber(body.season),
    genre: typeof body.genre === "string" ? body.genre : undefined,
    status: typeof body.status === "string" ? body.status : undefined,
    copy: typeof body.copy === "string" ? body.copy : undefined,
    length: typeof body.length === "string" ? body.length : undefined,
    within: typeof body.within === "string" ? body.within : undefined,
    show: typeof body.show === "string" ? body.show : undefined,
    filter: typeof body.filter === "string" && body.filter !== "" ? body.filter : undefined,
    group: typeof body.group === "string" && body.group !== "" ? body.group : undefined,
    order: typeof body.order === "string" && body.order !== "" ? body.order : undefined,
    year: coerceNumber(body.year),
    view: typeof body.view === "string" && body.view !== "" ? body.view : undefined,
    type: typeof body.type === "string" && body.type !== "" ? body.type : undefined,
    sort: typeof body.sort === "string" && body.sort !== "" ? body.sort : undefined,
    kind: typeof body.kind === "string" && body.kind !== "" ? body.kind : undefined,
    favorites: body.favorites === true || body.favorites === "true",
    hidden: body.hidden === true || body.hidden === "true",
    limit: coerceNumber(body.limit),
    after: typeof body.after === "string" && body.after !== "" ? body.after.slice(0, 4000) : undefined,
  };
}

/** A page that asks for a few rows (a billboard's six slides) gets at most that many. */
function withLimit<T>(body: Record<string, unknown>, rows: T[]): T[] {
  const limit = Number(body.limit);
  return Number.isInteger(limit) && limit > 0 ? rows.slice(0, Math.min(limit, 200)) : rows;
}

/** One media app's routes. `data/:dataId` serves the package's `contributes.data[]` ids; `progress`, `watch-later` and `like` are its actions. */
export function createMediaAppRoutes(appId: MediaAppId) {
  const routes = apiRouter();
  // AUDIT-DUP-ROUTES-01: one gate per path prefix; a person without the app is refused here, never passed to the next router.
  gateMediaApp(routes, appId, ["/data/*", "/actions/*", "/progress", "/watchlist", "/playlist", "/queue", "/watch-later", "/like", ...(appId === "audio" ? ["/library/*", "/radio/*", "/pin", "/recent-searches", "/recent-songs", "/offline", "/youtube-music/*"] : []), ...(appId === "video" ? ["/playlists/*", "/history/*", "/picks/*", "/moment", "/moment/*", "/follows", "/follows/*", "/account", "/account/*", "/watch-flags", "/video/*", "/youtube-music-save/*", "/live/*", "/downloads", "/downloads/*", "/offline/*", "/not-interested"] : [])]);
  if (appId === "video") routes.post("/watch-flags", requireAuth, async (c) => {
    if (onSharedScreen(c.get("deviceId"))) return c.json({ error: "Open this on your own screen to change autoplay." }, 403);
    const body = await jsonBody(c);
    setOwnAutoplay(c.get("person").id, !(body.on === false || body.on === "false"));
    return c.json({ ok: true as const }, 200);
  });
  // The sound of a video, kept as a song in the person's Audio library. The web video gate first.
  if (appId === "video") routes.post("/youtube-music-save/:videoId", requireAuth, webVideoGuard((id) => webVideoLookup(id) ?? knownWebVideo(id) ?? knownYouTubeMusic(id)), (c) => {
    const saved = getHouseholdSettingValue("youtube.enabled") === true && !onSharedScreen(c.get("deviceId")) ? saveYouTubeMusic(c.get("person"), c.req.param("videoId")!, { video: c.get("webVideo") }) : null;
    return saved ? c.json({ id: saved }, 200) : c.json({ error: "That song could not be saved. Check that you can use Audio, then try again." }, 404);
  });
  // One Short's stream, opened when the player fetches it. The watch gate is the same as the watch page's; a shared screen gets nothing.
  if (appId === "video") routes.get("/video/:videoId/short", requireAuth, webVideoGuard((id) => webVideoLookup(id) ?? knownWebVideo(id)), async (c) => {
    const { youtubeWatchData } = await import("@/routes/youtube");
    const id = c.req.param("videoId");
    // The feed is empty for a child or teen, so a Short's own address is closed to them too.
    const watch = !isAdultBand(audienceBand(c.get("person"))) || onSharedScreen(c.get("deviceId")) || !/^[A-Za-z0-9_-]{11}$/.test(id) ? null : await youtubeWatchData(c.get("person"), c.get("deviceId"), id);
    return watch && "src" in watch && typeof watch.src === "string" ? c.redirect(watch.src, 302) : c.json({ error: "This Short cannot be played here." }, 404);
  });
  if (appId === "video") routes.get("/watch-flags", requireAuth, (c) => c.json(watchFlags({ person: c.get("person"), shared: onSharedScreen(c.get("deviceId")) }), 200));
  if (appId === "video") {
    routes.get("/downloads", requireAuth, (c) => {
      const actor = c.get("person");
      if (isGuestRole(actor.role) || !isAdultBand(audienceBand(actor))) return c.json({ error: "An adult can view active YouTube downloads." }, 403);
      return c.json(activeYouTubeDownloads(actor), 200);
    });
    routes.post("/downloads/:id/cancel", requireAuth, async (c) => {
      const actor = c.get("person");
      if (isGuestRole(actor.role) || !isAdultBand(audienceBand(actor))) return c.json({ error: "An adult can stop YouTube downloads." }, 403);
      if (onSharedScreen(c.get("deviceId"))) return c.json({ error: SHARED_SCREEN_LINE }, 403);
      const cancelled = await cancelYouTubeDownload(actor, c.req.param("id"));
      return cancelled ? c.json({ ok: true as const }, 200) : c.json({ error: "That download is no longer running. Reload Offline and try again." }, 404);
    });
    const exportRoutes = webVideoExportRoute(lookupWebVideo, async (c) => {
      const person = c.get("person");
      if (isGuestRole(person.role) || !isAdultBand(audienceBand(person)) || onSharedScreen(c.get("deviceId"))) return c.json({ error: "Video export is available to adults on a private screen." }, 403);
      const body = await jsonBody(c);
      const quality = body.quality;
      if (!(quality === "360" || quality === "480" || quality === "720" || quality === "1080")) return c.json({ error: "Choose 360, 480, 720, or 1080 quality." }, 400);
      try {
        return await mediaFetchResponse({ url: `https://www.youtube.com/watch?v=${c.req.param("videoId")}`, kind: "video", quality, playlist: false, person_initiated: true }, async (entries) => {
          const entry = entries.find((candidate) => candidate.id === c.req.param("videoId"));
          if (!entry?.path) throw new Error("Home could not find the exported video file. Try again later.");
          const file = Bun.file(entry.path);
          const extension = entry.ext === "webm" ? "webm" : "mp4";
          const response = serveBytes(file, entry.ext === "webm" ? "video/webm" : "video/mp4", c.req.header("Range"), { headers: { "content-disposition": `attachment; filename="youtube-${c.req.param("videoId")}.${extension}"`, "cache-control": "private, no-store", "x-content-type-options": "nosniff" } });
          return meterYoutubeBody(response, person, file.size, c.get("webVideo").durationS ?? null);
        });
      } catch (error) {
        return c.json({ error: error instanceof Error ? error.message : "The video could not be exported. Try again later." }, 502);
      }
    }, (c) => c.json({ qualities: ["360", "480", "720", "1080"] }, 200));
    routes.route("/", exportRoutes);
    // The recording routes again, at an address a page's action may name.
    routes.route("/live", youtubeLiveRoutes);
    routes.post("/offline/:videoId/restore", requireAuth, webVideoGuard(webVideoLookup) as never, (c) => {
      const actor = c.get("person");
      if (onSharedScreen(c.get("deviceId"))) return c.json({ error: SHARED_SCREEN_LINE }, 403);
      if (isGuestRole(actor.role)) return c.json({ error: "An adult can bring back saved videos." }, 403);
      return restoreWebVideo(actor, c.req.param("videoId") ?? "") ? c.json({ ok: true as const }, 200) : c.json({ error: "That video is no longer in the trash. Save it again from its page." }, 404);
    });
    routes.delete("/offline/:videoId", requireAuth, webVideoGuard(webVideoLookup) as never, (c) => {
      const actor = c.get("person");
      if (onSharedScreen(c.get("deviceId"))) return c.json({ error: SHARED_SCREEN_LINE }, 403);
      if (isGuestRole(actor.role)) return c.json({ error: "An adult can remove saved videos." }, 403);
      const item = queryItems(actor, "video").find((row) => row.external?.extractor === "youtube" && row.external.id === c.req.param("videoId"));
      return item && removeItem(item.id) ? c.json({ ok: true as const }, 200) : c.json({ error: "That saved video is not available. Reload the offline list and try again." }, 404);
    });
  }

  // A screen the whole room sees gets no one's saved web videos.
  if (appId === "video") routes.post("/data/library", requireAuth, async (c, next) => {
    const body = await jsonBody(c);
    if (typeof body.scope === "string" && body.scope.startsWith("youtube-") && onSharedScreen(c.get("deviceId"))) return c.json([] as never, 200);
    if (body.scope === "youtube-next") {
      const { upNextRows } = await import("@/lib/media/youtubeUpNext");
      const person = c.get("person");
      const videoId = typeof body.id === "string" ? body.id : "";
      const rows = await upNextRows(person, c.get("deviceId") as string | undefined, videoId);
      return c.json(applyPromotionChoice(person, rows, (row) => `youtube:${row.id}`) as never, 200);
    }
    return next();
  });
  if (appId === "video") routes.post("/history/youtube/clear", requireAuth, async (c) => {
    const result = clearYoutubeHistory(c.get("person"), onSharedScreen(c.get("deviceId")));
    return result.ok ? c.json({ ok: true, removed: result.value.removed }, 200) : refuseWith(c, result);
  });
  // MEDIA-ONLINE-01: a screen the whole room sees gets no one's save targets or follow list.
  if (appId === "video") routes.post("/data/channels", requireAuth, async (c, next) => {
    const body = await jsonBody(c);
    if (body.scope === "youtube-admin-actions") {
      if (onSharedScreen(c.get("deviceId"))) return c.json([] as never, 200);
      const role = c.get("person").role;
      return c.json((role === "owner" || role === "admin") ? [{ id: "youtube-export", label: "Export saved videos to media server" }] as never : [] as never, 200);
    }
    if (body.scope === "youtube-personal-settings") {
      const person = c.get("person");
      if (person.role === "child") return c.json([] as never, 200);
      const parts = { ad: "Ads", sponsor: "Sponsor messages", bumper: "Bumpers", selfpromo: "Self-promotion", intro: "Intros", outro: "Endings", recap: "Recaps", filler: "Off-topic parts", interaction: "Like and subscribe reminders", preview: "Previews", music_offtopic: "Talk in music videos" };
      const rows: Array<Record<string, unknown>> = Object.entries(parts).map(([kind, title]) => {
        const key = `youtube.skip.${kind}`;
        const value = youtubeChoice<string>(person.id, key, kind === "music_offtopic" && !isAdultBand(audienceBand(person)) ? "off" : "skip");
        return { id: key, key, title, value: value === "off" ? "Played. Change to skip them." : "Skipped for you. Change to play them.", next: value === "off" ? "skip" : "off" };
      });
      const titleMode = youtubeChoice<string>(person.id, "youtube.titles.mode", "original");
      rows.push({ id: "youtube.titles.mode", key: "youtube.titles.mode", title: "Video titles", value: titleMode === "original" ? "As the uploader wrote them. Change to tidy them up." : "Tidied up. Change to see the originals.", next: titleMode === "original" ? "cleaned" : "original" });
      const autoplay = youtubeChoice(person.id, "youtube.shorts_autoplay", true);
      rows.push({ id: "youtube.shorts_autoplay", key: "youtube.shorts_autoplay", title: "Shorts autoplay", value: autoplay ? "On. Change to turn it off." : "Off. Change to turn it on.", next: String(!autoplay) });
      const promotionMode = youtubeChoice<string>(person.id, "media.promotion.mode", "label");
      const promotionOrder = ["label", "lower", "hide"] as const;
      const promotionText = { label: "Marked with a label.", lower: "Moved lower in lists.", hide: "Hidden." };
      rows.push({ id: "media.promotion.mode", key: "media.promotion.mode", title: "Videos that sell one product", value: `${promotionText[promotionMode as keyof typeof promotionText] ?? promotionText.label} Change to pick another.`, next: promotionOrder[(promotionOrder.indexOf(promotionMode as (typeof promotionOrder)[number]) + 1) % promotionOrder.length] });
      return c.json(rows as never, 200);
    }
    if (body.scope === "youtube-qualities") {
      const ceiling = Number(getHouseholdSettingValue("youtube.max_height") ?? 1080);
      const id = typeof body.id === "string" ? body.id : "";
      if (!await webWatchEntry(c.get("person"), c.get("deviceId"), id, webVideoLookup)) return c.json([] as never, 200);
      return c.json([360, 480, 720, 1080, 1440, 2160].filter((height) => height <= ceiling).map((height) => ({ id, height, label: `${height}p` })) as never, 200);
    }
    if (body.scope === "youtube-watch" || body.scope === "youtube-watch-problem" || body.scope === "youtube-watch-audio") {
      const person = c.get("person");
      const { youtubeWatchData, youtubeWatchProblemData } = await import("@/routes/youtube");
      const id = typeof body.id === "string" ? body.id : "";
      const device = c.get("deviceId") as string | undefined;
      const height = coerceNumber(body.height), t = coerceNumber(body.t);
      const audio = typeof body.audio === "string" && /^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})?$/.test(body.audio) ? body.audio : undefined;
      if (body.scope === "youtube-watch-problem") return c.json(await youtubeWatchProblemData(person, device, id, height, t, audio) as never, 200);
      const row = await youtubeWatchData(person, device, id, height, t, audio);
      if (body.scope === "youtube-watch-audio") return c.json((row?.audio_options ?? []) as never, 200);
      const queued = row && typeof body.list === "string" ? await playlistNext(person, body.list, id, device) : null;
      return c.json(row ? (queued ? { ...row, up_next: queued } : row) : [], 200);
    }
    if (body.scope === "youtube-summary") {
      const person = c.get("person");
      const video = await webWatchEntry(person, c.get("deviceId"), typeof body.id === "string" ? body.id : "", webVideoLookup);
      if (!video) return c.json([] as never, 200);
      const answer = await askAboutVideo({ person, video, question: "What is this video about?" });
      return c.json([{ id: "summary", title: "AI summary", text: answer.summary ?? "A summary is not available for this video yet." }] as never, 200);
    }
    if (body.scope === "youtube-starting") {
      const person = c.get("person");
      const id = typeof body.id === "string" ? body.id : "";
      if (!await webWatchEntry(person, c.get("deviceId"), id, webVideoLookup)) return c.json([] as never, 200);
      const { youtubeStarting } = await import("@/routes/youtube");
      const held = await youtubeStarting(person, c.get("deviceId"), id, coerceNumber(body.height), coerceNumber(body.t));
      return c.json((held ? [{ id: "starting", title: "Starting in a few seconds", state: "starting" }] : []) as never, 200);
    }
    if (body.scope === "youtube-live-record" || body.scope === "youtube-live-stop") {
      const person = c.get("person");
      const id = typeof body.id === "string" ? body.id : "";
      if (!await webWatchEntry(person, c.get("deviceId"), id, webVideoLookup)) return c.json([] as never, 200);
      const { youtubeIsLive } = await import("@/routes/youtube");
      const { youtubeRecordingOf } = await import("@/routes/youtubeLive");
      const recording = youtubeRecordingOf(id, person.id);
      if (body.scope === "youtube-live-stop") return c.json((recording ? [{ id: "stop", video: id, recording, title: "Stop recording", text: "Recording now" }] : []) as never, 200);
      return c.json((!recording && await youtubeIsLive(person, c.get("deviceId"), id) ? [{ id: "record", video: id, title: "Record this live video", text: "Live now" }] : []) as never, 200);
    }
    if (body.scope === "youtube-transcript") {
      const person = c.get("person");
      const id = typeof body.id === "string" ? body.id : "";
      const video = await webWatchEntry(person, c.get("deviceId"), id, webVideoLookup);
      if (!video) return c.json([] as never, 200);
      const stack = getStackClient();
      try {
        const session = await stack.youtubeSession?.({ video: id, audience: isAdultBand(audienceBand(person)) ? "adult" : "child" });
        if (!session || session.live) return c.json([] as never, 200);
        const transcript = await stack.youtubeTranscript!(session.session, {});
        return c.json(transcript.cues.map((cue) => ({ start_s: cue.start_s, text: cue.text })) as never, 200);
      } catch {
        return c.json([] as never, 200);
      }
    }
    if (body.scope === "youtube-ask") {
      const person = c.get("person");
      const id = typeof body.id === "string" ? body.id : "";
      const video = await webWatchEntry(person, c.get("deviceId"), id, webVideoLookup);
      if (!video) return c.json([] as never, 200);
      const question = typeof body.question === "string" ? body.question.trim().slice(0, 2000) : "";
      const saved = queryItems(person, "video").find((item) => item.external?.extractor === "youtube" && item.external.id === id);
      const progress = saved ? getProgress(person.id, saved.id) : null;
      const position = progress && "seconds" in progress.position ? progress.position.seconds : 0;
      const answer = await askAboutVideo({ person, video, ...(question ? { question } : {}), position_s: position });
      return c.json([
        ...(answer.summary ? [{ id: "summary", title: "Summary", text: answer.summary }] : []),
        ...(question ? [{ id: "answer", title: "Answer", text: answer.answer ?? "An answer is not available yet." }] : []),
        ...(answer.recap ? [{ id: "recap", title: "Recap", text: answer.recap }] : []),
      ] as never, 200);
    }
    if (body.scope === "youtube-ask-moments") {
      const person = c.get("person");
      const id = typeof body.id === "string" ? body.id : "";
      const video = await webWatchEntry(person, c.get("deviceId"), id, webVideoLookup);
      if (!video) return c.json([] as never, 200);
      const question = typeof body.question === "string" ? body.question.trim().slice(0, 2000) : "";
      const saved = queryItems(person, "video").find((item) => item.external?.extractor === "youtube" && item.external.id === id);
      const progress = saved ? getProgress(person.id, saved.id) : null;
      const position = progress && "seconds" in progress.position ? progress.position.seconds : 0;
      const answer = await askAboutVideo({ person, video, ...(question ? { question } : {}), position_s: position });
      return c.json(answer.moments.map((moment, index) => ({ id: `moment-${index}`, title: `${Math.floor(moment.seconds / 60)}:${String(moment.seconds % 60).padStart(2, "0")} ${moment.text}`, seconds: moment.seconds })) as never, 200);
    }
    if (body.scope === "youtube-worth") {
      const person = c.get("person");
      const id = typeof body.id === "string" ? body.id : "";
      const video = await webWatchEntry(person, c.get("deviceId"), id, webVideoLookup);
      if (!video) return c.json([] as never, 200);
      const fetched = await transcriptFor(person, video);
      return c.json(fetched ? await worthWithPromotion(person, `youtube:${id}`, { title: video.title, description: video.description ?? undefined, duration: fetched.duration, cues: fetched.cues }) : [] as never, 200);
    }
    if (body.scope === "youtube-study") {
      const person = c.get("person");
      const id = typeof body.id === "string" ? body.id : "";
      const video = await webWatchEntry(person, c.get("deviceId"), id, webVideoLookup);
      if (!video) return c.json([] as never, 200);
      const fetched = await transcriptFor(person, video);
      return c.json(fetched ? await studyRows(person, { title: video.title, description: video.description ?? undefined, duration: fetched.duration, cues: fetched.cues }) : [] as never, 200);
    }
    if (body.scope === "youtube-clips") {
      const person = c.get("person");
      const id = typeof body.id === "string" ? body.id : "";
      const video = await webWatchEntry(person, c.get("deviceId"), id, webVideoLookup);
      if (!video) return c.json([] as never, 200);
      const fetched = await transcriptFor(person, video);
      return c.json(fetched ? await clipsRows(person, { title: video.title, description: video.description ?? undefined, duration: fetched.duration, cues: fetched.cues }) : [] as never, 200);
    }
    if (body.scope === "youtube-saved-moments") {
      const person = c.get("person");
      const id = typeof body.id === "string" ? body.id : "";
      const saved = queryItems(person, "video").find((item) => item.external?.extractor === "youtube" && item.external.id === id);
      if (!saved || onSharedScreen(c.get("deviceId"))) return c.json([] as never, 200);
      return c.json(momentsOf(person, saved.id).map((moment) => ({ id: `${saved.id}-${moment.at_s}`, title: moment.label, seconds: moment.at_s })) as never, 200);
    }
    if (typeof body.scope === "string" && body.scope.startsWith("youtube-") && onSharedScreen(c.get("deviceId"))) return c.json([] as never, 200);
    return next();
  });
  if (appId === "video") routes.post("/actions/personal-video-setting", requireAuth, async (c) => {
    const person = c.get("person");
    if (person.role === "child") return c.json({ error: "Ask an adult to change YouTube settings." }, 403);
    const body = await jsonBody(c);
    const key = typeof body.key === "string" ? body.key : "";
    const value = body.value;
    const allowed = new Set(["youtube.skip.ad", "youtube.skip.sponsor", "youtube.skip.bumper", "youtube.skip.selfpromo", "youtube.skip.intro", "youtube.skip.outro", "youtube.skip.recap", "youtube.skip.filler", "youtube.skip.interaction", "youtube.skip.preview", "youtube.skip.music_offtopic", "youtube.titles.mode", "youtube.shorts_autoplay", "media.promotion.mode"]);
    if (!allowed.has(key)) return c.json({ error: "That YouTube setting is not available." }, 400);
    if (key.startsWith("youtube.skip.") && value !== "off" && value !== "skip") return c.json({ error: "Choose whether to skip this part or play it." }, 400);
    if (key === "youtube.titles.mode" && value !== "original" && value !== "cleaned") return c.json({ error: "Choose original or cleaned." }, 400);
    if (key === "youtube.shorts_autoplay" && !["true", "false", true, false].includes(value as never)) return c.json({ error: "Choose on or off." }, 400);
    if (key === "media.promotion.mode" && value !== "label" && value !== "lower" && value !== "hide") return c.json({ error: "Choose label, lower or hide." }, 400);
    setYouTubeChoice(person.id, key, key === "youtube.shorts_autoplay" ? value === "true" || value === true : value);
    return c.json({ ok: true }, 200);
  });

  if (appId === "video") routes.post("/actions/youtube-speed/:videoId", requireAuth, webVideoGuard(webVideoLookup) as never, async (c) => {
    const rate = Number((await jsonBody(c)).rate);
    if (!Number.isFinite(rate) || rate < 0.25 || rate > 4) return c.json({ error: "Choose a speed from 0.25 to 4, then try again." }, 400);
    const video = (c as unknown as Context<WebVideoEnv>).var.webVideo;
    const channel = video.channelId || video.channelTitle;
    if (channel) setYouTubeChoice(c.get("person").id, channelSpeedKey(channel), rate);
    return c.json({ ok: true }, 200);
  });

  // Watch later and Like for a video Home has not saved (the Shorts player): Home keeps the person's own record of it, then the list.
  if (appId === "video") routes.post("/actions/youtube-keep/:videoId", requireAuth, webVideoGuard((id) => webVideoLookup(id) ?? knownWebVideo(id)) as never, async (c) => {
    const person = c.get("person");
    const body = await jsonBody(c);
    const list = body.list === "liked" ? "liked" : body.list === "watch_later" ? "watch_later" : null;
    if (!list) return c.json({ error: "Choose Watch later or Like, then try again." }, 400);
    if (!isAdultBand(audienceBand(person))) return c.json({ error: "Only an adult profile can do that here." }, 403);
    const video = (c as unknown as Context<WebVideoEnv>).var.webVideo;
    const item = queryItems(person, "video", { where: eq(mediaItems.externalId, video.videoId), all: true })[0] ?? keptVideo(person, video);
    if (!item) return c.json({ error: "That video is not available. Go back and choose another." }, 404);
    const on = !(body.on === false || body.on === "false");
    const done = setListed(person, "video", list, item.id, on);
    if (!done.ok) return c.json({ error: done.error }, done.status);
    if (list === "liked" && mayHaveExternalCredential(person) && youtubeAccountStatus(person.id).linked) await enqueueYouTubePush(person, on ? "like" : "unlike", video.videoId);
    return c.json({ on }, 200);
  });

  if (appId === "video") routes.post("/actions/youtube-push/:videoId", requireAuth, webVideoGuard(webVideoLookup) as never, async (c) => {
    const person = c.get("person");
    const body = await jsonBody(c);
    // A toggle sends `on`; false turns "like" into "unlike" and "subscribe" into "unsubscribe".
    const off = body.on === false || body.on === "false";
    const action = off && body.action === "like" ? "unlike" : off && body.action === "subscribe" ? "unsubscribe" : body.action;
    if (typeof action !== "string" || !PUSH_ACTIONS.includes(action as typeof PUSH_ACTIONS[number]) || !(action === "like" || action === "unlike" || action === "subscribe" || action === "unsubscribe")) return c.json({ error: "Choose like, unlike, subscribe or unsubscribe, then try again." }, 400);
    const linked = mayHaveExternalCredential(person) && youtubeAccountStatus(person.id).linked;
    // A like on a saved video is kept in Home's own Liked list, with or without a linked account.
    if (action === "like" || action === "unlike") {
      const videoId = c.req.param("videoId")!;
      const saved = queryItems(person, "video").find((item) => item.external?.extractor === "youtube" && item.external.id === videoId);
      const kept = saved ? setListed(person, "video", "liked", saved.id, action === "like") : null;
      if (kept?.ok && !linked) return c.json({ queued: false }, 200);
    }
    if (!mayHaveExternalCredential(person)) return c.json({ error: "Only an adult profile can change a linked YouTube account. Switch to your own adult profile." }, 403);
    if (!youtubeAccountStatus(person.id).linked) return c.json({ error: "There is no linked YouTube account. Open your profile's YouTube account settings and link it first." }, 403);
    // A subscription is to the channel; a like is to the video.
    const channelId = (c as unknown as Context<WebVideoEnv>).var.webVideo.channelId;
    const toChannel = action === "subscribe" || action === "unsubscribe";
    if (toChannel && !channelId?.startsWith("UC")) return c.json({ error: "Home does not know this video's channel. Follow the channel by its link first, then try again." }, 409);
    await enqueueYouTubePush(person, action as "like" | "unlike" | "subscribe" | "unsubscribe", toChannel ? channelId! : c.req.param("videoId")!);
    return c.json({ queued: true }, 200);
  });
  if (appId === "video") routes.post("/actions/export-media", requireAuth, async (c) => {
    const person = c.get("person");
    if (person.role !== "owner" && person.role !== "admin") return c.json({ error: "Only an owner or admin can export saved YouTube videos." }, 403);
    const result = await runYouTubeExport(person);
    return c.json({ ...result, message: `${result.exported} videos exported to the media server.` }, 200);
  });
  if (appId === "video") routes.post("/actions/youtube-transcribe/:videoId", requireAuth, webVideoGuard(webVideoLookup) as never, async (c) => {
    const person = c.get("person");
    if (onSharedScreen(c.get("deviceId"))) return c.json({ error: SHARED_SCREEN_LINE }, 403);
    const id = c.req.param("videoId");
    const item = queryItems(person, "video").find((candidate) => candidate.external?.extractor === "youtube" && candidate.external.id === id);
    if (!item) return c.json({ error: "That saved YouTube video is not in your library. Save it first and try again." }, 404);
    void transcribeJob(person, { item_id: item.id }).then((result) => createTranscript(person, { itemId: item.id, language: result.language || "und", segments: result.segments, speakers: result.speakers, vocabulary: result.vocabulary, provenance: { engine: result.engine ?? "stack", model_id: result.model_id ?? "unknown", source_kind: "generated" } })).catch(() => {});
    return c.json({ ok: true, queued: 1 }, 202);
  });

  if (appId === "audio") {
    routes.get("/youtube-music/skips/:videoId", requireAuth, webVideoGuard((id) => webVideoLookup(id) ?? knownYouTubeMusic(id), "audio"), async (c) => {
      try { const { youtubeMusicSkipRanges } = await import("@/routes/youtube"); return c.json(await youtubeMusicSkipRanges(c.req.param("videoId")!, c.get("person")), 200); }
      catch { return c.json([], 200); }
    });
    routes.post("/youtube-music/block", requireAuth, async (c) => {
      const body = await jsonBody(c); const shared = onSharedScreen(c.get("deviceId"));
      const result = body.kind === "song" ? blockYouTubeMusic(c.get("person"), { kind: "song", id: typeof body.id === "string" ? body.id : "" }, shared)
        : body.kind === "artist" ? blockYouTubeMusic(c.get("person"), { kind: "artist", artist_id: typeof body.artist_id === "string" ? body.artist_id : undefined, artist: typeof body.artist === "string" ? body.artist : "" }, shared) : false;
      return result ? c.json({ ok: true }, 200) : c.json({ error: "That song or artist is not available." }, shared ? 403 : 404);
    });
    routes.post("/youtube-music/blocked", requireAuth, async (c) => { const body = await jsonBody(c); const index = typeof body.index === "number" ? body.index : typeof body.index === "string" && /^\d+$/.test(body.index) ? Number(body.index) : undefined; if (index !== undefined) return c.json({ ok: unblockYouTubeMusic(c.get("person"), index, onSharedScreen(c.get("deviceId"))) }, onSharedScreen(c.get("deviceId")) ? 403 : 200); return c.json(blockedYouTubeMusic(c.get("person"), onSharedScreen(c.get("deviceId"))), 200); });
    routes.get("/youtube-music/art/:videoId", requireAuth, webVideoGuard((id) => webVideoLookup(id) ?? knownYouTubeMusic(id), "audio"), async (c) => {
      const art = await youtubeMusicArt(c.req.param("videoId")!, c.get("person"), c.get("deviceId"));
      return art ? new Response(art.bytes, { headers: { "content-type": art.contentType, "cache-control": "private, max-age=86400", "x-content-type-options": "nosniff", "cross-origin-resource-policy": "same-origin" } }) : c.body(null, 404);
    });
    // The one route that turns a song's video id into bytes: the shared web gate first (a stored video record, with its rating, wins).
    routes.get("/youtube-music/stream/:videoId", requireAuth, webVideoGuard((id) => webVideoLookup(id) ?? knownYouTubeMusic(id), "audio"), async (c) => {
      if (getHouseholdSettingValue("youtube.enabled") !== true || onSharedScreen(c.get("deviceId"))) return c.json({ error: "That song is not available." }, 404);
      const url = await youtubeMusicStreamUrl(c.get("person"), c.get("deviceId"), c.req.param("videoId")!);
      return url ? c.redirect(url, 307) : c.json({ error: "That song could not be started. Try again in a moment." }, 502);
    });
    routes.post("/youtube-music/search", requireAuth, async (c) => {
      const body = await jsonBody(c);
      if (body.radio === true) {
        try { return c.json(await youtubeMusicRadioPage(c.get("person"), c.get("deviceId"), typeof body.video_id === "string" ? body.video_id : "", typeof body.continuation === "string" ? body.continuation : undefined), 200); }
        catch (error) { return c.json({ error: error instanceof Error ? error.message : "YouTube Music radio is unavailable." }, 503); }
      }
      // A station made from a written prompt: one person-started search, and its best allowed song seeds the station.
      if (typeof body.prompt === "string") {
        const prompt = body.prompt.trim().slice(0, 120);
        if (!prompt || onSharedScreen(c.get("deviceId"))) return c.json({ error: "That station is not available." }, 403);
        try {
          const seed = (await searchYouTubeMusic(c.get("person"), c.get("deviceId"), prompt))[0];
          if (!seed) return c.json({ error: "No suitable song was found. Try another description." }, 404);
          const id = saveYouTubeMusicStation(c.get("person"), prompt.slice(0, 80), seed.id.replace(/^ytm:/, ""), c.get("deviceId"));
          return id ? c.json({ id, title: prompt.slice(0, 80), seed: seed.id }, 200) : c.json({ error: "That station could not be saved." }, 404);
        } catch (error) { return c.json({ error: error instanceof Error ? error.message : "YouTube Music search is unavailable." }, 503); }
      }
      if (body.match === true) {
        try { return c.json({ item: await matchYouTubeMusicSong(c.get("person"), c.get("deviceId"), { title: typeof body.title === "string" ? body.title : "", artist: typeof body.artist === "string" ? body.artist : "", duration: typeof body.duration === "number" ? body.duration : null }) }, 200); }
        catch (error) { return c.json({ error: error instanceof Error ? error.message : "YouTube Music matching is unavailable." }, 503); }
      }
      try { return c.json({ items: await searchYouTubeMusic(c.get("person"), c.get("deviceId"), typeof body.query === "string" ? body.query : "") }, 200); }
      catch (error) { return c.json({ error: error instanceof Error ? error.message : "YouTube Music search is unavailable." }, 503); }
    });
    routes.post("/youtube-music/prepare/:videoId", requireAuth, webVideoGuard((id) => knownYouTubeMusic(id), "audio"), async (c) => {
      if (getHouseholdSettingValue("youtube.enabled") !== true || onSharedScreen(c.get("deviceId")) || !mediaAppAllowed(c.get("person"), "audio")) return c.body(null, 204);
      const id = c.req.param("videoId")!;
      return await youtubeMusicStreamUrl(c.get("person"), c.get("deviceId"), id) ? c.body(null, 204) : c.body(null, 404);
    });
    routes.post("/youtube-music/import", requireAuth, async (c) => {
      const body = await jsonBody(c);
      try {
        const result = await importYouTubeMusicPlaylist(c.get("person"), c.get("deviceId"), typeof body.text === "string" ? body.text : "");
        if (!result.id) return c.json({ ...result, error: "No song on that list was found. Write one song a line as Artist - Title, then try again." }, 404);
        return c.json({ ...result, message: result.unmatched.length ? `Added ${result.added} songs. Not found: ${result.unmatched.join("; ")}` : `Added ${result.added} songs` }, 200);
      } catch (error) { return c.json({ error: error instanceof Error ? error.message : "The list could not be imported." }, 503); }
    });
    routes.post("/youtube-music/save", requireAuth, async (c) => {
      const body = await jsonBody(c), id = typeof body.id === "string" ? body.id : "";
      if (body.share === true) {
        if (onSharedScreen(c.get("deviceId"))) return c.json({ error: SHARED_SCREEN_LINE }, 403);
        const ok = shareYouTubeMusicStation(c.get("person"), id, typeof body.person_id === "string" ? body.person_id : null, body.off === true);
        return ok ? c.json({ ok: true }, 200) : c.json({ error: "Only the station owner can share it." }, 403);
      }
      if (body.station === true) { const saved = saveYouTubeMusicStation(c.get("person"), typeof body.name === "string" ? body.name : "", id.replace(/^ytm:/, ""), c.get("deviceId")); return saved ? c.json({ id: saved }, 200) : c.json({ error: "That station is not available." }, 404); }
      const saved = saveYouTubeMusic(c.get("person"), id);
      return saved ? c.json({ id: saved }, 200) : c.json({ error: "That song is not available." }, 404);
    });
    routes.post("/youtube-music/remove", requireAuth, async (c) => {
      const body = await jsonBody(c), id = typeof body.id === "string" ? body.id : "";
      if (body.station === true) return removeYouTubeMusicStation(c.get("person"), id) ? c.json({ removed: true }, 200) : c.json({ error: "That station is not in your list." }, 404);
      return removeYouTubeMusic(c.get("person"), id) ? c.json({ removed: true }, 200) : c.json({ error: "That song is not in your library." }, 404);
    });
    routes.post("/youtube-music/offline/:videoId", requireAuth, webVideoGuard((id) => knownYouTubeMusic(id), "audio"), async (c) => {
      const body = await jsonBody(c), id = c.req.param("videoId")!;
      if (body.station === true) {
        const result = await saveYouTubeMusicStationOffline(c.get("person"), id.replace(/^ytm:/, ""), c.get("deviceId"));
        return c.json(result, result.error ? 503 : 200);
      }
      const result = await saveYouTubeMusicOffline(c.get("person"), id, c.get("deviceId"));
      return c.json(result, result.ok ? 200 : result.quiet ? 503 : 404);
    });
    const radio = radioRoutes();
    radio.get("/art", requireAuth, async (c, next) => {
    const person = c.get("person");
    const address = c.req.query("u") ?? "";
    const normalizedAddress = address.replace(/^http:\/\//i, "https://");
    const saved = listSavedStations(person).some((station) => station.favicon === normalizedAddress);
    if (!saved) {
      if (!radioDirectoryAllowed({ band: mediaBandOf(person) }, getHouseholdSettingValue("radio.directory.enabled") === true)) return c.body(null, 403);
      if (!radioDirectoryHasFavicon(normalizedAddress)) return c.body(null, 404);
    }
    const art = (await fetchRadioArt(normalizedAddress)) ?? radioArtCard(c.req.query("n") ?? "");
    return new Response(art.bytes, { status: 200, headers: { "content-type": art.type, "cache-control": "private, max-age=86400", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'", "cross-origin-resource-policy": "same-origin" } });
    });
    radio.get("/card", requireAuth, async (c, next) => {
      const art = radioArtCard(c.req.query("n") ?? "");
      return new Response(art.bytes, { status: 200, headers: { "content-type": art.type, "cache-control": "private, max-age=86400", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'", "cross-origin-resource-policy": "same-origin" } });
    });
    routes.route("/radio", radio);
  }

  routes.post("/data/:dataId", requireAuth, async (c, next) => {
    const person = c.get("person");
    // NEWS-00 review: a data id a raised page binds needs that page's floor; ids the media host serves that no page binds stay under the host's own rules.
    const isRadioDirectoryScope = appId === "audio" && c.req.param("dataId") === "radio";
    if (!appRouteAllowed(person, appId, "data", c.req.param("dataId"), undefined, "open")) return next();
    // PODCAST-PORT-01: the directory is a network lookup, so it is answered here (async) beside the sync host data. Same gates as its routes.
    if (appId === "podcasts" && c.req.param("dataId") === "directory") {
      const body = await jsonBody(c);
      if (body.scope === "show") {
        const rows = await podcastShowRows(person, typeof body.id === "string" ? body.id : "", "show") as Array<{ followed?: boolean }>;
        // PODCAST-PARITY-01: the page's Follow and Following billboards each ask for their own state; the other draws nothing.
        return c.json((body.follow === "yes" ? rows.filter((row) => row.followed === true) : body.follow === "no" ? rows.filter((row) => row.followed !== true) : rows) as never, 200);
      }
      if (body.scope === "show-episodes") {
        const rows = await podcastShowEpisodeRows(person, typeof body.id === "string" ? body.id : "", { sort: body.sort, season: body.season, limit: body.limit, after: body.after, filter: body.filter }) as Array<Record<string, unknown>>;
        // SHOW-FAST-01: the rows already came through the person's gated item query and carry their own queue, played and skip fields, so nothing is looked up again per row
        // (it was about ten queries an episode): the saved places come in one batch, and a long description is trimmed, because the list only shows a line or two.
        const ids = rows.flatMap((row) => typeof row.id === "string" && !row.id.includes("#") ? [row.id] : []);
        const places = new Map(getProgressMany(person.id, ids).map((entry) => [entry.media_id, entry]));
        const shaped = rows.map((row) => {
          const seen = typeof row.id === "string" ? places.get(row.id) : undefined;
          const duration = Number(row.duration_s ?? 0);
          const value = seen ? percentOf(seen.position, seen.duration_s ?? (duration || null)) : null;
          return { ...row, meta: [row.date, row.channel].filter(Boolean).join(" · "), summary: String(row.summary ?? "").slice(0, 300), thumbnail: row.thumbnail ?? null, duration_s: duration,
            progress: value === null ? 0 : Math.max(0, Math.min(1, value / 100)), can_queue: row.can_queue === true, can_mark_played: row.can_mark_played === true, can_save: row.can_save === true };
        });
        // Apple's "Filtered by: Unplayed": only the episodes not yet played.
        return c.json((body.filter === "unplayed" ? shaped.filter((row) => Boolean((row as { unplayed?: unknown }).unplayed)) : shaped) as never, 200);
      }
      // APPS-PARITY: the player's transcript reader (rows {start_s, text}); publisher text is fetched on request, same guard and rate limit as the transcript route.
      if (body.scope === "transcript") return c.json(await podcastTranscriptRows(person, typeof body.id === "string" ? body.id : "") as never, 200);
      if (body.scope === "show-saved") return c.json(showSaveRows(person, followedIdFor(person, typeof body.id === "string" ? body.id : "")) as never, 200);
      if (body.scope === "show-make") return c.json(await podcastShowMakeRows(person, typeof body.id === "string" ? body.id : "") as never, 200);
      if (body.scope === "show-seasons") return c.json(await podcastShowSeasonRows(person, typeof body.id === "string" ? body.id : "") as never, 200);
      if (["categories", "trending", "recommended", "genre"].includes(String(body.scope))) return c.json(withLimit(body, await podcastDiscoveryRows(person, String(body.scope), typeof body.genre === "string" ? body.genre : undefined)) as never, 200);
      return c.json(withLimit(body, await podcastDirectoryRows(person, typeof body.q === "string" ? body.q : "", typeof body.scope === "string" ? body.scope : "search", typeof body.shelf === "string" ? body.shelf : undefined, typeof body.kind === "string" ? body.kind : undefined, typeof body.genre === "string" ? body.genre : undefined)) as never, 200);
    }
    // RADIO-02: Music's Radio pages. The directory is a network lookup (async); the rest are sync rows. Same gates as the radio routes.
    if (appId === "audio") {
      if (c.req.param("dataId") === "radio") {
        const body = await jsonBody(c);
        const field = (key: string) => (typeof body[key] === "string" ? (body[key] as string) : "");
        const scope = field("scope");
        if (scope === "station") {
          const row = radioStationRow(person, field("id"));
          return row ? c.json([row] as never, 200) : c.json([] as never, 200);
        }
        if (["directory", "popular", "genre-rock", "genre-jazz", "genre-chill", "genre-classical", "genre-news", "genre-hip-hop", "world-us", "world-gb", "world-jp"].includes(scope)) return c.json(withLimit(body, await radioDirectoryRows(person, { q: field("q"), country: field("country"), tag: field("tag"), scope: scope as import("./radioApp").RadioScope })) as never, 200);
        if (scope === "saved") return c.json(radioSavedRows(person) as never, 200);
        // MUSIC-LISTEN-05: Search matches stations already saved here by name, tag or country, from the local list only (never a radio-browser request per keystroke).
        if (scope === "saved-match") {
          const needle = field("q").trim().toLocaleLowerCase();
          return c.json((needle.length < 2 ? [] : radioSavedRows(person).filter((row) => `${row.title} ${row.summary ?? ""}`.toLocaleLowerCase().includes(needle))) as never, 200);
        }
        if (scope === "recordings") return c.json(radioRecordingRows(person) as never, 200);
        if (scope === "countries") return c.json({ as_of: new Date().toISOString(), rows: radioCountryRows() } as never, 200);
        if (scope === "genres") return c.json({ as_of: new Date().toISOString(), rows: radioGenreRows() } as never, 200);
      }
    }
    // VF-UI-02: the film shelves of the Library bind `recipes` on a page every role opens; their scopes return no rows below an adult, so they are served to every role like `short`.
    // CLIPS-FEED-01: the Clips page is open to every role and binds `recipes`; a null from the hook would fall through to the package runner (a 502), so a person below
    // the Create floor asking for any scope but `short` is answered 404 here.
    if (appId === "video" && c.req.param("dataId") === "recipes" && !meetsMinRole(person.role, "adult") && !["short", "making-films", "unfinished-films"].includes(String((await jsonBody(c)).scope))) return c.json({ error: "no such data" }, 404);
    const rawDataParams = await jsonBody(c);
    const dataParams = { ...paramsOf(rawDataParams), ...(appId === "audio" ? { device: deviceKeyOf(c) } : {}), screen: c.req.header("x-maipai-screen"), ...(typeof rawDataParams.value === "string" ? { value: rawDataParams.value } : {}) };
    if (appId === "audio" && c.req.param("dataId") === "songs" && dataParams.scope === "youtube-music-search") return c.json(youtubeMusicSearchRows(person, c.get("deviceId"), typeof dataParams.query === "string" ? dataParams.query : "") as never, 200);
    if (appId === "audio" && c.req.param("dataId") === "songs" && dataParams.scope === "youtube-music-blocked") return c.json(blockedYouTubeMusic(person, onSharedScreen(c.get("deviceId"))) as never, 200);
    if (appId === "audio" && c.req.param("dataId") === "songs" && dataParams.scope === "youtube-music-explore-songs") {
      try { return c.json((await youtubeMusicExplore(person, c.get("deviceId"))).songs as never, 200); }
      catch (error) { return c.json({ error: error instanceof Error ? error.message : "YouTube Music explore is unavailable." } as never, 503 as never); }
    }
    if (appId === "audio" && c.req.param("dataId") === "songs" && dataParams.scope === "youtube-music-explore-genres") {
      try { return c.json((await youtubeMusicExplore(person, c.get("deviceId"))).genres as never, 200); }
      catch (error) { return c.json({ error: error instanceof Error ? error.message : "YouTube Music explore is unavailable." } as never, 503 as never); }
    }
    if (appId === "audio" && c.req.param("dataId") === "songs" && dataParams.scope === "youtube-music-genre") {
      try { return c.json((await youtubeMusicGenre(person, c.get("deviceId"), typeof dataParams.id === "string" ? dataParams.id : "")).songs as never, 200); }
      catch (error) { return c.json({ error: error instanceof Error ? error.message : "YouTube Music genre is unavailable." } as never, 503 as never); }
    }
    if (appId === "audio" && c.req.param("dataId") === "songs" && dataParams.scope === "youtube-music-collection-header") return c.json(await youtubeMusicCollectionHeader(person, c.get("deviceId"), dataParams.query ?? "", dataParams.kind === "album" ? "album" : "artist", dataParams.value ?? dataParams.id ?? "") as never, 200);
    if (appId === "audio" && c.req.param("dataId") === "songs" && dataParams.scope === "youtube-music-collection-tracks") return c.json(await youtubeMusicCollectionTracks(person, c.get("deviceId"), dataParams.kind === "album" ? "album" : "artist", dataParams.id ?? "") as never, 200);
    if (appId === "audio" && c.req.param("dataId") === "songs" && (dataParams.scope === "youtube-music-artists" || dataParams.scope === "youtube-music-albums")) return c.json(youtubeMusicSearchGroups(person, c.get("deviceId"), typeof dataParams.query === "string" ? dataParams.query : "", dataParams.scope.endsWith("artists") ? "artist" : "album") as never, 200);
    if (appId === "audio" && c.req.param("dataId") === "songs" && (dataParams.scope === "youtube-music-artist-songs" || dataParams.scope === "youtube-music-album-songs" || dataParams.scope === "youtube-music-artist-albums")) {
      const query = typeof dataParams.query === "string" ? dataParams.query : "";
      const value = typeof (dataParams as Record<string, unknown>).value === "string" ? (dataParams as Record<string, unknown>).value as string : "";
      try {
        return c.json((dataParams.scope === "youtube-music-artist-albums" ? await youtubeMusicArtistAlbums(person, c.get("deviceId"), query, value) : await youtubeMusicBrowseSongs(person, c.get("deviceId"), query, dataParams.scope === "youtube-music-artist-songs" ? "artist" : "album", value)) as never, 200);
      } catch (error) { return c.json({ error: error instanceof Error ? error.message : "YouTube Music is unavailable. Try again." } as never, 503 as never); }
    }
    if (appId === "audio" && c.req.param("dataId") === "songs" && dataParams.scope === "youtube-music-stations") return c.json(savedYouTubeMusicStations(person, c.get("deviceId"), false) as never, 200);
    if (appId === "audio" && c.req.param("dataId") === "songs" && dataParams.scope === "youtube-music-shared-stations") return c.json(savedYouTubeMusicStations(person, c.get("deviceId"), true) as never, 200);
    if (appId === "audio" && c.req.param("dataId") === "songs" && dataParams.scope === "youtube-music-made-for-you") return c.json(savedYouTubeMusicSongs(person, c.get("deviceId")).slice(0, 20).map((row) => ({ ...row, play_id: `ytm-radio:${row.video_id ?? row.id.replace(/^ytm:/, "")}` })) as never, 200);
    if (appId === "audio" && c.req.param("dataId") === "songs" && dataParams.scope === "youtube-music-station-header") return c.json((youtubeMusicStationHeader(person, c.get("deviceId"), dataParams.id ?? "") ?? []) as never, 200);
    if (appId === "audio" && c.req.param("dataId") === "songs" && dataParams.scope === "youtube-music-station") {
      try { return c.json(await youtubeMusicStationPreview(person, c.get("deviceId"), typeof dataParams.id === "string" ? dataParams.id : "") as never, 200); }
      catch (error) { return c.json({ error: error instanceof Error ? error.message : "The station is unavailable." } as never, 503 as never); }
    }
    if (appId === "audio" && c.req.param("dataId") === "songs" && dataParams.scope === "youtube-music-saved") return c.json(savedYouTubeMusicSongs(person, c.get("deviceId")) as never, 200);
    if (appId === "audio" && c.req.param("dataId") === "songs" && dataParams.scope === "youtube-music-offline") return c.json(offlineYouTubeMusicSongs(person, c.get("deviceId")) as never, 200);
    // A previewed episode (id `<feed address>#<position>`) is read from the held preview; when that has expired but the show is still a directory result, read the feed again first.
    if (appId === "podcasts" && c.req.param("dataId") === "item" && typeof dataParams.id === "string" && dataParams.id.includes("#") && !previewEpisodeView(person, dataParams.id)) {
      const cut = dataParams.id.lastIndexOf("#");
      let address = dataParams.id.slice(0, cut);
      try { address = decodeURIComponent(address); } catch { /* keep as given */ }
      await previewPodcastFeed(person, address);
    }
    // The YouTube browse scopes ask the Stack, so they are the one read here that waits.
    let value = appId === "video" && c.req.param("dataId") === "channels" && dataParams.scope === "video-billboard"
      ? await videoBillboard(person, c.get("deviceId"))
      : appId === "video" && c.req.param("dataId") === "channels" && BROWSE_SCOPES.has(dataParams.scope ?? "")
      ? await youtubeBrowseRows(person, dataParams, c.get("deviceId"))
      : mediaAppData(person, appId, c.req.param("dataId"), dataParams);
    if (value === null && appId === "video" && c.req.param("dataId") === "channels" && ["youtube-search-title", "youtube-channel-header"].includes(dataParams.scope ?? "")) return c.json(null as never, 200);
    if (appId === "video" && dataParams.scope === "youtube-shorts-feed" && Array.isArray(value)) {
      // No play session is opened here: the player asks for the one clip it is about to play (`/video/:videoId/short`).
      const { youtubeLiked } = await import("@/routes/youtube");
      value = (await Promise.all(value.slice(0, 8).map(async (row): Promise<Record<string, unknown> | null> => {
        if (!row || typeof row !== "object" || typeof (row as { id?: unknown }).id !== "string") return null;
        const id = (row as { id: string }).id;
        const length = (row as { duration_s?: unknown }).duration_s;
        return { ...(row as Record<string, unknown>), src: `/api/plugins/video/video/${id}/short`, poster: `/api/media/youtube/thumb/${id}`, duration_s: String(length ?? 0), liked: await youtubeLiked(person, id) };
      }))).filter((row): row is Record<string, unknown> => row !== null);
    }
    if (value === null) return next();
    if (appId === "video" && onSharedScreen(c.get("deviceId"))) {
      const hideYoutube = (value: unknown): unknown => {
        if (Array.isArray(value)) {
          return value.filter((row) => !row || typeof row !== "object" || typeof (row as { id?: unknown }).id !== "string" || !storedWebVideo(String((row as { id: string }).id))).map(hideYoutube);
        }
        if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, hideYoutube(entry)]));
        return value;
      };
      return c.json(hideYoutube(value) as never, 200);
    }
    return c.json(value as never, 200);
  });

  for (const [path, op] of [["share-add", "add"], ["share-remove", "remove"], ["share-private", "private"]] as const) {
    routes.post(`/actions/${path}`, requireAuth, async (c, next) => {
      const person = c.get("person");
      if (appId !== "video" && appId !== "audio") return next();
      if (!appRouteAllowed(person, appId, "actions", path)) return next();
      const body = await jsonBody(c);
      const id = typeof body.id === "string" ? body.id : "";
      const target = typeof body.person_id === "string" ? body.person_id : undefined;
      // MEDIA-PARITY-02: on a playlist's page the same share panel adds and removes its members.
      const result = appId === "video" ? (videoPlaylistFor(person, id) ? changeVideoPlaylistMembers(person, op, id, target) : changeVideoCreationShare(person, op, id, target)) : (playlistFor(person, id) ? changePlaylistMembers(person, op, id, target) : changeMusicCreationShare(person, op, id, target));
      return respond(c, result);
    });
  }

  // VIDEO-CREATE-01: the Make a video form's submit. The page may only call under /api/plugins/video, so the action lives here; the rule is lib/videos/make.ts.
  routes.post("/actions/make", requireAuth, async (c, next) => {
    const person = c.get("person");
    if (appId !== "video") return next();
    if (!appRouteAllowed(person, appId, "actions", "make")) return next();
    const raw = await jsonBody(c);
    const asked = typeof raw.seconds === "number" ? raw.seconds : typeof raw.seconds === "string" && raw.seconds.trim() !== "" ? Number(raw.seconds) : 0;
    const read = readMakeBody(asked > 30 ? { ...raw, seconds: 30 } : raw);
    if (!read.ok) return c.json({ error: read.error, code: "bad_arguments" }, 422);
    // One Shot: a length past one piece's ceiling at this level is a long take (parts that continue from each other), never cut short. LONGTAKE-01 owns the rules.
    const wanted = asked;
    const tier = read.body.tier ?? "standard";
    if (Number.isFinite(wanted) && wanted > ceilingFor(tier) && read.body.prompt) {
      if (read.body.start_frame || read.body.end_frame) return c.json({ error: "A long take starts from your words. Take the picture off, or choose a shorter length.", code: "long_take_refused" }, 422);
      const started = startLongTake(person, { prompt: read.body.prompt, seconds: Math.round(wanted), tier, ...(read.body.orientation ? { orientation: read.body.orientation } : {}), ...(read.body.styles?.length ? { styles: read.body.styles } : {}) });
      return started.ok
        ? c.json({ ok: true as const, id: started.id, state: "running", notice: `This is made in ${started.parts} parts of about ${started.per_part} seconds, each carrying on from the one before, so it takes longer and the picture may drift a little.`, long_take: true as const }, 200)
        : c.json({ error: started.line, code: "long_take_refused" }, started.status as never);
    }
    const made = await makeTakesFor(person, read.body);
    return made.ok ? c.json({ ok: true as const, id: made.job.id, state: made.job.state, notice: made.notice, ...(made.ids && made.ids.length > 1 ? { ids: made.ids } : {}) }, 200) : c.json({ error: made.error, code: made.code }, made.status);
  });

  // CREATOR-30: a read-only view of the maker's own finished clip record. The store applies the same not-found and Adult lock rules as GET /api/creations/by-file.
  routes.post("/actions/how-made", requireAuth, async (c, next) => {
    const person = c.get("person");
    if (appId !== "video") return next();
    if (!appRouteAllowed(person, appId, "actions", "how-made")) return next();
    const body = await jsonBody(c);
    const id = typeof body.id === "string" ? body.id : "";
    const { creationDetailsFor } = await import("@/lib/media/videoCreateApp");
    const rows = creationDetailsFor(person, id);
    if (!rows.length) return c.json({ error: "There is no record of how that was made. Open the item from your Library and try again.", code: "not_found" }, 404);
    return c.json(rows, 200);
  });

  // VIDEO-CREATE-01 (V1b): Another take on the newest Create clip: the same words and choices, a new seed.
  routes.post("/actions/another", requireAuth, async (c, next) => {
    const person = c.get("person");
    if (appId !== "video") return next();
    if (!appRouteAllowed(person, appId, "actions", "another")) return next();
    const body = await jsonBody(c);
    // A long take that stopped or failed has no clip to take again: Try again carries on from the first part with no clip (LONGTAKE-01 resume).
    if (typeof body.id === "string" && takeProgress(person, body.id)) {
      const resumed = resumeLongTake(person, body.id);
      return resumed && "state" in resumed ? c.json({ ok: true as const, id: resumed.id, state: resumed.state, notice: null }, 200) : c.json({ error: "That video isn't available any more. Make a new one from the words above.", code: "gone" }, 404);
    }
    const source = typeof body.id === "string" ? getVideoJobFor(person, body.id) ?? getVideoJobByFileFor(person, body.id) : null;
    if (!source || source.conversationId || source.state === "queued" || source.state === "running") return c.json({ error: "That video isn't available any more. Make a new one from the words above.", code: "gone" }, 404);
    // VIDEO-STUDIO-07: a clip made by editing others has no words of its own to make again; the original clip does.
    if (source.kind === "edit") return c.json({ error: EDITED_CLIP_LINE, code: "edited" }, 422);
    // ADULT-LOCK-02: another take of a locked clip needs an unlock first; nothing starts.
    if (videoJobLockState(person, source) !== "open") return c.json({ error: LOCKED_START_LINE, code: "locked", locked: true }, 423 as never);
    const made = await anotherTakeFor(person, source);
    return made.ok ? c.json({ ok: true as const, id: made.job.id, state: made.job.state, notice: made.notice }, 200) : c.json({ error: made.error, code: made.code }, made.status);
  });

  routes.post("/actions/reshoot", requireAuth, async (c, next) => {
    const person = c.get("person"); if (appId !== "video") return next();
    if (!appRouteAllowed(person, appId, "actions", "reshoot")) return next();
    const body = await jsonBody(c), id = typeof body.id === "string" ? body.id : "", change = typeof body.change === "string" ? body.change.trim() : "";
    if (change.length > 600) return c.json({ error: "Keep the changed instruction under 600 characters.", code: "bad_arguments" }, 422);
    const result = await startClipCreation(person, id, "reshoot", change || undefined);
    return result.ok ? c.json({ ok: true as const, id: result.job.id, state: result.job.state }, 200) : c.json({ error: result.error, code: result.code, ...(result.locked ? { locked: true } : {}) }, result.status as never);
  });

  routes.post("/actions/next-shot", requireAuth, async (c, next) => {
    const person = c.get("person"); if (appId !== "video") return next();
    if (!appRouteAllowed(person, appId, "actions", "next-shot")) return next();
    const body = await jsonBody(c), id = typeof body.id === "string" ? body.id : "", shot = typeof body.shot === "string" && Object.hasOwn(NEXT_SHOTS, body.shot) ? body.shot as keyof typeof NEXT_SHOTS : undefined;
    const result = await startClipCreation(person, id, "next-shot", undefined, shot);
    return result.ok ? c.json({ ok: true as const, id: result.job.id, state: result.job.state }, 200) : c.json({ error: result.error, code: result.code, ...(result.locked ? { locked: true } : {}) }, result.status as never);
  });

  // Extend: the clip carries on from its last frame as a new clip, with an optional one sentence. Colorize: the clip, coloured in (the edit tool's one restyle).
  routes.post("/actions/extend", requireAuth, async (c, next) => {
    const person = c.get("person"); if (appId !== "video") return next();
    if (!appRouteAllowed(person, appId, "actions", "extend")) return next();
    const body = await jsonBody(c), id = typeof body.id === "string" ? body.id : "";
    const said = typeof body.words === "string" && !/^\{[a-z_]+\}$/.test(body.words.trim()) ? body.words.trim() : "";
    if (said.length > EXTEND_MAX_CHARS) return c.json({ error: `Keep the sentence under ${EXTEND_MAX_CHARS} characters.`, code: "bad_arguments" }, 422);
    const result = await startClipCreation(person, id, "extend", said || undefined);
    return result.ok ? c.json({ ok: true as const, id: result.job.id, state: result.job.state }, 200) : c.json({ error: result.error, code: result.code, ...(result.locked ? { locked: true } : {}) }, result.status as never);
  });

  routes.post("/actions/colorize", requireAuth, async (c, next) => {
    const person = c.get("person"); if (appId !== "video") return next();
    if (!appRouteAllowed(person, appId, "actions", "colorize")) return next();
    const body = await jsonBody(c), id = typeof body.id === "string" ? body.id : "";
    const result = await startColorize(person, id);
    return result.ok ? c.json({ ok: true as const, id: result.job.id, state: result.job.state }, 200) : c.json({ error: result.error, code: result.code, ...(result.locked ? { locked: true } : {}) }, result.status as never);
  });

  // VIDEO-STUDIO-07: the Studio's Add a clip, Add a voice and Add music. What the person picked comes back as a piece (`{ ref, src, label, duration_s }`);
  // a typed line is screened and spoken here, so no speech is made for a line the gate refuses. The rules are lib/videos/studio.ts.
  routes.post("/actions/add", requireAuth, async (c, next) => {
    const person = c.get("person");
    if (appId !== "video") return next();
    if (!appRouteAllowed(person, appId, "actions", "add")) return next();
    const added = await studioAdd(person, await jsonBody(c));
    return added.ok ? c.json(added.piece as never, 200) : c.json({ error: added.line, code: added.code }, added.status);
  });

  routes.post("/actions/plan-clips", requireAuth, async (c, next) => {
    const person = c.get("person");
    if (appId !== "video" || !appRouteAllowed(person, appId, "actions", "plan-clips")) return next();
    const body = await jsonBody(c), script = typeof body.script === "string" ? body.script.trim() : "";
    if (!script || script.length > 4000) return c.json({ error: "Add a script of up to 4,000 characters.", code: "bad_arguments" }, 422);
    try {
      const plannedClips = await planClips(script);
      const current = latestStudioProject(person);
      const pieces = plannedClips.map((clip, index) => ({ kind: "clip", ref: `planned:${index}`, state: "planned", data: clip }));
      const project = saveStudioProject(person, { title: current?.title ?? "Planned clips", pieces, ...(current ? { id: current.id } : {}) });
      return c.json({ plannedClips, projectId: project.id }, 200);
    }
    catch (error) { return c.json({ error: error instanceof Error ? error.message : "The clips could not be planned.", code: "planning_failed" }, 422); }
  });

  routes.post("/actions/make-planned", requireAuth, async (c, next) => {
    const person = c.get("person");
    if (appId !== "video" || !appRouteAllowed(person, appId, "actions", "plan-clips")) return next();
    const body = await jsonBody(c);
    const projectId = typeof body.project_id === "string" ? body.project_id : "";
    const ref = typeof body.id === "string" ? body.id : "";
    const project = openStudioProject(person, projectId);
    const piece = project?.pieces.find((item) => item.kind === "clip" && item.ref === ref && item.state === "planned");
    const data = piece?.data;
    if (!data || typeof data.prompt !== "string" || typeof data.seconds !== "number") return c.json({ error: "That planned clip is unavailable." }, 404);
    const makeBody = readMakeBody({ prompt: data.prompt, seconds: data.seconds });
    if (!makeBody.ok) return c.json({ error: makeBody.error, code: "bad_arguments" }, 422);
    const started = await makeTakesFor(person, makeBody.body);
    if (!started.ok) return c.json({ error: started.error, code: started.code }, started.status as never);
    markStudioPieceStarted(person, projectId, ref);
    return c.json({ ok: true, id: started.job.id, state: started.job.state }, 200);
  });

  routes.post("/actions/project", requireAuth, async (c, next) => {
    const person = c.get("person");
    if (appId !== "video") return next();
    if (!appRouteAllowed(person, appId, "actions", "add")) return next();
    const body = await jsonBody(c);
    try {
      if (typeof body.id === "string" && body.id) {
        const project = openStudioProject(person, body.id);
        return project ? c.json(project, 200) : c.json({ error: "That Studio project is unavailable. Open a project you own, then try again." }, 404);
      }
      const pieceList = (value: unknown): value is Array<{ kind: string; ref: string }> => Array.isArray(value) && value.every((piece) => piece && typeof piece === "object" && ["clip", "voice", "music"].includes(String((piece as Record<string, unknown>).kind)) && typeof (piece as Record<string, unknown>).ref === "string");
      if (typeof body.title !== "string" || !pieceList(body.pieces)) {
        return c.json({ error: "A project title and valid timeline pieces are required." }, 422);
      }
      return c.json(saveStudioProject(person, { title: body.title, pieces: body.pieces as Array<{ kind: string; ref: string }> }), 200);
    } catch (error) {
      return c.json({ error: error instanceof Error ? error.message : "The Studio project could not be saved." }, 422);
    }
  });

  // VIDEO-STUDIO-07: the Studio's Export. The plan the page posted becomes a NEW clip through the edit job trim, join and mix use (the old clip stays);
  // the reply is the job's id, which the page's export card follows. The rules are lib/videos/studioExport.ts.
  routes.post("/actions/export", requireAuth, async (c, next) => {
    const person = c.get("person");
    if (appId !== "video") return next();
    if (!appRouteAllowed(person, appId, "actions", "export")) return next();
    const started = await startStudioExport(person, await jsonBody(c));
    return started.ok ? c.json({ ok: true as const, id: started.job.id, state: started.job.state }, 200) : c.json({ error: started.line, code: started.code }, started.status);
  });

  routes.post("/actions/export-nle", requireAuth, async (c, next) => {
    const person = c.get("person");
    if (appId !== "video") return next();
    if (!appRouteAllowed(person, appId, "actions", "export")) return next();
    const result = await makeStudioNleExport(person, await jsonBody(c));
    if (!result.ok) return c.json({ error: result.line, code: result.code }, result.status);
    c.header("content-type", "application/zip");
    c.header("content-disposition", `attachment; filename="${result.filename}"`);
    c.header("cache-control", "private, no-store");
    c.header("x-content-type-options", "nosniff");
    c.header("x-maipai-made-audience", result.mark.madeAudience);
    c.header("x-maipai-lock", result.mark.lock);
    return c.body(result.bytes as never, 200);
  });

  // FILM-PAGE-01: the Film maker page's actions (lib/films/pageFilm.ts): plan, draft all, keep or skip, change or redo a shot, finish kept, cut to the beat.
  // Each is the film backend the chat tool uses; the page floor (adults) is checked here, the age lane and the locks inside.
  for (const name of FILM_PAGE_ACTIONS) {
    routes.post(`/actions/${name}`, requireAuth, async (c, next) => {
      const person = c.get("person");
      if (appId !== "video") return next();
      if (!appRouteAllowed(person, appId, "actions", name)) return next();
      const done = await filmPageAction(person, name, await jsonBody(c));
      return done.ok ? c.json({ ok: true as const, id: done.id, state: done.state }, 200) : c.json({ error: done.error, code: done.code, ...(done.status === 423 ? { locked: true } : {}) }, done.status as never);
    });
  }

  // TEMPLATE-02 pages: the Templates page's Share with home, Stop sharing, Rename and Delete for a template the person saved. The same functions the /api/media-templates routes call
  // (lib/media/savedTemplateActions.ts): owner only, a child cannot share, a locked template cannot be shared, a miss is the plain "isn't available any more" line.
  for (const name of ["template-share", "template-unshare", "template-rename", "template-delete", "template-save"] as const) {
    routes.post(`/actions/${name}`, requireAuth, async (c, next) => {
      const person = c.get("person");
      if (appId !== "video") return next();
      if (!appRouteAllowed(person, appId, "actions", name)) return next();
      const body = await jsonBody(c);
      const id = typeof body.id === "string" ? body.id : "";
      // "Save as a template" on a finished clip: saved at once under the clip's first words (ruling 2026-11-20); rename it later on the Templates page.
      if (name === "template-save") {
        const job = id ? getVideoJobFor(person, id) : null;
        if (!job) return c.json({ error: SAVED_NOT_FOUND_LINE, code: "gone" }, 404);
        const saved = await saveTemplate(person, { source: { kind: "clip", id: job.id }, title: templateNameFromWords(job.prompt) });
        return saved.ok ? c.json({ ok: true as const, id: saved.template.id, line: `Saved as ${saved.template.title}` }, 200) : c.json({ error: saved.line, code: saved.code }, saved.status as never);
      }
      if (name === "template-delete") return deleteSavedTemplate(person, id) ? c.json({ ok: true as const }, 200) : c.json({ error: SAVED_NOT_FOUND_LINE, code: "gone" }, 404);
      const done = name === "template-rename" ? renameSavedTemplate(person, id, typeof body.name === "string" ? body.name : "") : shareSavedTemplate(person, id, name === "template-share");
      return done.ok ? c.json({ ok: true as const }, 200) : c.json({ error: done.line, code: done.code }, done.status as never);
    });
  }

  // VIDEO-UI-06: the Create feed's Stop. Only the person's own Create clip (no chat behind it); a finished clip stays finished.
  routes.post("/actions/cancel", requireAuth, async (c, next) => {
    const person = c.get("person");
    if (appId !== "video") return next();
    if (!appRouteAllowed(person, appId, "actions", "cancel")) return next();
    const body = await jsonBody(c);
    const job = typeof body.id === "string" ? getVideoJobFor(person, body.id) : null;
    if (!job || job.conversationId || videoJobLockState(person, job) !== "open") return c.json({ error: "That video isn't available any more.", code: "gone" }, 404);
    const stopped = await cancelVideoJob(person, job.id);
    return c.json({ ok: true as const, id: job.id, state: stopped?.state ?? job.state }, 200);
  });

  routes.post("/actions/adult-mark", requireAuth, async (c, next) => {
    const person = c.get("person");
    if (appId !== "video") return next();
    if (!appRouteAllowed(person, appId, "actions", "adult-mark")) return next();
    const body = await jsonBody(c);
    if (typeof body.id !== "string" || (body.action !== "clear" && body.action !== "mark") || (body.ticket !== undefined && typeof body.ticket !== "string")) return c.json({ error: "Invalid action." }, 400);
    const result = adultMarkJobBody(c, person, { id: body.id, action: body.action, ...(typeof body.ticket === "string" ? { ticket: body.ticket } : {}) });
    if (!result.ok) return refuseWith(c, result);
    return c.json({ made_audience: result.made_audience, lock: result.lock }, 200);
  });

  // VIDEO-UI-06: Make it Max on a finished Create clip. The checks and the body are the ones the chat tool's make_it_max uses (makeItMaxBody), and the make is
  // makeVideoFor, so the Max grant, the ready Max model, the words-only rule, the age and surface gate and the one-clip-at-a-time rule are the same.
  routes.post("/actions/max", requireAuth, async (c, next) => {
    const person = c.get("person");
    if (appId !== "video") return next();
    if (!appRouteAllowed(person, appId, "actions", "max")) return next();
    const body = await jsonBody(c);
    const source = typeof body.id === "string" ? getVideoJobFor(person, body.id) ?? getVideoJobByFileFor(person, body.id) : null;
    if (!source || source.conversationId || source.state !== "done") return c.json({ error: "That video isn't available any more. Make a new one from the words on the left.", code: "gone" }, 404);
    if (source.kind === "edit") return c.json({ error: EDITED_CLIP_LINE, code: "edited" }, 422);
    if (videoJobLockState(person, source) !== "open") return c.json({ error: LOCKED_START_LINE, code: "locked", locked: true }, 423 as never);
    const audience = makeAudienceOf(person);
    // A clip that started from a Library picture keeps it (as Another take does); makeItMaxBody refuses it unless the Max model can start from a picture.
    const start = source.kind === "animate" && source.request.source_file_id ? { start_frame: source.request.source_file_id } : {};
    const make = { ...bodyOfVideoJob(source), ...start };
    const max = await makeItMaxBody(person, audience.band, source, make);
    if (!max.ok) return c.json({ error: max.line, code: max.why }, max.why === "max_not_ready" ? 503 : 422);
    const made = await makeVideoFor(person, make, { audience });
    return made.ok ? c.json({ ok: true as const, id: made.job.id, state: made.job.state, notice: made.notice }, 200) : c.json({ error: made.error, code: made.code }, made.status);
  });

  // DRAFT-FIRST-01: Make this one better on a finished Create take. Which way it went (a same-seed re-render at the next level, or the clearer step on that
  // exact file) comes back as one plain line; the logic is in lib/videos/draftFirst.ts. The seed is never in the answer.
  routes.post("/actions/better", requireAuth, async (c, next) => {
    const person = c.get("person");
    if (appId !== "video") return next();
    if (!appRouteAllowed(person, appId, "actions", "better")) return next();
    const body = await jsonBody(c);
    const source = typeof body.id === "string" ? getVideoJobFor(person, body.id) ?? getVideoJobByFileFor(person, body.id) : null;
    if (!source || source.conversationId || source.state !== "done") return c.json({ error: "That video isn't available any more. Make a new one from the words on the left.", code: "gone" }, 404);
    if (source.kind === "edit") return c.json({ error: EDITED_CLIP_LINE, code: "edited" }, 422);
    if (videoJobLockState(person, source) !== "open") return c.json({ error: LOCKED_START_LINE, code: "locked", locked: true }, 423 as never);
    const made = await makeThisOneBetter(person, source, defaultBetterDeps(person));
    if (!made.ok) return c.json({ error: made.error, code: made.code, ...(made.locked ? { locked: true } : {}) }, made.status as never);
    return c.json({ ok: true as const, id: made.id, state: made.state, way: made.way, notice: made.line }, 200);
  });

  // DRAFT-FIRST-01: Make it again at a higher level: the same words at the next level, a NEW take (new seed), said so in the notice.
  routes.post("/actions/higher", requireAuth, async (c, next) => {
    const person = c.get("person");
    if (appId !== "video") return next();
    if (!appRouteAllowed(person, appId, "actions", "higher")) return next();
    const body = await jsonBody(c);
    const source = typeof body.id === "string" ? getVideoJobFor(person, body.id) ?? getVideoJobByFileFor(person, body.id) : null;
    if (!source || source.conversationId || source.state !== "done") return c.json({ error: "That video isn't available any more. Make a new one from the words on the left.", code: "gone" }, 404);
    if (source.kind === "edit") return c.json({ error: EDITED_CLIP_LINE, code: "edited" }, 422);
    if (videoJobLockState(person, source) !== "open") return c.json({ error: LOCKED_START_LINE, code: "locked", locked: true }, 423 as never);
    const made = await makeAgainHigher(person, source);
    return made.ok ? c.json({ ok: true as const, id: made.id, state: made.state, notice: made.line }, 200) : c.json({ error: made.error, code: made.code }, made.status as never);
  });

  // SPATIAL-REACH: Spatial sound on a finished Create clip. The same start as the chat card's menu route (startSpatialSound): the edit gate (adults only), the
  // person's own open clip, the no-sound line and the finished-clip check are written once, there. The new clip is an edit row of the same feed.
  routes.post("/actions/spatial-sound", requireAuth, async (c, next) => {
    const person = c.get("person");
    if (appId !== "video") return next();
    if (!appRouteAllowed(person, appId, "actions", "spatial-sound")) return next();
    const body = await jsonBody(c);
    const started = await startSpatialSound(person, typeof body.id === "string" ? body.id : "", { surround: body.surround === true || body.surround === "true", side: body.side });
    if (!started.ok) return c.json({ error: started.error, code: started.code, ...(started.locked ? { locked: true } : {}) }, started.status as never);
    return c.json({ ok: true as const, id: started.job.id, state: started.job.state }, 200);
  });

  // VOICEOVER-PAGE: the Voiceover page. A typed line, spoken in the chosen voice, laid over a finished clip of the person's own. The same start as the chat
  // tool (`edit_video` change `mix`, sound `voice`): the edit gate (adults only), the screening of the line, the lock check and the speech normalizer are
  // written once, in clipEditStart and the edit tool. The new clip is an edit row of the same feed; the original is kept.
  routes.post("/actions/voiceover", requireAuth, async (c, next) => {
    const person = c.get("person");
    if (appId !== "video") return next();
    if (!appRouteAllowed(person, appId, "actions", "voiceover")) return next();
    const body = await jsonBody(c);
    const started = await startVoiceover(person, typeof body.id === "string" ? body.id : typeof body.clip === "string" ? body.clip : "", { line: body.line, voice: body.voice, level: body.level });
    if (!started.ok) return c.json({ error: started.error, code: started.code, ...(started.locked ? { locked: true } : {}) }, started.status as never);
    return c.json({ ok: true as const, id: started.job.id, state: started.job.state }, 200);
  });

  // CREATOR-57b: the Swap character page. One cast member replaces the head of the person in a finished clip of the person's own (a window of up to 10 seconds).
  // The same start as the chat tool (`edit_video` change `swap`): the gates are written once, in clipEditStart and the edit tool. The original is kept.
  routes.post("/actions/swap", requireAuth, async (c, next) => {
    const person = c.get("person");
    if (appId !== "video") return next();
    if (!appRouteAllowed(person, appId, "actions", "swap")) return next();
    const body = await jsonBody(c);
    const started = await startSwap(person, typeof body.id === "string" ? body.id : typeof body.clip === "string" ? body.clip : "", { cast: body.cast, from_s: body.from_s, seconds: body.seconds });
    if (!started.ok) return c.json({ error: started.error, code: started.code, ...(started.locked ? { locked: true } : {}) }, started.status as never);
    return c.json({ ok: true as const, id: started.job.id, state: started.job.state }, 200);
  });

  // PHOSPHENE-PARITY-01: "Make it vertical / portrait / square / widescreen" and "Sharpen 2x" on a finished Create clip. The same start as the chat tool's reframe and
  // upscale (clipEditStart): the edit gate (adults only), the person's own open clip and the finished-clip check are written once, there. The original is kept.
  routes.post("/actions/reshape", requireAuth, async (c, next) => {
    const person = c.get("person");
    if (appId !== "video") return next();
    if (!appRouteAllowed(person, appId, "actions", "reshape")) return next();
    const body = await jsonBody(c);
    if (!isReshape(body.shape)) return c.json({ error: "Choose vertical, portrait, square or wide.", code: "bad_shape" }, 400);
    const started = await startReshape(person, typeof body.id === "string" ? body.id : "", body.shape);
    if (!started.ok) return c.json({ error: started.error, code: started.code, ...(started.locked ? { locked: true } : {}) }, started.status as never);
    return c.json({ ok: true as const, id: started.job.id, state: started.job.state }, 200);
  });

  // Trim and join page, Split: one clip into two new ones (clipEditStart startSplit). `at` is seconds from the start, typed in the page's field.
  routes.post("/actions/split", requireAuth, async (c, next) => {
    const person = c.get("person");
    if (appId !== "video") return next();
    if (!appRouteAllowed(person, appId, "actions", "split")) return next();
    const body = await jsonBody(c);
    const started = await startSplit(person, typeof body.id === "string" ? body.id : "", body.at);
    if (!started.ok) return c.json({ error: started.error, code: started.code, ...(started.locked ? { locked: true } : {}) }, started.status as never);
    return c.json({ ok: true as const, id: started.job.id, state: started.job.state }, 200);
  });

  routes.post("/actions/sharpen", requireAuth, async (c, next) => {
    const person = c.get("person");
    if (appId !== "video") return next();
    if (!appRouteAllowed(person, appId, "actions", "sharpen")) return next();
    const body = await jsonBody(c);
    const started = await startSharpen(person, typeof body.id === "string" ? body.id : "");
    if (!started.ok) return c.json({ error: started.error, code: started.code, ...(started.locked ? { locked: true } : {}) }, started.status as never);
    return c.json({ ok: true as const, id: started.job.id, state: started.job.state }, 200);
  });

  // CAPTIONS-PAGE-01: the Captions page. Make captions (listen to the clip), save the fixed lines, and the three edits that start a new clip (captions burned in, a title card,
  // rolling credits). The gate, the lock check and the edit are written once in lib/videos/captionsPage.ts and clipEditStart.ts; the page names the clip as `clip`.
  const captionsAction = (name: string, run: (person: PersonRow, body: Record<string, unknown>) => Promise<unknown> | unknown) => routes.post(`/actions/${name}`, requireAuth, async (c, next) => {
    const person = c.get("person");
    if (appId !== "video") return next();
    if (!appRouteAllowed(person, appId, "actions", name)) return next();
    const body = await jsonBody(c);
    const done = await run(person, body) as { ok: boolean; error?: string; code?: string; status?: number; locked?: true; job?: { id: string; state: string }; lines?: number };
    if (!done.ok) return c.json({ error: done.error, code: done.code, ...(done.status === 423 ? { locked: true } : {}) }, (done.status ?? 422) as never);
    return c.json({ ok: true as const, ...(done.job ? { id: done.job.id, state: done.job.state } : { lines: done.lines }) }, 200);
  });
  captionsAction("captions-make", (person, body) => makeCaptions(person, body.clip));
  captionsAction("captions-save", (person, body) => saveCaptionText(person, body.clip, body.prompt));
  captionsAction("captions-burn", (person, body) => burnCaptions(person, body.clip, body.position, body.prompt));
  captionsAction("captions-title", (person, body) => addTitle(person, body.clip, body.prompt));
  captionsAction("captions-credits", (person, body) => addCredits(person, body.clip, body.prompt));

  // MAKE-CLEARER-01: "Make clearer" (Quick, Better or Best) on a finished Create clip: the one registry operation, so the feed, the video Studio and chat start the same edit.
  // A level that is not ready answers 503 with its plain line (the Best level, until the Stack has the AI restore); the original clip is kept.
  routes.post("/actions/clearer", requireAuth, async (c, next) => {
    const person = c.get("person");
    if (appId !== "video") return next();
    if (!appRouteAllowed(person, appId, "actions", "clearer")) return next();
    const body = await jsonBody(c);
    const level = typeof body.level === "string" ? body.level : "quick";
    try {
      const started = await runMediaOp(person, VIDEO_CLEARER_OP, { source: { kind: "video", via: "file", id: typeof body.id === "string" ? body.id : "" }, args: { level } });
      return c.json({ ok: true as const, id: started.job.id, state: started.job.state }, 200);
    } catch (error) {
      const mapped = error instanceof ImageEditError ? error : editErrorFrom(error);
      return c.json({ error: mapped.message, code: mapped.code, ...(mapped.status === 423 ? { locked: true } : {}) }, mapped.status as never);
    }
  });

  // VIDEO-UI-06: the Favorite heart (the feed's player and My clips' tiles). `id` is the clip's job (the feed) or its Library file (My clips); a clip the person
  // cannot see in their own Library is a 404. `favorite` true or false sets the mark; left out, the mark is flipped.
  routes.post("/actions/favorite", requireAuth, async (c, next) => {
    const person = c.get("person");
    if (appId !== "video") return next();
    if (!appRouteAllowed(person, appId, "actions", "favorite")) return next();
    const body = await jsonBody(c);
    const id = typeof body.id === "string" ? body.id : "";
    const job = id ? getVideoJobFor(person, id) : null;
    const fileId = job ? (job.state === "done" && videoJobLockState(person, job) === "open" ? job.files[0]?.id : undefined) : id && madeFileFor(person, "video", id) ? id : undefined;
    if (!fileId) return c.json({ error: "That video isn't available any more.", code: "gone" }, 404);
    const asked = body.favorite === true || body.favorite === "true" ? true : body.favorite === false || body.favorite === "false" ? false : undefined;
    return c.json({ ok: true as const, id, favorite: setFavoriteFile(person, fileId, asked) }, 200);
  });

  // FEED-HIDE-01: Hide a clip from the Create feed, and Show again (the undo). `hide` with no `hidden` flips the flag (the one card entry "Hide or show again": the
  // feed holds 16 actions at most, so one entry serves both; `unhide` always shows). Soft: one flag on the owner's own job; the file, the Library entry and the clip's record stay.
  for (const name of ["hide", "unhide"] as const) {
    routes.post(`/actions/${name}`, requireAuth, async (c, next) => {
      const person = c.get("person");
      if (appId !== "video") return next();
      if (!appRouteAllowed(person, appId, "actions", name)) return next();
      const body = await jsonBody(c);
      const id = typeof body.id === "string" ? body.id : "";
      const job = id ? getVideoJobFor(person, id) : null;
      if (job && videoJobLockState(person, job) !== "open") return c.json({ error: LOCKED_START_LINE, code: "locked", locked: true }, 423 as never);
      const hidden = name === "unhide" ? false : body.hidden === true || body.hidden === "true" ? true : body.hidden === false || body.hidden === "false" ? false : !(job?.request.hidden === true);
      const changed = id ? setVideoJobHidden(person, id, hidden) : null;
      if (!changed) return c.json({ error: "That video isn't available any more, or it is still being made. Wait for it to finish and try again.", code: "gone" }, 404);
      return c.json({ ok: true as const, id, hidden }, 200);
    });
  }

  routes.post("/actions/lyrics", requireAuth, async (c, next) => {
    const person = c.get("person");
    if (appId !== "audio") return next();
    if (!appRouteAllowed(person, appId, "actions", "lyrics")) return next();
    const body = await jsonBody(c);
    const id = typeof body.id === "string" ? body.id : typeof body.media_id === "string" ? body.media_id : "";
    const result = await lookupLyricsFor(person, id, { deviceId: c.get("deviceId") });
    return respond(c, result);
  });

  // MUSIC-GEN-20c: the player's "Lyrics look off" action; the same function as POST /api/music/library/:id/lyrics-realign.
  routes.post("/actions/lyrics-realign", requireAuth, async (c, next) => {
    const person = c.get("person");
    if (appId !== "audio") return next();
    if (!appRouteAllowed(person, appId, "actions", "lyrics-realign")) return next();
    const body = await jsonBody(c);
    const id = typeof body.id === "string" ? body.id : typeof body.media_id === "string" ? body.media_id : "";
    const { result } = requestRealign(person, id);
    return result.ok ? c.json({ ok: true as const, state: "queued" as const }, 202) : refuseWith(c, result);
  });

  routes.post("/actions/edit", requireAuth, async (c, next) => {
    const person = c.get("person");
    if (appId === "books") return next();
    if (!appRouteAllowed(person, appId, "actions", "edit", undefined, "open")) return next();
    const result = editMediaItem(person, appId, await jsonBody(c));
    if (!result.ok) return respond(c, result);
    return c.json((itemViewFor(person, appId, String(result.value.id)) ?? result.value) as never, 200);
  });

  routes.post("/actions/cover", requireAuth, async (c, next) => {
    const person = c.get("person");
    if (appId === "books") return next();
    if (!appRouteAllowed(person, appId, "actions", "cover", undefined, "open")) return next();
    const form = await c.req.parseBody().catch(() => ({} as Record<string, unknown>));
    const file = form.file;
    const result = await saveMediaCover(person, appId, typeof form.id === "string" ? form.id : "", file instanceof File ? file : null);
    return respond(c, result);
  });

  routes.post("/progress", requireAuth, async (c, next) => {
    const person = c.get("person");
    const result = saveProgress(person, appId, await jsonBody(c), new Date(), `s:${hashSessionToken(getCookie(c, "session")!)}`);
    return result.ok ? c.json({ ok: true as const, ...result.value }, 200) : refuseWith(c, result);
  });

  if (appId === "shows") routes.post("/watchlist", requireAuth, async (c, next) => {
    const person = c.get("person");
    const result = setWatchlist(person, await jsonBody(c));
    return result.ok ? c.json({ ok: true, ...result.value }, 200) : refuseWith(c, result);
  });

  routes.post("/playlist", requireAuth, async (c, next) => {
    const person = c.get("person");
    if (appId !== "audio") return next();
    const body = await jsonBody(c);
    const result = musicPlaylistOps(person, body) ?? musicPlaylistAction(person, body);
    return result.ok ? c.json({ ok: true as const, ...result.value }, 200) : refuseWith(c, result);
  });

  routes.post("/queue", requireAuth, async (c, next) => {
    const person = c.get("person");
    if (appId !== "audio") return next();
    const body = await jsonBody(c);
    // PARITY-01: an `op` (play_next or add) edits the queue the stage's Up next list reads; without one the queue is started as before.
    const result = body.op !== undefined ? musicQueueAction(person, body) : startMusicQueue(person, body);
    return respond(c, result);
  });

  if (appId === "audio") {
    routes.post("/offline", requireAuth, async (c) => respond(c, reportKeptSongs(c.get("person"), deviceKeyOf(c), await jsonBody(c))));
    routes.get("/recent-songs", requireAuth, (c) => c.json({ songs: recentMusicSongs(c.get("person")) }, 200));
    routes.post("/pin", requireAuth, async (c) => respond(c, pinMusicItem(c.get("person"), await jsonBody(c))));
    routes.post("/recent-searches", requireAuth, async (c) => {
      const body = await jsonBody(c);
      if (body.op === "clear") return respond(c, clearMusicSearches(c.get("person")));
      const recorded = recordMusicSearch(c.get("person"), body);
      if (typeof body.q === "string") {
        try { await searchYouTubeMusic(c.get("person"), c.get("deviceId"), body.q); }
        catch (error) { return c.json({ error: error instanceof Error ? error.message : "YouTube Music search is unavailable." }, 503); }
      }
      return respond(c, recorded);
    });
  }

  // MEDIA-ONLINE-01: a package page may only call its own app's routes, so the follow actions live here too.
  if (appId === "video") {
    // YT-ACCOUNT-01, YT-SYNC-01: the page's buttons for the person's own linked account (the same functions as /api/accounts/video-link).
    const ADULTS_ONLY = "Only an adult can link an account. Switch to your own adult profile.";
    const ownAccount = (c: Context, run: () => Promise<Response>) => {
      if (onSharedScreen(c.get("deviceId"))) return c.json({ error: SHARED_SCREEN_LINE }, 403);
      if (!mayHaveExternalCredential(c.get("person"))) return c.json({ error: ADULTS_ONLY }, 403);
      return run().catch((error) => c.json({ error: error instanceof Error ? error.message : "That did not work. Try again." }, 503));
    };
    routes.post("/account/link", requireAuth, (c) => ownAccount(c, async () => { await startYouTubeLink(c.get("person").id); return c.json({ ok: true as const }, 200); }));
    routes.post("/account/poll", requireAuth, (c) => ownAccount(c, async () => {
      const { status } = await pollYouTubeLink(c.get("person").id);
      if (status === "linked") return c.json({ ok: true as const }, 200);
      const said = { pending: "Not done yet. Type the code at the web address, then press this again.", slow_down: "Not done yet. Wait a little, then press this again.", expired: "That code ran out. Link your account again to get a new one.", denied: "The link was turned down. Link your account again to start over." }[status];
      return c.json({ error: said }, 409);
    }));
    routes.post("/account/sync", requireAuth, (c) => ownAccount(c, async () => {
      const result = await syncYouTubeAccount(c.get("person"));
      if (result.status === "busy") return c.json({ error: "A check is already running. Try again in a few minutes." }, 409);
      if (result.status === "relink") return c.json({ error: "The link stopped working. Link your account again." }, 409);
      return c.json({ ok: true as const }, 200);
    }));
    // No age gate: anyone may remove their own stored link.
    routes.delete("/account", requireAuth, async (c) => {
      if (onSharedScreen(c.get("deviceId"))) return c.json({ error: SHARED_SCREEN_LINE }, 403);
      const revoked = await forgetYouTubeAccount(c.get("person").id);
      return revoked ? c.json({ ok: true as const }, 200) : c.json({ error: "Home removed the link, but could not tell Google. Remove MaiPai on your Google account's security page." }, 502);
    });
    routes.post("/follows", requireAuth, async (c) => {
      if (onSharedScreen(c.get("deviceId"))) return c.json({ error: SHARED_SCREEN_LINE }, 403);
      const body = FollowBody.safeParse(await jsonBody(c));
      if (!body.success) return c.json({ error: "Paste a YouTube link first." }, 400);
      const { choice, ...input } = body.data;
      const auto = choice === "audio" ? { save: "audio" } : choice ? { save: "video", quality_max_height: Number(choice) } : undefined;
      const result = createFollow(c.get("person"), auto ? { ...input, auto: { ...input.auto, ...auto } } : input);
      if (!result.ok) return refuseWith(c, result);
      startSave(result.source.id);
      return c.json({ ok: true as const, id: result.source.id }, 202);
    });
    routes.patch("/follows/:id", requireAuth, async (c) => {
      if (onSharedScreen(c.get("deviceId"))) return c.json({ error: SHARED_SCREEN_LINE }, 403);
      const body = FollowPatch.safeParse(await jsonBody(c));
      if (!body.success) return c.json({ error: "That change was not understood. Reload the page and try again." }, 400);
      const result = updateFollow(c.get("person"), c.req.param("id"), body.data);
      if (!result.ok) return refuseWith(c, result);
      setHomeLevel(c.get("person").id, c.req.param("id"), body.data.home);
      const channelId = result.source.url?.split("/channel/")[1];
      if (body.data.no_skip !== undefined && channelId) setNoSkipChannel(c.get("person").id, channelId, body.data.no_skip);
      return c.json({ ok: true as const }, 200);
    });
    routes.post("/not-interested", requireAuth, async (c) => {
      const body = await jsonBody(c);
      const act = body.channel === true ? snoozeChannel : markNotInterested;
      const done = act(c.get("person"), typeof body.id === "string" ? body.id : "", onSharedScreen(c.get("deviceId")), body.undo === true);
      return done ? c.json({ ok: true as const }, 200) : c.json({ error: "That video is not available. Open it from a list again." }, 404);
    });
    routes.delete("/follows/:id", requireAuth, async (c) => {
      if (onSharedScreen(c.get("deviceId"))) return c.json({ error: SHARED_SCREEN_LINE }, 403);
      const result = removeFollow(c.get("person"), c.req.param("id"));
      return result.ok ? c.json({ ok: true as const }, 200) : refuseWith(c, result);
    });
    routes.post("/follows/:id/save-now", requireAuth, async (c) => {
      if (onSharedScreen(c.get("deviceId"))) return c.json({ error: SHARED_SCREEN_LINE }, 403);
      const body = FollowCountBody.safeParse(await jsonBody(c));
      if (!body.success) return c.json({ error: "Choose between 1 and 10 videos." }, 400);
      const result = saveNow(c.get("person"), c.req.param("id"), body.data.count);
      return result.ok ? c.json({ ok: true as const }, 202) : refuseWith(c, result);
    });
    routes.post("/follows/:id/catch-up", requireAuth, async (c) => {
      if (onSharedScreen(c.get("deviceId"))) return c.json({ error: SHARED_SCREEN_LINE }, 403);
      const body = FollowCountBody.safeParse(await jsonBody(c));
      if (!body.success) return c.json({ error: "Choose between 1 and 10 videos." }, 400);
      const result = catchUp(c.get("person"), c.req.param("id"), body.data.count);
      return result.ok ? c.json({ ok: true as const }, 202) : refuseWith(c, result);
    });
    routes.post("/follows/window", requireAuth, async (c) => {
      if (onSharedScreen(c.get("deviceId"))) return c.json({ error: SHARED_SCREEN_LINE }, 403);
      const body = FollowWindowBody.safeParse(await jsonBody(c));
      if (!body.success) return c.json({ error: "Choose when downloads run." }, 400);
      const result = setSaveWindow(c.get("person"), body.data.hours);
      return result.ok ? c.json({ ok: true as const }, 200) : refuseWith(c, result);
    });
    routes.post("/follows/pause", requireAuth, async (c) => {
      if (onSharedScreen(c.get("deviceId"))) return c.json({ error: SHARED_SCREEN_LINE }, 403);
      const body = FollowPauseBody.safeParse(await jsonBody(c));
      if (!body.success) return c.json({ error: "That change was not understood. Reload the page and try again." }, 400);
      const result = pausePersonFollows(c.get("person"), body.data.person_id, body.data.paused);
      return result.ok ? c.json({ ok: true as const }, 200) : refuseWith(c, result);
    });
    routes.post("/follows/import", requireAuth, async (c) => {
      if (onSharedScreen(c.get("deviceId"))) return c.json({ error: SHARED_SCREEN_LINE }, 403);
      const body = await jsonBody(c);
      const format = body.format === "opml" ? "opml" : body.format === undefined || body.format === "csv" ? "csv" : null;
      if (!format || typeof body.text !== "string") return c.json({ error: "Choose CSV or OPML and provide the file text." }, 400);
      const result = importFollows(c.get("person"), format, body.text);
      return result.ok ? c.json(result, 200) : refuseWith(c, result);
    });
    routes.get("/follows/export.opml", requireAuth, (c) => {
      if (onSharedScreen(c.get("deviceId"))) return c.json({ error: SHARED_SCREEN_LINE }, 403);
      const value = exportFollows(c.get("person"), "opml");
      return value === null ? c.json({ error: "An adult can export followed channels." }, 403) : c.body(value, 200, { "content-type": "text/x-opml; charset=utf-8", "content-disposition": "attachment; filename=\"youtube-follows.opml\"" });
    });
    routes.get("/follows/export.feeds", requireAuth, (c) => {
      if (onSharedScreen(c.get("deviceId"))) return c.json({ error: SHARED_SCREEN_LINE }, 403);
      const value = exportFollows(c.get("person"), "feeds");
      return value === null ? c.json({ error: "An adult can export followed channels." }, 403) : c.body(value, 200, { "content-type": "text/plain; charset=utf-8", "content-disposition": "attachment; filename=\"youtube-follows.txt\"" });
    });
  }

  const lists: ReadonlyArray<readonly [string, "watch_later" | "liked" | "queue"]> = appId === "podcasts" ? [["queue", "queue"]] : [["watch-later", "watch_later"], ["like", "liked"]];
  for (const [path, kind] of lists) {
    routes.post(`/${path}`, requireAuth, async (c, next) => {
      const person = c.get("person");
      const body = await jsonBody(c);
      let mediaId = appId === "video" ? await keptMediaId(person, c.get("deviceId"), body.media_id) : body.media_id;
      if (appId === "audio" && kind === "liked" && typeof mediaId === "string" && mediaId.startsWith("ytm:")) {
        const saved = saveYouTubeMusic(person, mediaId);
        if (!saved) return c.json({ error: "That song is not available." }, 404);
        mediaId = saved;
      }
      const result = setListed(person, appId, kind, mediaId, body.on);
      if (appId === "audio" && kind === "liked" && body.on === true && typeof body.media_id === "string" && body.media_id.startsWith("ytm:") && result.ok) {
        // A like is already kept if the one person-started offline fetch is refused or quiet.
        void saveYouTubeMusicOffline(person, body.media_id, c.get("deviceId")).catch(() => { /* the like remains in the person's collection */ });
      }
      return result.ok ? c.json({ ok: true as const, ...result.value }, 200) : refuseWith(c, result);
    });
  }

  if (appId === "podcasts") routes.route("/", podcastRoutes());
  if (appId === "video") routes.route("/", videoPlaylistRoutes());

  return routes;
}

/** Mounted once per media app id in app.ts, before `pluginsRoutes`. */
export const mediaAppRoutes: ReadonlyArray<{ id: MediaAppId; routes: ReturnType<typeof createMediaAppRoutes> }> = MEDIA_APP_IDS.map((id) => ({ id, routes: createMediaAppRoutes(id) }));

/**
 * IMG-OPS-02: the Image app's page actions. Image is not a media-library app (no items, progress or likes), so it does not join MEDIA_APPS; it only needs its
 * actions served under /api/plugins/image like the media apps' are. `op` is the same start as POST /api/media-ops/{id} (startLibraryOp), so a page and the
 * route give one answer; `op-apply` saves a previewed result as a new Library picture (the same applyPreview). Each is behind the app gate and the page floor.
 */
export function createImageAppRoutes() {
  const routes = apiRouter();
  gateMediaApp(routes, "image", ["/data/*", "/actions/make", "/actions/op", "/actions/op-apply", "/actions/studio-run", "/actions/studio-comment", "/actions/studio-apply", "/actions/studio-markup", "/actions/studio-reference", "/actions/favorite", "/actions/add-to-collection", "/actions/save-to-cast", "/actions/cancel", "/actions/retry", "/actions/delete"]);
  routes.post("/data/:dataId", requireAuth, async (c, next) => {
    const person = c.get("person");
    if (!appRouteAllowed(person, "image", "data", c.req.param("dataId"), undefined, "open")) return next();
    if (c.req.param("dataId") !== "library") return next();
    const body = await jsonBody(c); const scope = typeof body.scope === "string" ? body.scope : "";
    const collections = imageCollections(person);
    const tile = (collection: (typeof collections)[number]) => ({ id: collection.id, title: collection.title, channel: `${collection.items.length} ${collection.items.length === 1 ? "picture" : "pictures"}`, thumbnail: collection.cover_file_id ? `/api/files/${collection.cover_file_id}/thumb?w=320` : collection.items[0]?.file_id ? `/api/files/${collection.items[0].file_id}/thumb?w=320` : null });
    if (scope === "new-collection") return c.json([{ id: "new", title: "New collection", channel: "Group pictures" }] as never, 200);
    if (scope === "collections") return c.json(collections.map(tile) as never, 200);
    if (scope === "collection" || scope === "collection-header") {
      const collection = collections.find((item) => item.id === body.id);
      if (!collection) return c.json([] as never, 200);
      if (scope === "collection-header") return c.json([{ ...tile(collection), id: collection.id }] as never, 200);
      const files = listLibrary(person, { type: "image", sort: "newest", limit: 500 }).items;
      const rows = collection.items.flatMap((entry, index) => { const file = files.find((item) => item.id === entry.file_id); return file ? [{ id: file.id, title: file.name, subtitle: "", thumbnail: file.thumb_url, collection_id: collection.id, position: index }] : []; });
      return c.json(rows as never, 200);
    }
    return next();
  });
  routes.post("/data/:dataId", requireAuth, async (c, next) => {
    const person = c.get("person");
    if (!appRouteAllowed(person, "image", "data", c.req.param("dataId"), undefined, "open") || c.req.param("dataId") !== "library") return next();
    const body = await jsonBody(c);
    if (body && typeof body === "object" && (body as Record<string, unknown>).scope === "collections") return c.json(imageCollections(person).map((collection) => ({ id: collection.id, title: collection.title })), 200);
    return next();
  });
  routes.post("/actions/add-to-collection", requireAuth, async (c, next) => {
    const person = c.get("person");
    if (!appRouteAllowed(person, "image", "actions", "add-to-collection")) return next();
    const result = addPictureToCollection(person, await jsonBody(c));
    return result.ok ? c.json({ ok: true as const, ...result.value }, 200) : c.json({ error: result.error }, result.status as never);
  });
  routes.post("/actions/make", requireAuth, async (c, next) => {
    const person = c.get("person");
    if (!appRouteAllowed(person, "image", "actions", "make")) return next();
    const read = readPictureMakeBody(await jsonBody(c));
    if (!read.ok) return c.json({ error: read.error, code: "bad_arguments" }, 422);
    const made = await makePictureFor(person, read.body);
    return made.ok ? c.json({ ok: true as const, id: made.ids[0], ids: made.ids, state: getPictureJob(person, made.ids[0]!)?.state ?? "queued", notice: made.notice }, 200) : c.json({ error: made.error, code: made.code }, made.status);
  });
  routes.post("/actions/op", requireAuth, async (c, next) => {
    const person = c.get("person");
    if (!appRouteAllowed(person, "image", "actions", "op")) return next();
    const body = await jsonBody(c);
    const op = typeof body.op === "string" ? body.op : "";
    const read = MediaOpRequest.safeParse(body);
    if (!op || !read.success) return c.json({ error: "Say which operation to run and on which Library picture (op and file_id), then try again.", code: "bad_arguments" }, 422);
    const started = await startLibraryOp(person, op, read.data, c.req.raw.signal);
    return started.ok ? c.json(started.progress as never, 200) : c.json({ error: started.error, code: started.code }, started.status as never);
  });
  routes.post("/actions/op-apply", requireAuth, async (c, next) => {
    const person = c.get("person");
    if (!appRouteAllowed(person, "image", "actions", "op-apply")) return next();
    const body = await jsonBody(c);
    try {
      if (typeof body.token !== "string" || body.token === "") throw new ImageEditError(422, "That result expired. Run the operation again.", "expired");
      return c.json({ version: await applyPreview(person, body.token, typeof body.label === "string" ? body.label : undefined) } as never, 200);
    } catch (error) {
      const mapped = error instanceof ImageEditError ? error : editErrorFrom(error);
      return c.json({ error: mapped.message, code: mapped.code }, mapped.status as never);
    }
  });
  // The reference grid's "Save to cast" (hover on a reference): the picture becomes a cast member named after its Library name. The name rule, the age and
  // surface gates and the look capture are the same as the Library's own Save as character (saveCharacterFromPicture).
  routes.post("/actions/save-to-cast", requireAuth, async (c, next) => {
    const person = c.get("person");
    if (!appRouteAllowed(person, "image", "actions", "save-to-cast")) return next();
    const body = await jsonBody(c);
    const id = typeof body.reference === "string" ? body.reference.split(",")[0]! : "";
    const file = id !== "" ? listLibrary(person, { type: "image", sort: "newest", limit: 60 }).items.find((item) => item.id === id) : undefined;
    if (!file) return c.json({ error: "That picture isn't available any more.", code: "gone" }, 404);
    const name = (file.name || "Reference").replace(/\.[a-z0-9]{2,4}$/i, "").trim().slice(0, CHARACTER_NAME_MAX) || "Reference";
    const saved = await saveCharacterFromPicture(person, { fileId: id, name });
    return saved.ok ? c.json({ ok: true as const, line: saved.line }, 200) : c.json({ error: saved.line, code: "refused" }, saved.status as never);
  });
  routes.post("/actions/favorite", requireAuth, async (c, next) => {
    const person = c.get("person");
    if (!appRouteAllowed(person, "image", "actions", "favorite")) return next();
    const body = await jsonBody(c);
    const id = typeof body.id === "string" ? body.id : "";
    // The mark lives on the Library file id; a picture the person cannot see in their own Library is a 404.
    const visible = id !== "" && listLibrary(person, { type: "image", sort: "newest", limit: 60 }).items.some((file) => file.id === id);
    if (!visible) return c.json({ error: "That picture isn't available any more.", code: "gone" }, 404);
    const asked = body.favorite === true || body.favorite === "true" ? true : body.favorite === false || body.favorite === "false" ? false : undefined;
    return c.json({ ok: true as const, id, favorite: setFavoriteFile(person, id, asked) }, 200);
  });
  // IMAGE-FEED: the Create feed's Stop. Only the person's own queued or running picture job (a finished one stays finished); `cancelPictureJob` answers null for a stranger's job.
  routes.post("/actions/cancel", requireAuth, async (c, next) => {
    const person = c.get("person");
    if (!appRouteAllowed(person, "image", "actions", "cancel")) return next();
    const body = await jsonBody(c);
    const stopped = typeof body.id === "string" ? await cancelPictureJob(person, body.id) : null;
    if (!stopped) return c.json({ error: "That picture isn't there any more. Nothing to stop.", code: "gone" }, 404);
    return c.json({ ok: true as const, id: stopped.id, state: stopped.state }, 200);
  });
  // IMAGE-FEED: Try again. The job's stored request starts a new job through the same start as /actions/make (makePictureFor); the old row stays.
  routes.post("/actions/retry", requireAuth, async (c, next) => {
    const person = c.get("person");
    if (!appRouteAllowed(person, "image", "actions", "retry")) return next();
    const body = await jsonBody(c);
    const source = typeof body.id === "string" ? getPictureJob(person, body.id) : null;
    if (!source) return c.json({ error: "That picture isn't there any more. Make a new one from the words above.", code: "gone" }, 404);
    const made = await makePictureFor(person, { prompt: source.prompt, count: source.request.n, ...(source.request.tier ? { tier: source.request.tier } : {}) });
    return made.ok ? c.json({ ok: true as const, id: made.ids[0], ids: made.ids, state: getPictureJob(person, made.ids[0]!)?.state ?? "queued", notice: made.notice }, 200) : c.json({ error: made.error, code: made.code }, made.status);
  });
  // IMAGE-FEED: Delete. The person's own made picture goes to the Trash through the Library's own delete (`trashFile` answers 404 for another person's file).
  routes.post("/actions/delete", requireAuth, async (c, next) => {
    const person = c.get("person");
    if (!appRouteAllowed(person, "image", "actions", "delete")) return next();
    const body = await jsonBody(c);
    const id = typeof body.id === "string" ? body.id : "";
    if (id === "" || id.startsWith("picture-job:")) return c.json({ error: "Say which picture to move to the Trash, then try again." }, 400);
    const trashed = trashFile(person, id);
    return trashed.ok ? c.json({ ok: true as const, id }, 200) : c.json({ error: "That picture isn't in your Library any more.", code: "gone" }, 404);
  });
  // IMG-STUDIO-02: the Studio page's calls (lib/mediaOps/studio.ts). Each answers in the shape the kit's `image_editor` handler names, or with one plain line.
  const studio = { "studio-run": studioRun, "studio-comment": studioComment, "studio-apply": studioApply, "studio-markup": studioMarkup, "studio-reference": studioReference } as const;
  for (const [name, handler] of Object.entries(studio)) {
    routes.post(`/actions/${name}`, requireAuth, async (c, next) => {
      const person = c.get("person");
      if (!appRouteAllowed(person, "image", "actions", name)) return next();
      try { return c.json((await handler(person, await jsonBody(c), c.req.raw.signal)) as never, 200); }
      catch (error) {
        const mapped = error instanceof ImageEditError ? error : editErrorFrom(error);
        return c.json({ error: mapped.message, code: mapped.code }, mapped.status as never);
      }
    });
  }
  return routes;
}
export const imageAppRoutes = createImageAppRoutes();
