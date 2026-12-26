import { requireAdultActor } from "@/lib/perception/cameraSource";
import { CHAT_UPLOAD_SOURCE, takeIn } from "@/lib/perception/intake";
import { and, eq } from "drizzle-orm";
import { createRoute, z } from "@hono/zod-openapi";
import { apiRouter, errorResponses, idParamSchema } from "@/lib/openapi";
import { requireAuth } from "@/middleware/auth";
import { attachments, conversationTurns } from "@/db/schema";
import { db } from "@/db";
import { newFileId } from "@/lib/id";
import { insertProvisionalTurn, isTemporaryConversation, resolveOrCreateConversation } from "@/lib/conversationHistory";
import { createAttachment, readAttachmentForConversation, storeTemporaryChatImage, getTemporaryChatImage, getTemporaryChatImageForReader, temporaryChatImagesForTurn } from "@/lib/attachments";
import { photoUploadsAllowed } from "@/lib/chatPictures";
import { redactCredentials } from "@/lib/memoryContentPolicy";
import { cleanChatImage, chatImageThumbnail } from "@/lib/imageUpload";
import { MAX_CHAT_IMAGES, MAX_CHAT_IMAGE_BYTES, CHAT_IMAGE_REFUSAL, MAX_CHAT_AUDIO, MAX_CHAT_AUDIO_BYTES, CHAT_AUDIO_REFUSAL } from "@/wire";
import { NOT_AVAILABLE_HERE } from "@/lib/notAvailable";

export const attachmentsRoutes = apiRouter();
const CHAT_AUDIO_TYPES = new Set(["audio/mpeg", "audio/mp4", "audio/x-m4a", "audio/wav", "audio/x-wav", "audio/aac", "audio/ogg", "audio/flac"]);
const AUDIO_EXTENSIONS: Record<string, string> = { ".mp3": "audio/mpeg", ".m4a": "audio/x-m4a", ".wav": "audio/wav", ".aac": "audio/aac", ".ogg": "audio/ogg", ".flac": "audio/flac" };
const audioUploadRoute = createRoute({
  method: "post", path: "/upload-audio", tags: ["Attachments"], summary: "Store one chat audio file locally",
  middleware: [requireAuth] as const,
  request: { body: { content: { "multipart/form-data": { schema: z.object({ file: z.any(), conversation_id: z.string().optional(), turn_id: z.string(), temporary: z.string().optional() }) } } } },
  responses: { 201: { content: { "application/json": { schema: z.object({ audio: z.object({ id: z.string(), name: z.string(), media_type: z.string(), duration_ms: z.number().optional() }) }) } }, description: "Stored audio." }, ...errorResponses({ 400: "Invalid audio", 403: "Audio uploads unavailable", 404: "Conversation unavailable", 413: "Audio too large" }) },
});
attachmentsRoutes.openapi(audioUploadRoute, async (c) => {
  const actor = c.get("person");
  const form = await c.req.parseBody();
  const file = form.file;
  const turnId = String(form.turn_id ?? "");
  if (!(file instanceof File) || !/^turn-[a-z0-9]{8,40}$/.test(turnId)) return c.json({ error: "That audio upload did not go through. Attach the file again." }, 400);
  if (file.size > MAX_CHAT_AUDIO_BYTES) return c.json({ error: CHAT_AUDIO_REFUSAL }, 413);
  const mediaType = (file.type || AUDIO_EXTENSIONS[file.name.toLowerCase().match(/\.[^.]+$/)?.[0] ?? ""] || "").toLowerCase();
  if (!CHAT_AUDIO_TYPES.has(mediaType)) return c.json({ error: "Choose an MP3, M4A, WAV, AAC, OGG, or FLAC audio file." }, 400);
  const requestedConversationId = String(form.conversation_id || "") || undefined;
  if (form.temporary === "true" || (requestedConversationId && isTemporaryConversation(requestedConversationId))) return c.json({ error: "Audio attachments are not available in temporary chats." }, 400);
  const resolved = resolveOrCreateConversation(actor, "chat", requestedConversationId);
  if (!resolved.ok) return c.json({ error: resolved.error }, 404);
  const conversationId = resolved.value.id;
  const priorCount = db.select({ id: attachments.id }).from(attachments).where(and(eq(attachments.turnId, turnId), eq(attachments.conversationId, conversationId))).all().filter((row) => {
    const attachment = db.select({ mediaType: attachments.mediaType }).from(attachments).where(eq(attachments.id, row.id)).get();
    return attachment?.mediaType.startsWith("audio/");
  }).length;
  if (priorCount >= MAX_CHAT_AUDIO) return c.json({ error: CHAT_AUDIO_REFUSAL }, 400);
  const existingTurn = db.select().from(conversationTurns).where(eq(conversationTurns.id, turnId)).get();
  if (!existingTurn) insertProvisionalTurn(actor, "chat", conversationId, turnId, "");
  else if (existingTurn.personId !== actor.id || existingTurn.conversationId !== conversationId || existingTurn.status !== "running") return c.json({ error: "That message is no longer open for attachments. Send your message again." }, 404);
  const name = redactCredentials(file.name.replace(/[\r\n\0]/g, "").slice(0, 255)).trim() || "audio";
  const created = createAttachment(actor, { conversationId, turnId, mediaType, bytes: new Uint8Array(await file.arrayBuffer()), provenance: `composer:${name}`, name, deduplicate: false });
  if (!created.ok) return c.json({ error: created.error }, created.status === 403 ? 403 : 400);
  return c.json({ audio: { id: created.value.id, name, media_type: mediaType } }, 201);
});
// PERCEPT-26: one short video for a chat turn. Stored like audio; the Stack splits it only when an adult asks what it shows.
const CHAT_VIDEO_TYPES = new Set(["video/mp4", "video/quicktime", "video/webm"]);
const MAX_CHAT_VIDEO_BYTES = 40 * 1024 * 1024;
const videoUploadRoute = createRoute({
  method: "post", path: "/upload-video", tags: ["Attachments"], summary: "Store one chat video file locally",
  middleware: [requireAuth] as const,
  request: { body: { content: { "multipart/form-data": { schema: z.object({ file: z.any(), conversation_id: z.string().optional(), turn_id: z.string() }) } } } },
  responses: { 201: { content: { "application/json": { schema: z.object({ conversation_id: z.string(), video: z.object({ id: z.string(), name: z.string(), media_type: z.string() }) }) } }, description: "Stored video." }, ...errorResponses({ 400: "Invalid video", 403: "Video uploads unavailable", 404: "Conversation unavailable", 413: "Video too large" }) },
});
attachmentsRoutes.openapi(videoUploadRoute, async (c) => {
  const actor = c.get("person");
  const form = await c.req.parseBody();
  const file = form.file;
  const turnId = String(form.turn_id ?? "");
  if (!(file instanceof File) || !/^turn-[a-z0-9]{8,40}$/.test(turnId)) return c.json({ error: "Invalid video upload. Attach the video again." }, 400);
  if (!requireAdultActor(actor).ok) return c.json({ error: "Only an adult can add a video. Ask an adult to add it." }, 403);
  if (file.size > MAX_CHAT_VIDEO_BYTES) return c.json({ error: "That video is over 40 MB. Send a shorter clip." }, 413);
  const mediaType = file.type.toLowerCase();
  if (!CHAT_VIDEO_TYPES.has(mediaType)) return c.json({ error: "Choose an MP4, MOV or WebM video." }, 400);
  const requested = String(form.conversation_id || "") || undefined;
  if (requested && isTemporaryConversation(requested)) return c.json({ error: "Videos are not available in temporary chats. Start a normal chat and add it there." }, 400);
  const resolved = resolveOrCreateConversation(actor, "chat", requested);
  if (!resolved.ok) return c.json({ error: resolved.error }, 404);
  const conversationId = resolved.value.id;
  const existing = db.select().from(conversationTurns).where(eq(conversationTurns.id, turnId)).get();
  if (!existing) insertProvisionalTurn(actor, "chat", conversationId, turnId, "");
  else if (existing.personId !== actor.id || existing.conversationId !== conversationId || existing.status !== "running") return c.json({ error: "Turn unavailable. Send the video again." }, 404);
  const name = redactCredentials(file.name.replace(/[\r\n\0]/g, "").slice(0, 255)).trim() || "video";
  const created = createAttachment(actor, { conversationId, turnId, mediaType, bytes: new Uint8Array(await file.arrayBuffer()), provenance: `composer:${name}`, name, deduplicate: false });
  if (!created.ok) return c.json({ error: created.error }, created.status === 403 ? 403 : 400);
  return c.json({ conversation_id: conversationId, video: { id: created.value.id, name, media_type: mediaType } }, 201);
});
const uploadRoute = createRoute({
  method: "post", path: "/upload", tags: ["Attachments"], summary: "Store one cleaned chat picture locally",
  middleware: [requireAuth] as const,
  request: { body: { content: { "multipart/form-data": { schema: z.object({ file: z.any(), conversation_id: z.string().optional(), turn_id: z.string(), temporary: z.string().optional() }) } } } },
  responses: { 201: { content: { "application/json": { schema: z.object({ conversation_id: z.string(), turn_id: z.string(), image: z.object({ id: z.string(), name: z.string(), width: z.number(), height: z.number(), media_type: z.string() }) }) } }, description: "Stored cleaned image." }, ...errorResponses({ 400: "Invalid image", 403: "Photo uploads disabled or storage cap reached", 404: "Conversation unavailable" }) },
});
attachmentsRoutes.openapi(uploadRoute, async (c) => {
  const actor = c.get("person");
  const form = await c.req.parseBody();
  const file = form.file;
  const turnId = String(form.turn_id ?? "");
  if (!(file instanceof File) || !/^turn-[a-z0-9]{8,40}$/.test(turnId)) return c.json({ error: "That picture upload did not go through. Attach the picture again." }, 400);
  if (!photoUploadsAllowed(actor)) return c.json({ error: NOT_AVAILABLE_HERE }, 403);
  if (file.size > MAX_CHAT_IMAGE_BYTES) return c.json({ error: CHAT_IMAGE_REFUSAL }, 400);
  const temporary = form.temporary === "true";
  const resolved = resolveOrCreateConversation(actor, "chat", String(form.conversation_id || "") || undefined, { temporary });
  if (!resolved.ok) return c.json({ error: resolved.error }, 404);
  const conversationId = resolved.value.id;
  const priorCount = temporary
    ? temporaryChatImagesForTurn(actor, conversationId, turnId).length
    : db.select({ id: attachments.id }).from(attachments).where(and(eq(attachments.turnId, turnId), eq(attachments.conversationId, conversationId))).all().length;
  if (priorCount >= MAX_CHAT_IMAGES) return c.json({ error: CHAT_IMAGE_REFUSAL }, 400);
  try {
    // PERCEPT-17: a chat picture enters through the same intake as a camera's and a robot's.
    const taken = takeIn(CHAT_UPLOAD_SOURCE, { media: "picture", at: new Date().toISOString(), bytes: new Uint8Array(await file.arrayBuffer()) });
    const cleaned = await cleanChatImage(taken.bytes);
    const name = redactCredentials(file.name.replace(/[\r\n\0]/g, "").slice(0, 255)).trim() || "picture.jpg";
    let id: string;
    if (temporary) {
      id = newFileId();
      storeTemporaryChatImage({ id, turnId, conversationId, ownerPersonId: actor.id, name, mediaType: cleaned.mediaType, width: cleaned.width, height: cleaned.height, bytes: cleaned.bytes });
    } else {
      const existingTurn = db.select().from(conversationTurns).where(eq(conversationTurns.id, turnId)).get();
      if (!existingTurn) insertProvisionalTurn(actor, "chat", conversationId, turnId, "");
      else if (existingTurn.personId !== actor.id || existingTurn.conversationId !== conversationId || existingTurn.status !== "running") return c.json({ error: "That message is no longer open for attachments. Send your message again." }, 404);
      const created = createAttachment(actor, { conversationId, turnId, mediaType: cleaned.mediaType, bytes: cleaned.bytes, provenance: `composer:${name}`, deduplicate: false });
      if (!created.ok) return c.json({ error: created.error }, created.status === 403 ? 403 : 400);
      id = created.value.id;
    }
    return c.json({ conversation_id: conversationId, turn_id: turnId, image: { id, name, width: cleaned.width, height: cleaned.height, media_type: cleaned.mediaType } }, 201);
  } catch (err) {
    // imageUpload.ts throws this fixed copy on purpose; anything else is logged and gets one plain sentence.
    const known = ["That file is not a supported picture.", "That picture could not be read.", "That picture is too large to process.", CHAT_IMAGE_REFUSAL];
    if (err instanceof Error && known.includes(err.message)) return c.json({ error: err.message }, 400);
    console.error("[attachments] image upload failed", err);
    return c.json({ error: "Could not process this picture. Check the image and try again." }, 400);
  }
});

const imageRoute = createRoute({
  method: "get", path: "/{id}", tags: ["Attachments"], summary: "Read a cleaned chat picture",
  middleware: [requireAuth] as const,
  request: { params: idParamSchema("id", "file-a1b2c3"), query: z.object({ v: z.enum(["thumb", "full"]) , conversation_id: z.string().optional() }) },
  responses: { 200: { content: { "image/jpeg": { schema: z.string() } }, description: "Cleaned local picture." }, ...errorResponses({ 401: "Not signed in", 404: "Picture unavailable" }) },
});
attachmentsRoutes.openapi(imageRoute, async (c) => {
  const actor = c.get("person");
  const { id } = c.req.valid("param");
  const { v, conversation_id: conversationId } = c.req.valid("query");
  if (conversationId) {
    const temp = getTemporaryChatImageForReader(actor, conversationId, id);
    if (temp) {
      const bytes = v === "thumb" ? await chatImageThumbnail(temp.bytes) : temp.bytes;
      return new Response(bytes, { headers: { "content-type": "image/jpeg", "cache-control": "private, no-store", "x-content-type-options": "nosniff" } });
    }
  }
  const found = db.select().from(attachments).where(eq(attachments.id, id)).get();
  if (!found || found.mediaType !== "image/jpeg" || !found.conversationId) return c.json({ error: "That picture is no longer available. Attach it again or pick another." }, 404);
  if (conversationId && conversationId !== found.conversationId) return c.json({ error: "That picture is no longer available. Attach it again or pick another." }, 404);
  const result = readAttachmentForConversation(actor, found.conversationId, id);
  if (!result.ok) return c.json({ error: "That picture is no longer available. Attach it again or pick another." }, 404);
  const bytes = v === "thumb" ? await chatImageThumbnail(result.value.bytes) : result.value.bytes;
  return new Response(bytes, { headers: { "content-type": "image/jpeg", "cache-control": "private, no-store", "x-content-type-options": "nosniff" } });
});
