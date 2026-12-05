import { createRoute, z } from "@hono/zod-openapi";
import { apiRouter, errorResponses, respond } from "@/lib/openapi";
import { requireAuth } from "@/middleware/auth";
import { listLibrary, librarySummary, LibraryCursorError } from "@/lib/library";
import { assertLibraryUploadAllowed, beginLibraryUpload, appendLibraryUpload, finishLibraryUpload, cancelLibraryUpload, UploadError } from "@/lib/libraryUploadStream";
import { MAX_LIBRARY_UPLOAD_BYTES } from "@/lib/libraryUpload";
import { libraryMultipart } from "@/lib/libraryMultipart";
import { apiError } from "@/lib/apiErrorCopy";
import { setItemLock } from "@/lib/adultMarks";
import { sessionKeyOf } from "@/lib/adultLock";
import { getCookie } from "hono/cookie";
import { db } from "@/db";
import { attachments } from "@/db/schema";
import { eq } from "drizzle-orm";
import { canReadFileAudience } from "@/lib/access";
import { readAttachment } from "@/lib/attachments";
import { zipStore } from "@/lib/zip";

/** An upload refusal as the response body: coded when the error names a table code, else the bare message (storage-cap text). */
const uploadBody = (error: UploadError): { error: string; code?: string; next?: string } => (error.code ? apiError(error.code) : { error: error.message });

export const libraryRoutes = apiRouter();
const kind = z.enum(["image", "video", "audio", "document", "story", "file"]);
const query = z.object({
  limit: z.coerce.number().int().min(1).max(60).default(60), cursor: z.string().optional(),
  type: kind.optional(), owner: z.string().min(1).optional(), shared: z.enum(["with-me", "by-me", "none"], { error: "Invalid shared filter. Choose with-me, by-me, or none." }).optional().describe("with-me: shared with the caller; by-me: owned by the caller with a share; none: owned by the caller with no shares (Only me)."),
  search: z.string().max(1000).optional(), sort: z.enum(["newest", "oldest", "name", "size"]).default("newest"),
});
const totals = z.object({ items: z.number(), bytes: z.number() });
const item = z.object({
  id: z.string(), kind, name: z.string(), media_type: z.string(), size_bytes: z.number(), created_at: z.string(),
  owner: z.object({ id: z.string(), display_name: z.string() }), shared_with: z.object({ count: z.number(), household: z.boolean() }),
  retention: z.string(), origin: z.enum(["made", "sent", "fetched"]), chat_id: z.string().nullable().describe("The chat that made or received this item, while it exists and only for the owner."), turn_id: z.string().nullable(), chat_title: z.string().nullable(), chat_deleted: z.boolean(), can_edit: z.boolean().describe("A picture the owner can open in the picture editor (it lives in its chat); false once the chat is gone."), audience: z.enum(["all-ages", "adult-only"]).nullable(), adult: z.object({ made_audience: z.enum(["all-ages", "adult-only"]), lock: z.enum(["on", "off"]), can_clear: z.boolean(), can_mark: z.boolean(), line: z.string().nullable(), history: z.array(z.object({ action: z.enum(["clear", "mark"]), via: z.enum(["creator_passcode", "creator", "admin", "auto", "cleanup"]), at: z.string() })) }).nullable(), duration_seconds: z.number().nullable(),
  thumb_url: z.string().describe("Same-origin thumbnail URL served by the file thumbnail route."), expires_at: z.string().nullable(), version_count: z.number(),
  unlocked: z.boolean().describe("An adult-only item whose lock is on and that is open right now because the viewer holds an unlock proof. The card shows an open lock."),
});

const adultMarkParams = z.object({ id: z.string().min(1).max(80).openapi({ param: { name: "id", in: "path" } }) });
const adultMarkBody = z.object({ action: z.enum(["clear", "mark"]), ticket: z.string().min(1).max(200).optional() });
libraryRoutes.post("/download-zip", requireAuth, async (c) => {
  const body = await c.req.json().catch(() => null) as { ids?: unknown } | null;
  if (!body || !Array.isArray(body.ids) || body.ids.length < 1 || body.ids.length > 100 || body.ids.some((id) => typeof id !== "string")) return c.text("Choose between 1 and 100 files.", 400);
  const entries: Array<{ name: string; bytes: Uint8Array }> = [];
  let total = 0;
  const usedNames = new Set<string>();
  for (const id of body.ids as string[]) {
    const result = readAttachment(c.get("person"), id);
    if (!result.ok) return c.text("A selected file is unavailable.", result.status === 500 ? 500 : 404);
    total += result.value.record.size;
    if (total > 512 * 1024 * 1024) return c.text("The selected files exceed the 512 MB download limit.", 413);
    const savedName = db.select({ name: attachments.name }).from(attachments).where(eq(attachments.id, id)).get()?.name;
    let name = savedName || `${id}.${result.value.record.media_type.split("/")[1] ?? "bin"}`;
    name = name.replace(/[\\/:*?"<>|\x00-\x1f]/g, "_");
    const base = name; let suffix = 2;
    while (usedNames.has(name.toLowerCase())) { const dot = base.lastIndexOf("."); name = dot > 0 ? `${base.slice(0, dot)} (${suffix++})${base.slice(dot)}` : `${base} (${suffix++})`; }
    usedNames.add(name.toLowerCase()); entries.push({ name, bytes: result.value.bytes });
  }
  return new Response(zipStore(entries), { headers: { "content-type": "application/zip", "content-disposition": 'attachment; filename="library.zip"', "cache-control": "private, no-store" } });
});
libraryRoutes.openapi(createRoute({ method: "post", path: "/files/{id}/adult-mark", tags: ["Library"], summary: "Mark a Library file NSFW or remove its Adult lock with a fresh ticket", middleware: [requireAuth] as const,
  request: { params: adultMarkParams, body: { content: { "application/json": { schema: adultMarkBody } } } },
  responses: { 200: { content: { "application/json": { schema: z.object({ made_audience: z.enum(["all-ages", "adult-only"]), lock: z.enum(["on", "off"]) }) } }, description: "The state now." }, ...errorResponses({ 403: "Not an adult's own screen, or a fresh ticket is missing", 404: "No such file", 409: "Nothing to change" }) },
}), (c) => {
  const actor = c.get("person");
  const { id } = c.req.valid("param");
  const row = db.select().from(attachments).where(eq(attachments.id, id)).get();
  if (!row || row.deletedAt !== null || row.ownerPersonId !== actor.id || !canReadFileAudience(actor, row)) return c.json(apiError("file_not_in_library"), 404);
  const result = setItemLock({ actor, fileId: id, action: c.req.valid("json").action, ticket: c.req.valid("json").ticket ?? null, ticketItem: id, sessionKey: sessionKeyOf(getCookie(c, "session")) });
  if (!result.ok) return respond(c, result);
  return c.json({ made_audience: result.made_audience, lock: result.lock }, 200);
});
libraryRoutes.openapi(createRoute({ method: "get", path: "/", tags: ["Library"], summary: "Visible Library items, paged and filtered",
  middleware: [requireAuth] as const, request: { query }, responses: {
    200: { description: "One page. The next cursor keeps the same filters and sort.", content: { "application/json": { schema: z.object({ items: z.array(item), next_cursor: z.string().nullable(), locked: z.boolean().describe("First page only: an adult with no unlock proof has locked items in this view, so the page shows one Locked items tile. It carries no count or name.") }) } } },
    ...errorResponses({ 400: "Invalid page address or filter. Use shared=with-me, by-me, or none.", 401: "Not signed in" }),
  } }), c => {
  try { return c.json(listLibrary(c.get("person"), c.req.valid("query")),200); }
  catch (error) { if (error instanceof LibraryCursorError) return c.json(apiError("library_cursor_invalid"), 400); throw error; }
});
libraryRoutes.openapi(createRoute({ method: "get", path: "/summary", tags: ["Library"], summary: "Visible Library counts and stored bytes by kind",
  middleware: [requireAuth] as const, request: { query: query.omit({ cursor: true, limit: true, sort: true }) }, responses: {
    200: { description: "Item counts fold companions and versions. Bytes include all visible stored references, matching Storage. Trash counts the caller's own deleted files; expiring stays zero until the removal preview is wired.", content: { "application/json": { schema: totals.extend({ per_kind: z.record(z.string(),totals), trash: totals, expiring: totals }) } } },
    ...errorResponses({ 400: "Invalid filter. Use shared=with-me, by-me, or none.", 401: "Not signed in" }),
  } }), c => c.json(librarySummary(c.get("person"),c.req.valid("query")),200));

libraryRoutes.openAPIRegistry.registerPath(createRoute({ method: "post", path: "/upload", tags: ["Library"], summary: "Add one file; use /uploads sessions above the server body limit",
  middleware: [requireAuth] as const,
  request: { body: { content: { "multipart/form-data": { schema: z.object({ file: z.any().describe("The file. Pictures, videos, songs, PDF, office documents and plain text. Use /uploads sessions above the server body limit (128 MB).") }) } } } },
  responses: {
    201: { description: "Added and kept until deleted. `duplicate` is true when the same file was already in the Library.", content: { "application/json": { schema: z.object({ id: z.string(), name: z.string(), kind: z.string(), media_type: z.string(), size_bytes: z.number(), duplicate: z.boolean() }) } } },
    ...errorResponses({ 400: "Not a supported file, empty, or an unreadable picture", 401: "Not signed in", 403: "Storage is full, or a child (ask a grown-up)", 413: "File too large. Use chunks for files above the server limit", 404: "Upload unavailable", 409: "Upload busy" }),
  } }));
// Register the handler directly: zod-openapi form validation would buffer the multipart body.
libraryRoutes.post("/upload", requireAuth, async c => {
  let id: string | undefined;
  try {
    const actor = c.get("person");
    // Authorize before reading any bytes, including multipart headers.
    assertLibraryUploadAllowed(actor);
    const upload = await libraryMultipart(c.req.raw);
    let named;
    try { named = await beginLibraryUpload(actor, upload.name, Infinity); }
    catch (error) { await upload.body.cancel().catch(() => {}); throw error; }
    id = named.upload_id;
    // Legacy single-request uploads retain Bun's default body limit; larger files use sessions.
    await appendLibraryUpload(actor, id, upload.body, 0, MAX_LIBRARY_UPLOAD_BYTES);
    const result = await finishLibraryUpload(actor, id); id = undefined;
    if (!result.ok) return respond(c, result);
    return c.json(result.value, 201);
  } catch (error) {
    if (id) await cancelLibraryUpload(c.get("person"), id).catch(() => {});
    if (error instanceof UploadError) return c.json(uploadBody(error), error.status);
    throw error;
  }
});

libraryRoutes.openapi(createRoute({
  method: "post", path: "/uploads", tags: ["Library"], summary: "Start a streamed Library upload up to 500 MB",
  middleware: [requireAuth] as const,
  request: { body: { content: { "application/json": { schema: z.object({ name: z.string().min(1).max(1000) }) } } } },
  responses: { 201: { description: "An owner-bound session expires after one hour. PUT sequential chunks, then POST finish. No Library record exists before finish.", content: { "application/json": { schema: z.object({ upload_id: z.string(), chunk_bytes: z.number(), max_bytes: z.number() }) } } }, ...errorResponses({ 400: "Invalid upload", 404: "Upload unavailable", 413: "Upload too large", 401: "Not signed in", 403: "Ask a grown-up", 409: "Finish or cancel an upload first" }) },
}), async c => {
  try { return c.json(await beginLibraryUpload(c.get("person"), c.req.valid("json").name), 201); }
  catch (e) { if (e instanceof UploadError) return c.json(uploadBody(e), e.status); throw e; }
});
const uploadParam = z.object({ id: z.string() });
const uploadErrors = errorResponses({ 400: "Upload stopped or file unreadable. Add it again.", 401: "Not signed in", 403: "Storage full or uploads unavailable", 404: "Upload unavailable. Add it again.", 409: "Chunk out of order or upload busy", 413: "File or chunk too large. Use smaller chunks or a smaller file." });
libraryRoutes.openapi(createRoute({
  method: "put", path: "/uploads/{id}", tags: ["Library"], summary: "Stream the next chunk (up to 8 MB)", middleware: [requireAuth] as const,
  request: { params: uploadParam, query: z.object({ offset: z.coerce.number().int().nonnegative() }), body: { content: { "application/octet-stream": { schema: z.string().openapi({ format: "binary" }) } } } },
  responses: { 200: { description: "Next byte offset; wait for this response before sending another chunk.", content: { "application/json": { schema: z.object({ offset: z.number() }) } } }, ...uploadErrors },
}), async c => {
  try { return c.json(await appendLibraryUpload(c.get("person"), c.req.valid("param").id, c.req.raw.body, c.req.valid("query").offset), 200); }
  catch (e) { if (e instanceof UploadError) return c.json(uploadBody(e), e.status); throw e; }
});
libraryRoutes.openapi(createRoute({
  method: "post", path: "/uploads/{id}/finish", tags: ["Library"], summary: "Validate and store a finished upload", middleware: [requireAuth] as const,
  request: { params: uploadParam }, responses: { 201: { description: "The kept Library file, deduplicated by hash.", content: { "application/json": { schema: z.object({ id: z.string(), name: z.string(), kind: z.string(), media_type: z.string(), size_bytes: z.number(), duplicate: z.boolean() }) } } }, ...uploadErrors },
}), async c => {
  try { const result = await finishLibraryUpload(c.get("person"), c.req.valid("param").id); if (!result.ok) return respond(c, result); return c.json(result.value, 201); }
  catch (e) { if (e instanceof UploadError) return c.json(uploadBody(e), e.status); throw e; }
});
libraryRoutes.openapi(createRoute({
  method: "delete", path: "/uploads/{id}", tags: ["Library"], summary: "Cancel an upload and remove its staging file", middleware: [requireAuth] as const,
  request: { params: uploadParam }, responses: { 200: { description: "Cancelled", content: { "application/json": { schema: z.object({ ok: z.boolean() }) } } }, ...uploadErrors },
}), async c => {
  try { await cancelLibraryUpload(c.get("person"), c.req.valid("param").id); return c.json({ ok: true }, 200); }
  catch (e) { if (e instanceof UploadError) return c.json(uploadBody(e), e.status); throw e; }
});

// CONTACT-SHEET-01: any pictures and video clips from the Library on one labeled sheet, saved as a new picture. No picture model is used.
const sheetBody = z.object({
  ids: z.array(z.string().min(1).max(80)).max(24).optional().describe("Library file ids in order (pictures, or clips that show several frames each)."),
  sections: z.array(z.object({ caption: z.string().max(200).optional(), ids: z.array(z.string().min(1).max(80)).min(1).max(8) })).max(12).optional().describe("Compare mode: one section per prompt with one file per model. Use instead of ids."),
  per_clip: z.number().int().min(1).max(8).optional().describe("Frames taken from each clip (default 3)."),
  columns: z.number().int().min(1).max(8).optional().describe("Tiles per row."),
  title: z.string().max(90).optional(),
  labels: z.enum(["none", "name", "details"]).optional().describe("none, file name (default), or details: name, model, size and seconds when recorded."),
});
libraryRoutes.openapi(createRoute({
  method: "post", path: "/contact-sheet", tags: ["Library"], summary: "Make one contact sheet picture from chosen Library pictures and clips", middleware: [requireAuth] as const,
  request: { body: { content: { "application/json": { schema: sheetBody } } } },
  responses: { 201: { description: "The new kept Library picture.", content: { "application/json": { schema: z.object({ id: z.string(), name: z.string(), width: z.number(), height: z.number(), tiles: z.number(), files: z.number() }) } } },
    ...errorResponses({ 400: "Nothing chosen or too many files", 403: "A chosen file is locked, or storage is full", 404: "A chosen file is not in the Library", 422: "A chosen file is not a picture or clip, or a clip could not be read" }) },
}), async c => {
  const body = c.req.valid("json");
  const { makeContactSheet, SheetError } = await import("@/lib/contactSheet");
  try {
    const made = await makeContactSheet(c.get("person"), { ...(body.ids ? { ids: body.ids } : {}), ...(body.sections ? { sections: body.sections } : {}), ...(body.per_clip ? { perClip: body.per_clip } : {}), ...(body.columns ? { columns: body.columns } : {}), ...(body.title ? { title: body.title } : {}), ...(body.labels ? { labels: body.labels } : {}) });
    return c.json({ id: made.id, name: made.name, width: made.width, height: made.height, tiles: made.tiles, files: made.files }, 201);
  } catch (e) { if (e instanceof SheetError) return c.json({ error: e.message }, e.status as never); throw e; }
});
