import { createRoute, z } from "@hono/zod-openapi";
import { apiRouter, errorResponses } from "@/lib/openapi";
import { requireAuth } from "@/middleware/auth";
import { composerModesFor } from "@/lib/composer/modes";
import { writeFor } from "@/lib/media/writeFor";
import { speakerAgeBand } from "@/lib/ageBand";
import { listCast } from "@/lib/cast";
import { briefFor } from "@/lib/media/brief";
import { resolveChips } from "@/lib/media/brief/chips";

// ONE-COMPOSER-2026-11-13 (COMPOSER-03): the modes of the one composer as data, for this person. Read once when a composer mounts; it is
// never polled for status (readiness is the live health query's), and nothing here is logged beyond the request line.
export const composerRoutes = apiRouter();
const option = z.object({ value: z.union([z.string(), z.number()]), label: z.string(), detail: z.string().optional() });
const mode = z.object({
  id: z.string(), label: z.string(), icon: z.string(), route: z.string().nullable(), engine: z.enum(["image", "video", "music", "voices"]).nullable(), placeholder: z.string(),
  references: z.array(z.object({ id: z.string(), label: z.string(), kind: z.enum(["picture", "character", "place", "audio", "video"]), max: z.number().int().min(1).max(3).optional() })),
  chips: z.array(z.object({ id: z.string(), label: z.string(), group: z.string().optional(), icon: z.string().optional(), iconOnly: z.boolean().optional(), quiet: z.union([z.string(), z.number()]).optional(), disabledWhen: z.object({ chip: z.string(), value: z.union([z.string(), z.number()]), reason: z.string() }).optional(), options: z.array(option.extend({ icon: z.string().optional() })), default: z.union([z.string(), z.number()]) })),
  presets: z.object({ label: z.string(), chips: z.array(z.object({ id: z.string(), label: z.string(), default: z.string(), options: z.array(z.object({ value: z.string(), label: z.string(), text: z.string() })) })) }).nullable(),
  tools: z.array(z.enum(["clear", "improve", "lyrics"])),
  primary: z.object({ label: z.string() }),
  quality: z.object({ default: z.string(), options: z.array(option) }).nullable(),
  availability: z.enum(["ready", "starting", "unavailable"]).nullable(),
  disabledReason: z.string().nullable(),
  comingSoon: z.string().nullable().optional(),
});
const listRoute = createRoute({
  method: "get", path: "/modes", tags: ["Media"], summary: "The composer's modes this person may use, with each mode's slots, chips and presets", middleware: [requireAuth] as const,
  responses: { 200: { description: "Ask first, then Picture, Video and Song where the person's band, the household and the app allow them. Additive.", content: { "application/json": { schema: z.object({ band: z.enum(["child", "teen", "adult"]), modes: z.array(mode) }) } } }, ...errorResponses({ 401: "Not signed in" }) },
});
composerRoutes.openapi(listRoute, async (c) => c.json(await composerModesFor(c.get("person")), 200));

// WRITE-IT-01: "Write it for me". One route for Video Create, Image Create and the film shot card; the text comes back to the prompt box and
// is checked again, like any typed words, when the person makes the clip. Typed words and written text both pass the filter door here.
const writeBody = z.object({
  surface: z.enum(["video", "image", "film"]),
  words: z.string().max(4000).default(""),
  cast: z.array(z.string().max(200)).max(6).default([]),
  chips: z.record(z.string().max(40), z.union([z.string().max(200), z.number()])).default({}),
  seconds: z.number().min(1).max(120).optional(),
  previous: z.string().max(4000).optional(),
  another: z.boolean().optional(),
});
const writeRoute = createRoute({
  method: "post", path: "/write", tags: ["Media"], summary: "Write one present-tense prompt paragraph from a few words, the cast, the chips and the previous shot", middleware: [requireAuth] as const,
  request: { body: { content: { "application/json": { schema: writeBody } } } },
  responses: {
    200: { description: "The written paragraph. It is only text: nothing is made until the person presses Make.", content: { "application/json": { schema: z.object({ text: z.string() }) } } },
    ...errorResponses({ 422: "The words or the written text were refused by the age and surface gates", 503: "The writer is not ready" }),
  },
});
composerRoutes.openapi(writeRoute, async (c) => {
  const actor = c.get("person");
  const body = c.req.valid("json");
  const entries = listCast(actor, speakerAgeBand(actor, new Date()));
  const chosen = body.cast.map((id) => entries.find((e) => e.id === id || e.subject_id === id || e.synth_id === id || e.person_id === id)).filter((e): e is NonNullable<typeof e> => Boolean(e));
  const resolved = resolveChips(body.chips);
  const made = await writeFor(actor, { surface: body.surface, words: body.words, chosen, look: resolved.look, chips: resolved.legacy, seconds: body.seconds, previous: body.previous, another: body.another });
  if (!made.ok) return c.json({ error: made.line, code: made.code }, made.status) as never;
  return c.json({ text: made.text }, 200);
});

const briefBody = z.object({
  surface: z.enum(["video", "image", "film_shot", "edit", "song", "sound", "voiceover"]),
  words: z.string().max(4000).default(""), cast: z.array(z.string().max(200)).max(6).default([]),
  chips: z.record(z.string().max(40), z.union([z.string().max(200), z.number()])).default({}),
  seconds: z.number().min(1).max(120).optional(), previous: z.string().max(4000).optional(), another: z.boolean().optional(),
  use_my_words_exactly: z.boolean().optional(), answer: z.string().max(4000).optional(),
  media: z.enum(["picture", "video"]).optional(),
});
const briefRoute = createRoute({
  method: "post", path: "/brief", tags: ["Media"], summary: "Compose a structured media brief from the person's words, cast and choices", middleware: [requireAuth] as const,
  request: { body: { content: { "application/json": { schema: briefBody } } } },
  responses: {
    200: { description: "The composed media brief and its plain description", content: { "application/json": { schema: z.object({ brief: z.record(z.string(), z.unknown()), note: z.string().nullable(), passthrough: z.boolean() }) } } },
    ...errorResponses({ 422: "The words were refused by the age and surface gates" }),
  },
});
composerRoutes.openapi(briefRoute, async (c) => {
  const actor = c.get("person"), body = c.req.valid("json");
  const entries = listCast(actor, speakerAgeBand(actor, new Date()));
  const chosen = body.cast.map((id) => entries.find((e) => e.id === id || e.subject_id === id || e.synth_id === id || e.person_id === id)).filter((e): e is NonNullable<typeof e> => Boolean(e));
  const result = await briefFor(actor, { surface: body.surface, words: body.words, chosen, chips: body.chips, seconds: body.seconds, previous: body.previous, another: body.another, useMyWordsExactly: body.use_my_words_exactly, answer: body.answer, media: body.media });
  if (!result.ok) return c.json({ error: result.line, code: result.code }, 422);
  return c.json({ brief: result.brief, note: result.note, passthrough: result.passthrough }, 200);
});
