import { keptMediaId } from "@/lib/videos/moments";
import type { PersonRow } from "@/types";
// MEDIA-PARITY-02 (Videos): the routes the playlist and history actions call, under /api/plugins/video. Rules live in lib/videos/playlists.ts and history.ts.
import { jsonBody } from "@/lib/validation";
import { apiRouter, respond } from "@/lib/openapi";
import { requireAuth } from "@/middleware/auth";
import { cloneVideoPlaylist, createVideoPlaylist, deleteVideoPlaylist, downloadVideoPlaylist, playVideoPlaylist, removeFromVideoPlaylist, renameVideoPlaylist, reorderVideoPlaylist, saveToVideoPlaylist } from "@/lib/videos/playlists";
import { clearYoutubeHistory, removeFromHistory, youtubeHistory } from "@/lib/videos/history";
import { addMoment, noteLastMoment, removeMoment } from "@/lib/videos/moments";
import { webWatchEntry } from "@/lib/media/webWatch";
import { webVideoLookup } from "@/lib/media/youtubeLookup";
import { knownWebVideo } from "@/lib/media/youtubeBrowse";
import { addPick, togglePickVote } from "@/lib/media/familyPicks";
import { onSharedScreen } from "@/lib/media/webWatch";

const kept = async (c: { get: (key: never) => unknown }, body: Record<string, unknown>) => ({ ...body, media_id: await keptMediaId(c.get("person" as never) as PersonRow, c.get("deviceId" as never) as string | undefined, body.media_id) });

export function videoPlaylistRoutes() {
  const routes = apiRouter();
  routes.get("/history/youtube", requireAuth, (c) => c.json(youtubeHistory(c.get("person"), c.req.query("q") ?? "", onSharedScreen(c.get("deviceId"))) as never, 200));
  routes.post("/history/youtube/clear", requireAuth, (c) => respond(c, clearYoutubeHistory(c.get("person"), onSharedScreen(c.get("deviceId")))));
  routes.post("/playlists/new", requireAuth, async (c) => { const body = await jsonBody(c); return respond(c, createVideoPlaylist(c.get("person"), body.title, body.description)); });
  routes.post("/playlists/clone", requireAuth, async (c) => respond(c, cloneVideoPlaylist(c.get("person"), await jsonBody(c), onSharedScreen(c.get("deviceId")))));
  routes.get("/playlists/:id/play", requireAuth, async (c) => respond(c, playVideoPlaylist(c.get("person"), c.req.param("id"), c.req.query("shuffle") === "1", onSharedScreen(c.get("deviceId")))));
  routes.post("/playlists/play", requireAuth, async (c) => {
    const body = await jsonBody(c);
    return respond(c, playVideoPlaylist(c.get("person"), typeof body.playlist_id === "string" ? body.playlist_id : "", body.shuffle === true, onSharedScreen(c.get("deviceId"))));
  });
  routes.post("/playlists/download", requireAuth, async (c) => respond(c, await downloadVideoPlaylist(c.get("person"), await jsonBody(c), onSharedScreen(c.get("deviceId")))));
  routes.post("/playlists/save", requireAuth, async (c) => respond(c, saveToVideoPlaylist(c.get("person"), await kept(c, await jsonBody(c)))));
  routes.post("/playlists/reorder", requireAuth, async (c) => respond(c, reorderVideoPlaylist(c.get("person"), await jsonBody(c))));
  routes.post("/playlists/remove", requireAuth, async (c) => respond(c, removeFromVideoPlaylist(c.get("person"), await jsonBody(c))));
  routes.post("/playlists/rename", requireAuth, async (c) => respond(c, renameVideoPlaylist(c.get("person"), await jsonBody(c))));
  routes.post("/playlists/delete", requireAuth, async (c) => respond(c, deleteVideoPlaylist(c.get("person"), await jsonBody(c))));
  routes.post("/history/remove", requireAuth, async (c) => respond(c, removeFromHistory(c.get("person"), await jsonBody(c))));
  routes.post("/picks/add", requireAuth, async (c) => respond(c, addPick(c.get("person"), String((await kept(c, await jsonBody(c))).media_id ?? ""))));
  routes.post("/picks/vote", requireAuth, async (c) => respond(c, togglePickVote(c.get("person"), String((await jsonBody(c)).media_id ?? ""))));
  routes.post("/moment", requireAuth, async (c) => {
    const person = c.get("person");
    const body = await jsonBody(c);
    // A video Home has not saved is judged exactly as its watch page judges it; a title is needed to keep a record of it.
    const video = typeof body.video_id === "string" ? await webWatchEntry(person, c.get("deviceId"), body.video_id, (id) => webVideoLookup(id) ?? knownWebVideo(id)) : null;
    return respond(c, addMoment(person, body, video?.title ? video : null));
  });
  routes.post("/moment/note", requireAuth, async (c) => respond(c, noteLastMoment(c.get("person"), await jsonBody(c))));
  routes.post("/moment/remove", requireAuth, async (c) => respond(c, removeMoment(c.get("person"), await jsonBody(c))));
  return routes;
}
