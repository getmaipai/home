// MEDIA-ONLINE-01: the request shapes both follow doors take (POST /api/media/fetch and the Videos app's own actions).
import { z } from "@hono/zod-openapi";

export const SHARED_SCREEN_LINE = "Open Videos on your own phone or computer to add or change saved videos.";

export const FollowBody = z.object({
  url: z.string().min(1).max(2048),
  kind: z.enum(["link", "channel"]).default("link"),
  person_id: z.string().max(64).optional(),
  label: z.string().max(100).optional(),
  auto: z.record(z.string(), z.unknown()).optional(),
});

/** A switch sends `{on}` under one of these names; the server turns each into the stored rule. */
export const FollowPatch = z
  .object({ home_shown: z.boolean().optional(), home_newest: z.boolean().optional(), checking: z.boolean().optional(), remove_watched: z.boolean().optional(), latest_only: z.boolean().optional(), auto: z.record(z.string(), z.unknown()).optional() })
  .strict()
  .transform((body) => ({
    // How this follow shows on the person's own YouTube Home rows.
    home: { ...(body.home_shown === undefined ? {} : { hidden: !body.home_shown }), ...(body.home_newest === undefined ? {} : { newest: body.home_newest }) },
    ...(body.checking === undefined ? {} : { paused: !body.checking }),
    auto: { ...body.auto, ...(body.remove_watched === undefined ? {} : { remove_watched: body.remove_watched }), ...(body.latest_only === undefined ? {} : { keep_latest: body.latest_only ? 5 : null }) },
  }));

export const FollowCountBody = z.object({ count: z.number().int().min(1).max(10) }).strict();
export const FollowPauseBody = z.object({ person_id: z.string().min(1).max(64).optional(), paused: z.boolean() }).strict();
