import { createRoute, z } from "@hono/zod-openapi";
import { apiRouter, errorResponses } from "@/lib/openapi";
import { requireAuth } from "@/middleware/auth";
import { composerModesFor } from "@/lib/composer/modes";
import { writePrompt } from "@/lib/media/promptWriter";
import { autoDetails } from "@/lib/media/detailAuto";
import { routeAudience } from "@/lib/pictures/audience";
import { promptCheck } from "@/lib/pictures/promptDoor";
import { promptRefusalLineFor } from "@/lib/pictures/ageCheck";
import { listCast } from "@/lib/cast";
import { getFragment } from "@/lib/media/templates";
import { VIDEO_LOOKS } from "@/lib/videos/recipes";
import { videoRecipeFor } from "@/lib/videos/recipes";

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
    200: { description: "The written paragraph. It is only text: nothing is made until the person presses Make.", content: { "application/json": { schema: z.object({ text: z.string(), added: z.array(z.string()).optional() }) } } },
    ...errorResponses({ 422: "The words or the written text were refused by the age and surface gates", 503: "The writer is not ready" }),
  },
});
composerRoutes.openapi(writeRoute, async (c) => {
  const actor = c.get("person");
  const body = c.req.valid("json");
  const audience = routeAudience(actor);
  const surface = body.surface === "image" ? "picture" : "clip";
  const refuse = (text: string): ReturnType<typeof promptCheck>["refusal"] => promptCheck(audience, surface, text).refusal;
  const typedRefusal = body.words.trim() ? refuse(body.words) : null;
  if (typedRefusal) return c.json({ error: promptRefusalLineFor(typedRefusal, surface === "picture" ? "picture" : "video", actor, audience.band, body.words, "That can't be made here. Change the words and try again."), code: typedRefusal }, 422) as never;
  const entries = listCast(actor, audience.band);
  const chosen = body.cast.map((id) => entries.find((e) => e.id === id || e.subject_id === id || e.synth_id === id || e.person_id === id)).filter((e): e is NonNullable<typeof e> => Boolean(e));
  const people = chosen.filter((e) => e.subject_kind !== "place");
  const place = chosen.find((e) => e.subject_kind === "place");
  const chips: string[] = [];
  const chosenFragments: string[] = [];
  let look: string | undefined;
  for (const [key, raw] of Object.entries(body.chips)) {
    const value = String(raw);
    if (!value || value === "none" || value === "auto") continue;
    if (key === "look") { const found = VIDEO_LOOKS.find((l) => l.id === value); if (found && found.wording) look = found.label; continue; }
    if (key === "camera") { const found = videoRecipeFor(value); if (found) chips.push(found.label); continue; }
    const fragment = key.startsWith("card_") || key.startsWith("look_") ? getFragment(value) : null;
    if (fragment) { chips.push(fragment.prompt); chosenFragments.push(fragment.id); }
  }
  // DETAIL-LIB-01: the detail library's automatic add-ons (a light breeze outdoors, window light, dust in the beam). The writer is running because the person asked or left the box empty, so these join the brief; they are listed back as `added` so each can be taken out.
  const auto = body.surface === "image" ? [] : autoDetails({ actor, words: [body.words, place?.name, place?.locked_description].filter(Boolean).join(". "), chosen: chosenFragments });
  for (const detail of auto) chips.push(detail.prompt);
  const made = await writePrompt({
    surface: body.surface, words: body.words, cast: people.map((e) => ({ name: e.name, description: e.locked_description || e.look.description })),
    place: place ? `${place.name}: ${place.locked_description || place.look.description}` : undefined, look, chips,
    seconds: body.seconds, previous: body.previous, another: body.another,
  }, { check: refuse });
  if (!made.ok) return c.json({ error: made.line, code: made.code }, made.status) as never;
  return c.json({ text: made.text, ...(auto.length ? { added: auto.map((d) => d.label) } : {}) }, 200);
});
