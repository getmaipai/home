// MEDIA-ONLINE-01: the request shapes both follow doors take (POST /api/media/fetch and the Videos app's own actions).
import { z } from "@hono/zod-openapi";

export const SHARED_SCREEN_LINE = "Open Videos on your own phone or computer to add or change saved videos.";

export const FollowBody = z.object({
  url: z.string().min(1).max(2048),
  kind: z.enum(["link", "channel"]).default("link"),
  person_id: z.string().max(64).optional(),
  label: z.string().max(100).optional(),
  auto: z.record(z.string(), z.unknown()).optional(),
  // The save page's one choice: a highest quality, or the sound only.
  choice: z.enum(["1080", "720", "480", "360", "audio"]).optional(),
});

const SINCE_DAYS = { today: 0, week: 7, month: 30, year: 365 } as const;
const sinceDate = (since: "any" | keyof typeof SINCE_DAYS): string | null => since === "any" ? null : new Date(Date.now() - SINCE_DAYS[since] * 86_400_000).toISOString().slice(0, 10);

/** A switch sends `{on}` under one of these names; the server turns each into the stored rule. */
export const FollowPatch = z
  .object({ setting: z.enum(["checking", "remove_watched", "latest_only", "skip_shorts", "home_shown", "home_newest", "no_skip", "notify"]).optional(), on: z.boolean().optional(), min_minutes: z.coerce.number().int().min(0).max(600).optional(), max_minutes: z.coerce.number().int().min(0).max(600).optional(), since: z.enum(["any", "today", "week", "month", "year"]).optional(), save: z.enum(["video", "audio", "none"]).optional(), quality: z.coerce.number().int().optional(), keep: z.coerce.number().int().min(0).max(50).optional(), no_skip: z.boolean().optional(), notify: z.boolean().optional(), skip_shorts: z.boolean().optional(), home_shown: z.boolean().optional(), home_newest: z.boolean().optional(), checking: z.boolean().optional(), remove_watched: z.boolean().optional(), latest_only: z.boolean().optional(), auto: z.record(z.string(), z.unknown()).optional() })
  .strict()
  .transform(({ setting, on, min_minutes, max_minutes, since, save, quality, keep, ...rest }) => {
    // The channel settings page sends one switch as a name and a value.
    const body = setting !== undefined && on !== undefined ? { ...rest, [setting]: on } as typeof rest & { skip_shorts?: boolean } : rest as typeof rest & { skip_shorts?: boolean };
    const skip = body.skip_shorts;
    return {
    ...(body.no_skip === undefined ? {} : { no_skip: body.no_skip }),
    ...(body.notify === undefined ? {} : { notify: body.notify }),
    // How this follow shows on the person's own YouTube Home rows.
    home: { ...(body.home_shown === undefined ? {} : { hidden: !body.home_shown }), ...(body.home_newest === undefined ? {} : { newest: body.home_newest }) },
    ...(body.checking === undefined ? {} : { paused: !body.checking }),
    auto: {
      ...body.auto,
      ...(body.remove_watched === undefined ? {} : { remove_watched: body.remove_watched }),
      ...(body.latest_only === undefined ? {} : { keep_latest: body.latest_only ? 5 : null }),
      ...(skip === undefined ? {} : { skip_shorts: skip }),
      ...(min_minutes === undefined ? {} : { min_duration_s: min_minutes ? min_minutes * 60 : null }),
      ...(max_minutes === undefined ? {} : { max_duration_s: max_minutes ? max_minutes * 60 : null }),
      ...(since === undefined ? {} : { cutoff_date: sinceDate(since) }),
      ...(save === undefined ? {} : { save }),
      ...(quality === undefined ? {} : { quality_max_height: quality }),
      ...(keep === undefined ? {} : { keep_latest: keep || null }),
    },
    };
  });

export const FollowWindowBody = z.object({ hours: z.enum(["any", "night", "early", "day"]) }).strict();
export const FollowCountBody = z.object({ count: z.number().int().min(1).max(10) }).strict();
export const FollowPauseBody = z.object({ person_id: z.string().min(1).max(64).optional(), paused: z.boolean() }).strict();
