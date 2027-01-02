// VIDEO-SOURCES-01: a person includes or leaves out a source in their own feed; an owner or admin switches one for the household.
import type { Hono } from "hono";
import { requireAuth } from "@/middleware/auth";
import type { AppEnv } from "@/types";
import { setValue } from "@/lib/settings";
import { onSharedScreen } from "./webWatch";
import { setFamilyInHousehold, setSourceIncluded, videoSource } from "@/lib/videos/sources";

const read = async (request: Request): Promise<{ id: string; on: boolean | null }> => {
  const body = (await request.json().catch(() => ({}))) as { id?: unknown; on?: unknown };
  return { id: typeof body.id === "string" ? body.id : "", on: body.on === true || body.on === "true" ? true : body.on === false || body.on === "false" ? false : null };
};

export function registerVideoSourceRoutes(routes: Hono<AppEnv>): void {
  routes.post("/actions/video-source", requireAuth, async (c) => {
    if (onSharedScreen(c.get("deviceId"))) return c.json({ error: "Open this on your own screen." }, 403);
    const { id, on } = await read(c.req.raw);
    if (!videoSource(id)?.switchable || on === null) return c.json({ error: "That source is not available. Pick one from the list." }, 400);
    setSourceIncluded(c.get("person").id, id, on);
    return c.json({ ok: true as const }, 200);
  });
  routes.post("/actions/video-source-house", requireAuth, async (c) => {
    const person = c.get("person");
    if (person.role !== "owner" && person.role !== "admin") return c.json({ error: "Only an owner or admin can switch a source. Ask one of them." }, 403);
    if (onSharedScreen(c.get("deviceId"))) return c.json({ error: "Open this on your own screen." }, 403);
    const { id, on } = await read(c.req.raw);
    const source = videoSource(id);
    if (!source || on === null) return c.json({ error: "That source is not available. Pick one from the list." }, 400);
    if (!source.switchable) return c.json({ error: `${source.name} is not available yet, so it cannot be turned on.` }, 409);
    if (source.id === "family") { setFamilyInHousehold(on); return c.json({ ok: true as const }, 200); }
    const result = await setValue(person, "household", "youtube.enabled", on);
    return result.ok ? c.json({ ok: true as const }, 200) : c.json({ error: "Only an owner can change this. Ask one." }, 403);
  });
}
