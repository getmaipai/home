// YT-GATE-01: a screen the whole room sees names no saved web video in any library list. One place for every list, so a
// new list route is covered by its path: each row (an array entry) that points at a saved video is dropped from the answer.
import { createMiddleware } from "hono/factory";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { attachments } from "@/db/schema";
import { isWebFileProvenance, storedItemIsYoutube } from "@/lib/media/webVideos";
import { onSharedScreen } from "@/lib/media/webWatch";
import { requireAuth } from "@/middleware/auth";
import type { AppEnv } from "@/types";

function isWebFile(id: string): boolean {
  const row = db.select({ provenance: attachments.provenance }).from(attachments).where(eq(attachments.id, id)).get();
  return row !== undefined && isWebFileProvenance(row.provenance);
}

function pointsAtWebVideo(row: unknown): boolean {
  if (!row || typeof row !== "object") return false;
  const { id, media_id, item_id, item, file } = row as Record<string, unknown>;
  return [id, media_id, item_id].some((value) => typeof value === "string" && (storedItemIsYoutube(value) || isWebFile(value))) || pointsAtWebVideo(item) || pointsAtWebVideo(file);
}

function without(value: unknown): unknown {
  if (Array.isArray(value)) return value.filter((row) => !pointsAtWebVideo(row)).map(without);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, without(entry)]));
  return value;
}

export const roomScreenLists = createMiddleware<AppEnv>(async (c, next) => {
  await next();
  // `deviceId` is set by the route's own auth, so it is read after the route ran.
  if (!onSharedScreen(c.get("deviceId")) || !c.res.ok || !c.res.headers.get("content-type")?.includes("application/json")) return;
  const headers = new Headers(c.res.headers);
  headers.delete("content-length");
  c.res = new Response(JSON.stringify(without(await c.res.json())), { status: c.res.status, headers });
});

/** A saved copy's own file on a room screen answers like a missing one, refused before the route can read or change it. */
export const roomScreenFile = createMiddleware<AppEnv>(async (c, next) => {
  if (!isWebFile(c.req.param("id") ?? "")) return next();
  // The device is known only once the session is read.
  return requireAuth(c, async () => {
    if (!onSharedScreen(c.get("deviceId"))) return next();
    c.res = new Response(JSON.stringify({ error: "That file is not available on this screen. Open it on your own phone or computer." }), { status: 404, headers: { "content-type": "application/json", "cache-control": "private, no-store" } });
  });
});
