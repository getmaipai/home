// LYRICS-LOOKUP: the single "look up lyrics" action behind the music player's
// lyrics button. Every gate from the app's eligibility check (readability, band,
// the household setting, scanned-vs-generated, a title and an artist, the
// one-lookup-per-track receipt) runs here before the network call, and the
// paused state (lyricsReceipts) plus the shared one-per-second bucket
// (rateLimiter) keep the hub from hammering lrclib.net. A hit is re-checked
// against the reader's band before it is stored, so lyrics never serve to a
// band the text would fail.
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { mediaItems, mediaSources } from "@/db/schema";
import type { PersonRow } from "@/types";
import { getHouseholdSettingValue } from "@/lib/settings";
import { tryConsume } from "@/lib/rateLimiter";
import { mediaAppAllowed, readableIn } from "./appHost";
import { bandAllows, bandOkAtIngest, mediaBandOf, wordsAllowFor } from "./band";
import { filterWebVideos, onSharedScreen } from "./webWatch";
import { stampMediaById } from "@/lib/filter/ratingsSweep";
import { startLibraryAlign } from "@/lib/music/libraryAlign";
import { lookupLyrics } from "./lyricsLookup";
import { knownYouTubeMusic } from "./youtubeMusic";
import { hasReceipt, isPaused, recordReceipt, recordRefusal, recordSuccess } from "./lyricsReceipts";
import type { MediaItem } from "./model";
import type { Result } from "@/lib/result";

// One lookup per second across the whole household for this host (the shared
// net bucket the music app declares).
const LOOKUP_BUCKET_KEY = "net:lyrics:lrclib.net";

// The scanned-track test the music app's eligibility check reuses (musicApp.ts):
// a track a real music source scanned in, never a generated-library song.
function isScannedTrack(item: MediaItem): boolean {
  if (item.provenance === "music:generated-library") return false;
  if (!item.source_id || item.source_id.startsWith("msrc-made")) return false;
  return db.select({ id: mediaSources.id }).from(mediaSources).where(eq(mediaSources.id, item.source_id)).get() !== undefined;
}

export type LookupResult = Result<Record<string, unknown>, 400 | 403 | 404 | 429>;

export async function lookupLyricsFor(
  person: PersonRow,
  mediaId: unknown,
  deps?: { fetch?: typeof fetch; nowMs?: () => number; deviceId?: string },
): Promise<LookupResult> {
  const now = deps?.nowMs?.() ?? Date.now();
  if (typeof mediaId === "string" && mediaId.startsWith("ytm:")) {
    const videoId = mediaId.slice(4);
    const known = knownYouTubeMusic(videoId);
    if (!known || mediaBandOf(person) === "child" || getHouseholdSettingValue("youtube.enabled") !== true || getHouseholdSettingValue("music.lyrics_online") === false || onSharedScreen(deps?.deviceId) || !mediaAppAllowed(person, "audio") || !filterWebVideos({ person }, [known]).length || !known.title?.trim() || !known.channelTitle?.trim()) return { ok: true, value: { lookup: "none" } };
    if (hasReceipt(mediaId) || isPaused(now)) return { ok: true, value: { lookup: "paused" } };
    if (!tryConsume(LOOKUP_BUCKET_KEY, { capacity: 1, refillPerSecond: 1 }, now)) return { ok: true, value: { lookup: "paused" } };
    const outcome = await lookupLyrics({ title: known.title, artist: known.channelTitle, durationS: known.durationS }, { fetch: deps?.fetch });
    if (outcome.outcome === "refused") { recordRefusal(now); return { ok: true, value: { lookup: "paused" } }; }
    if (outcome.outcome === "miss") { recordSuccess(); recordReceipt(mediaId, "miss", now); return { ok: true, value: { lookup: "none" } }; }
    if (!wordsAllowFor(person, outcome.text)) { recordSuccess(); recordReceipt(mediaId, "miss", now); return { ok: true, value: { lookup: "none" } }; }
    recordSuccess(); recordReceipt(mediaId, "hit", now);
    return { ok: true, value: { lookup: "found", lyrics: outcome.text, ...(outcome.timed ? { timed_lyrics: outcome.timed } : {}) } };
  }
  const item = typeof mediaId === "string" ? readableIn(person, "audio", mediaId) : null;
  if (!item) return { ok: false, status: 404, error: "That song is not in the library." };

  const currentLyrics = bandAllows(person, item) ? item.lyrics : null;
  const fields: Record<string, unknown> = currentLyrics
    ? { lyrics: currentLyrics.text, ...(currentLyrics.timed ? { timed_lyrics: currentLyrics.timed } : {}) }
    : {};

  // No request (any one of): lyrics already there, the setting off, a child, a
  // generated song, no title or artist, or this track was already looked up.
  if (currentLyrics) return { ok: true, value: { lookup: "none", ...fields } };
  if (getHouseholdSettingValue("music.lyrics_online") === false) return { ok: true, value: { lookup: "none", ...fields } };
  if (mediaBandOf(person) === "child") return { ok: true, value: { lookup: "none", ...fields } };
  if (!isScannedTrack(item)) return { ok: true, value: { lookup: "none", ...fields } };
  const title = item.title;
  const artist = item.artist;
  if (artist === null || artist === "" || title === "") return { ok: true, value: { lookup: "none", ...fields } };
  if (hasReceipt(item.id)) return { ok: true, value: { lookup: "none", ...fields } };

  // Paused (after a refusal or a 429) and the shared bucket both answer
  // without fetching.
  if (isPaused(now)) return { ok: true, value: { lookup: "paused" } };
  if (!tryConsume(LOOKUP_BUCKET_KEY, { capacity: 1, refillPerSecond: 1 }, now)) return { ok: true, value: { lookup: "paused" } };

  const outcome = await lookupLyrics({ title, artist, album: item.album, durationS: item.duration_s }, { fetch: deps?.fetch });
  if (outcome.outcome === "refused") {
    recordRefusal(now);
    return { ok: true, value: { lookup: "paused" } };
  }
  if (outcome.outcome === "miss") {
    recordSuccess();
    recordReceipt(item.id, "miss", now);
    return { ok: true, value: { lookup: "none" } };
  }
  // A hit: remember it was tried either way, then re-check the text against
  // this reader's band before storing it (lyrics never serve to a failing band).
  recordSuccess();
  recordReceipt(item.id, "hit", now);
  const newLyrics = { source: "lrclib", text: outcome.text, ...(outcome.timed ? { timed: outcome.timed } : {}) };
  // RULES.md C9: fetched lyrics have no stamp yet, so the words are checked as they arrive (`bandAllows` reads only the stored stamp since FILTER-MEDIA-01).
  if (!bandAllows(person, item) || !wordsAllowFor(person, newLyrics.text)) return { ok: true, value: { lookup: "none" } };
  // RULES.md C9: stored content is rated when it arrives and the rating is stored. The item's band is computed at ingest from its words INCLUDING its lyrics (`bandOkAtIngest`), so the new lyrics
  // re-rate it here: lyrics that trip the floor make the item adult (unless an adult already marked it), and the stamp is rewritten from the stored row. A minor is never served them: the item is adult.
  const tripped = bandOkAtIngest({ explicit: item.advisory.explicit, title: item.title, description: item.description, lyrics: newLyrics.text, also: [item.subtitle, item.artist, item.album, item.series, item.author] }).advisorySource === "classifier";
  const band = item.verified_by_person_id || !tripped ? item.band_ok : "adult";
  db.update(mediaItems).set({ lyrics: JSON.stringify(newLyrics), bandOk: band }).where(eq(mediaItems.id, item.id)).run();
  stampMediaById(item.id);
  // MUSIC-GEN-20c: word timing for the new synced lyrics runs in the background; the answer below does not wait for it.
  void startLibraryAlign(person, { ...item, lyrics: newLyrics }, { lrclibDurationS: outcome.durationS });
  return {
    ok: true,
    value: { lookup: "found", lyrics: outcome.text, ...(outcome.timed ? { timed_lyrics: outcome.timed } : {}) },
  };
}
