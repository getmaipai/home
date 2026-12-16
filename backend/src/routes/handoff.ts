// HANDOFF-01: a signed-in browser joins as a screen, says what it is playing, lists the person's other screens and sends one
// of them something to play. The rules are lib/handoff.ts; the command channel is the device one.
import { isGuestRole } from "@/lib/audience";
import { createRoute, z } from "@hono/zod-openapi";
import { createMiddleware } from "hono/factory";
import type { apiRouter } from "@/lib/openapi";
import { createDevice, touchDevice } from "@/lib/devices";
import { issueDeviceCommand, isDeviceConnected, PLAY_COMMAND_MS } from "@/lib/deviceCommands";
import { resolveRequestDevice } from "@/lib/deviceStates";
import { mayCastTo, ownBrowserScreen, ownScreens, reusableScreen, setMediaPresence } from "@/lib/handoff";
import { readableItem } from "@/lib/media/access";
import { mediaTimeUpRefusal } from "@/lib/media/watchTime";
import { sameHostOrigin } from "@/lib/browserRelay";
import { requireAuth, requireDeviceSession } from "@/middleware/auth";
import type { AppEnv, PersonRow } from "@/types";

const CANT_PLAY = "That screen can't play this right now. It may not be allowed there, or screen time is done for today.";
const NATIVE_SCREENS = ["phone", "tv", "pod"];
const SCREEN_HEADER = "x-maipai-screen";

/** The device channel's door: a paired robot or native screen by its device session, or a browser naming one of its own screens. */
export const requireChannelDevice = createMiddleware<AppEnv>(async (c, next) => {
  const device = resolveRequestDevice(c);
  if (device && (device.kind === "robot" || NATIVE_SCREENS.includes(device.kind))) {
    c.set("channelDevice", { id: device.id, screen: device.kind !== "robot" });
    return requireDeviceSession(device.kind)(c, next);
  }
  const screen = c.req.query("screen");
  if (device || !screen) return requireDeviceSession("robot")(c, next);
  return requireAuth(c, async () => {
    const origin = c.req.header("origin");
    if ((origin && !sameHostOrigin(origin, c.req.header("host"))) || !ownBrowserScreen(c.get("person"), screen)) { c.res = c.json({ error: "Forbidden" }, 403); return; }
    c.set("channelDevice", { id: screen, screen: true });
    await next();
  });
});

function screenNameOf(userAgent: string): string {
  const browser = /Edg\//.test(userAgent) ? "Edge" : /Firefox\//.test(userAgent) ? "Firefox" : /Chrome\//.test(userAgent) ? "Chrome" : /Safari\//.test(userAgent) ? "Safari" : "Browser";
  const system = /iPhone/.test(userAgent) ? "iPhone" : /iPad/.test(userAgent) ? "iPad" : /Android/.test(userAgent) ? "Android" : /Mac OS X/.test(userAgent) ? "macOS" : /Windows/.test(userAgent) ? "Windows" : /Linux/.test(userAgent) ? "Linux" : "";
  return system ? `${browser} on ${system}` : browser;
}

const json = <T extends z.ZodType>(schema: T) => ({ content: { "application/json": { schema } } });
const answers = { 200: { description: "Done." }, 403: { description: "Not allowed." }, 404: { description: "No such screen." } };
const mediaId = z.string().regex(/^media-/).max(200);
const position = z.number().min(0).max(1_000_000);

export function registerHandoffRoutes(routes: ReturnType<typeof apiRouter>): void {
  routes.openapi(createRoute({ method: "post", path: "/me/screen", tags: ["Devices"], summary: "This browser joins as one of your screens", middleware: [requireAuth] as const, request: { body: json(z.object({ device_id: z.string().max(80).optional() }).strict()) }, responses: answers }), (c) => {
    const person = c.get("person") as PersonRow;
    if (isGuestRole(person.role)) return c.json({ error: "Guests have no screens of their own." }, 403);
    const asked = c.req.valid("json").device_id;
    const reused = (asked ? ownBrowserScreen(person, asked) : null) ?? reusableScreen(person);
    if (reused) touchDevice(reused.id);
    const screen = reused ?? createDevice("browser", screenNameOf(c.req.header("user-agent") ?? ""), person.id);
    return c.json({ id: screen.id, name: screen.name }, 200);
  });

  routes.openapi(createRoute({ method: "put", path: "/me/media", tags: ["Devices"], summary: "What this screen is playing now, or null when it closes", middleware: [requireAuth] as const, request: { body: json(z.object({ media: z.object({ media_id: mediaId, position_s: position, playing: z.boolean() }).strict().nullable() }).strict()) }, responses: answers }), (c) => {
    const person = c.get("person") as PersonRow;
    const paired = resolveRequestDevice(c);
    const header = c.req.header(SCREEN_HEADER);
    const screen = paired && NATIVE_SCREENS.includes(paired.kind) && !isGuestRole(person.role) ? paired.id : !paired && header ? ownBrowserScreen(person, header)?.id : undefined;
    if (!screen) return c.json({ error: "That screen is not one of yours." }, 403);
    setMediaPresence(screen, c.req.valid("json").media);
    return c.json({ ok: true }, 200);
  });

  routes.openapi(createRoute({ method: "get", path: "/screens", tags: ["Devices"], summary: "Your other screens that are on now", middleware: [requireAuth] as const, responses: answers }), (c) => {
    const person = c.get("person") as PersonRow;
    const calling = c.req.header(SCREEN_HEADER) ?? resolveRequestDevice(c)?.id;
    const screens = ownScreens(person).filter((row) => row.id !== calling && isDeviceConnected(row.id)).map((row) => ({ id: row.id, name: row.name, kind: row.kind }));
    return c.json({ screens }, 200);
  });

  routes.openapi(createRoute({ method: "post", path: "/{id}/play", tags: ["Devices"], summary: "Play something on another of your screens", middleware: [requireAuth] as const, request: { params: z.object({ id: z.string().max(80) }), body: json(z.object({ media_id: mediaId, position_s: position }).strict()) }, responses: answers }), (c) => {
    const person = c.get("person") as PersonRow;
    const target = ownScreens(person).find((row) => row.id === c.req.valid("param").id);
    // Another person's screen and a missing one read the same: a refusal must not say a screen exists.
    if (!target || !mayCastTo(person, target)) return c.json({ error: "That screen is not one of yours." }, 403);
    const sent = c.req.valid("json");
    if (!readableItem(person, sent.media_id) || mediaTimeUpRefusal(person)) return c.json({ error: CANT_PLAY }, 403);
    if (!isDeviceConnected(target.id)) return c.json({ error: "That screen is not on right now. Open Home on it and try again." }, 404);
    issueDeviceCommand(target.id, "play_media", sent, PLAY_COMMAND_MS);
    return c.json({ ok: true }, 200);
  });
}
