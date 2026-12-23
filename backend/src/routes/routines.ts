// HOME-06: describe a routine in plain words and get a DRAFT of schedule entries back. Writes nothing; accepting an entry
// uses the existing POST /api/turn-schedules, so its limits and age rules apply unchanged. Adults only, own profile.
import { createRoute, z } from "@hono/zod-openapi";
import { apiRouter, errorResponses } from "@/lib/openapi";
import { requireAuth } from "@/middleware/auth";
import { fileTypeFromBuffer } from "file-type";
import { draftRoutine, RoutineEntry, ROUTINE_TEXT_MAX } from "@/lib/schedules/routineDraft";
import { draftRoutineFromPhoto } from "@/lib/schedules/routinePhoto";
import { scheduleActor } from "@/lib/schedules/guard";
import { photoUploadsAllowed } from "@/lib/chatPictures";
import { cleanChatImage } from "@/lib/imageUpload";
import { NOT_AVAILABLE_HERE } from "@/lib/notAvailable";
import { MAX_CHAT_IMAGE_BYTES, CHAT_IMAGE_REFUSAL } from "@/wire";

const Body = z.object({ text: z.string().min(1).max(ROUTINE_TEXT_MAX) }).openapi("RoutineDraftRequest");
const Draft = z.object({ entries: z.array(RoutineEntry), warnings: z.array(z.string()) }).openapi("RoutineDraft");

const draftRouteDef = createRoute({
  method: "post", path: "/draft", tags: ["ScheduledJobs"], summary: "Draft a routine from plain words (saves nothing)", middleware: [requireAuth] as const,
  request: { body: { content: { "application/json": { schema: Body } }, required: true } },
  responses: {
    200: { content: { "application/json": { schema: Draft } }, description: "Draft entries to review. Nothing is created." },
    ...errorResponses({ 400: "Nothing to draft from", 401: "Sign in to draft a routine", 403: "Not available", 502: "The draft could not be read", 503: "The draft model is not available" }),
  },
});

export const routinesRoutes = apiRouter();

routinesRoutes.openapi(draftRouteDef, async (c) => {
  const person = c.get("person");
  const result = await draftRoutine(c.req.valid("json").text, { id: person.id, role: person.role });
  if (result.ok) return c.json({ entries: result.entries, warnings: result.warnings }, 200);
  const status = result.reason === "not_allowed" ? 403 : result.reason === "empty" ? 400 : result.reason === "unreadable" ? 502 : 503;
  return c.json({ error: result.text }, status);
});

const PHOTO_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"]);
const photoRouteDef = createRoute({
  method: "post", path: "/draft-photo", tags: ["ScheduledJobs"], summary: "Draft a routine from a photo of a letter, label or timetable (saves nothing, keeps nothing)", middleware: [requireAuth] as const,
  request: { body: { content: { "multipart/form-data": { schema: z.object({ file: z.any() }) } }, required: true } },
  responses: {
    200: { content: { "application/json": { schema: Draft } }, description: "Draft entries to review. Nothing is created and the photo is not kept." },
    ...errorResponses({ 400: "No photo sent", 401: "Sign in to draft a routine", 403: "Not available", 413: "The photo is too large", 415: "Not a supported photo", 502: "The photo could not be read", 503: "The vision model is not available" }),
  },
});

// The picture is read into memory for this request only and goes to the vision model; it is never written to disk or the log.
routinesRoutes.openapi(photoRouteDef, async (c) => {
  const person = c.get("person");
  if (!scheduleActor({ id: person.id, role: person.role })) return c.json({ error: "Only an adult can set up a routine. Ask an adult in your household to do it." }, 403);
  if (!photoUploadsAllowed(person)) return c.json({ error: NOT_AVAILABLE_HERE }, 403);
  const file = (await c.req.parseBody()).file;
  if (!(file instanceof File)) return c.json({ error: "Choose a photo first." }, 400);
  if (file.size > MAX_CHAT_IMAGE_BYTES) return c.json({ error: CHAT_IMAGE_REFUSAL }, 413);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const detected = await fileTypeFromBuffer(bytes);
  if (!detected || !PHOTO_TYPES.has(detected.mime)) return c.json({ error: "That file is not a supported picture. Use a JPEG, PNG, WebP or HEIC photo." }, 415);
  let cleaned;
  try { cleaned = await cleanChatImage(bytes); } catch { return c.json({ error: "That photo could not be read. Nothing was saved. Try another photo." }, 415); }
  const result = await draftRoutineFromPhoto(cleaned.bytes, { id: person.id, role: person.role });
  if (result.ok) return c.json({ entries: result.entries, warnings: result.warnings }, 200);
  const status = result.reason === "not_allowed" ? 403 : result.reason === "empty" ? 400 : result.reason === "unreadable" ? 502 : 503;
  return c.json({ error: result.text }, status);
});
