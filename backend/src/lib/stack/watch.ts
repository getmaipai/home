// AD-SKIP-WATCH-01: the Stack's "watch" service as Home sees it (owner-approved contract, 2026-11-28). A watch is anonymous and keyed by the
// feed address alone; Home owns who follows what and who skips what. Home parses what the Stack sends so a changed shape fails loudly here,
// not as a blank row on a screen.
import { z } from "zod";

export const WATCH_INTERVALS = [30, 60, 360, 1440] as const;
export type WatchInterval = (typeof WATCH_INTERVALS)[number];

export const StackWatchSchema = z.object({
  id: z.string().min(1), feedUrl: z.string().min(1), intervalMin: z.number(), enabled: z.boolean(),
  lastCheckedAt: z.string().nullable().optional(), nextCheckAt: z.string().nullable().optional(),
  state: z.enum(["idle", "checking", "backoff"]), failCount: z.number().optional(), lastError: z.string().nullable().optional(), title: z.string().nullable().optional(),
});
export type StackWatch = z.infer<typeof StackWatchSchema>;

export const WATCH_EPISODE_STATES = ["queued", "downloading", "transcribing", "detecting", "ready", "failed", "skipped"] as const;
export const StackWatchEpisodeSchema = z.object({
  guid: z.string().min(1), enclosureUrl: z.string().optional(), title: z.string().optional(), publishedAt: z.string().nullable().optional(),
  state: z.enum(WATCH_EPISODE_STATES), percent: z.number().nullable().optional(), fileSha256: z.string().nullable().optional(), reason: z.string().nullable().optional(),
  fix: z.object({ label: z.string(), action: z.string() }).nullable().optional(), updatedAt: z.string().nullable().optional(),
});
export type StackWatchEpisode = z.infer<typeof StackWatchEpisodeSchema>;

export const StackWatchStatusSchema = z.object({ watch: StackWatchSchema, episodes: z.array(StackWatchEpisodeSchema) });
export type StackWatchStatus = z.infer<typeof StackWatchStatusSchema>;

export interface StackWatchRegistration { feedUrl: string; intervalMin?: WatchInterval; backfill?: number; userAgent?: string }

/** One `watch.episode` or `watch.checked` frame from the Stack's event feed (the envelope's `data`). */
export type StackWatchEvent =
  | { type: "watch.episode"; data: { watchId: string; feedUrl: string; guid: string; state: StackWatchEpisode["state"]; percent?: number | null; fileSha256?: string | null; reason?: string | null } }
  | { type: "watch.checked"; data: { watchId: string; feedUrl: string; newEpisodes?: number } };

/** Splits server-sent-event text into frames, returning the unfinished tail. Pure, so it is tested without a socket. */
export function parseSseChunk(buffer: string): { frames: Array<{ event: string; data: string }>; rest: string } {
  const frames: Array<{ event: string; data: string }> = [];
  const parts = buffer.split(/\r?\n\r?\n/);
  const rest = parts.pop() ?? "";
  for (const part of parts) {
    let event = "message";
    const data: string[] = [];
    for (const line of part.split(/\r?\n/)) {
      if (line.startsWith(":")) continue;
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
    }
    if (data.length) frames.push({ event, data: data.join("\n") });
  }
  return { frames, rest };
}

/** Reads a `watch.*` frame from the feed's JSON envelope `{ id, at, seq, data }`; anything else is not ours and gives null. */
export function watchEventFrom(frame: { event: string; data: string }): StackWatchEvent | null {
  if (frame.event !== "watch.episode" && frame.event !== "watch.checked") return null;
  try {
    const envelope = JSON.parse(frame.data) as { data?: Record<string, unknown> };
    const data = envelope.data;
    if (!data || typeof data.feedUrl !== "string") return null;
    return { type: frame.event, data } as StackWatchEvent;
  } catch { return null; }
}
