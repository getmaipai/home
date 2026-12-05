// MUSIC-LIKE-01: the Player's "Create a band like this" and "Create a song like this" buttons land here with the playing song's
// media id. The page writes one short chat message and hands it to the chat's `?ask=` entry. A band ask carries the song's
// `maipai://audio/track/<id>` reference, so the turn offers `make_band` for that object (never for the wording). A song ask
// carries the song's genre as a plain style brief plus the reference for the song-style seed, never its title or words: a like-this is a brief, never a copy.
import { useEffect, useState } from "react";
import { Navigate, useLocation, useNavigate } from "react-router-dom";
import { EmptyState } from "@maipai/ui/src/primitives/EmptyState";
import { api, type Roster } from "@/lib/api";

export const BAND_PROMPT = "Create a band like this song, with a first single.";
export const SONG_PROMPT = "Make me a new song in a similar style. New words and a new tune, not a copy.";

export function likeThisMessage(op: "band" | "song", id: string, genre?: string): string {
  if (op === "band") return `${BAND_PROMPT}\n\nmaipai://audio/track/${id}`;
  // The song reference lets `make_song_style` record the seed in the song-style record; the title and words stay out of the ask.
  return `${genre ? `${SONG_PROMPT} The style is ${genre}.` : SONG_PROMPT}\n\nmaipai://audio/track/${id}`;
}

export function MusicLikeThisPage({ person }: { person: Roster }) {
  const location = useLocation();
  const navigate = useNavigate();
  const state = (location.state as { pageState?: { id?: unknown; op?: unknown } } | null)?.pageState;
  const id = typeof state?.id === "string" ? state.id : "";
  const op = state?.op === "song" ? "song" : "band";
  const [genre, setGenre] = useState<string | null>(op === "song" && id ? null : "");
  const child = person.age_band === "child";
  const adultOnly = op === "band" && person.age_band !== "adult";
  useEffect(() => {
    if (genre !== null || !id) return;
    let live = true;
    api.mediaItem(id).then((r) => { if (live) setGenre(String((r.item as { genre?: unknown }).genre ?? "").slice(0, 80)); }).catch(() => { if (live) setGenre(""); });
    return () => { live = false; };
  }, [genre, id]);
  if (id && !child && !adultOnly) {
    if (genre === null) return null;
    return <Navigate to={`/chat?ask=${encodeURIComponent(likeThisMessage(op, id, genre))}`} replace />;
  }
  // UNSEEN-01 (C10): a page this person may not use is absent: it sends them home without a word.
  if (child || adultOnly) return <Navigate to="/" replace />;
  const message = "This song is not available. Go back to Audio and pick it again.";
  return <EmptyState icon="music" text={message} actionLabel="Back to Audio" onAction={() => navigate("/apps/audio")} />;
}
