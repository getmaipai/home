// The Insights and Timeline tabs on a podcast episode and a song: the same local reads the video watch page uses, over the
// item's own transcript. Only an item this app would open for this person answers, and nothing here goes to the web.
import type { Hono } from "hono";
import type { AppEnv } from "@/types";
import { requireAuth } from "@/middleware/auth";
import { appRouteAllowed } from "@/lib/apps";
import { readableIn, type MediaAppId } from "@/lib/media/appHost";
import { insightPageRead } from "./pageReads";

export function registerLibraryInsights(routes: Hono<AppEnv>, appId: MediaAppId): void {
  if (appId !== "podcasts" && appId !== "audio") return;
  routes.post("/data/up-next", requireAuth, async (c, next) => {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const person = c.get("person");
    if (body.scope !== "item-insight" || !appRouteAllowed(person, appId, "data", "up-next", undefined, "open")) return next();
    const id = typeof body.id === "string" ? body.id : "";
    if (!id || !readableIn(person, appId, id)) return c.json([] as never, 200);
    const rows = (await insightPageRead(person, c.get("deviceId") as string | undefined, body)) ?? [];
    return c.json(rows.map((row) => ({ ...(row as Record<string, unknown>), media_id: id })) as never, 200);
  });
}
