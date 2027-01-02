// The rest of a person's YouTube settings page: their own hidden channels and words, moving the follow list in and out,
// the limits they are held to, and whether video pictures are drawn. Own hidden entries only ever hide more: the limits
// an adult set are stored elsewhere and nothing here writes them.
import { isChildRole, isTeenRole } from "@/lib/audience";
import { getHouseholdSettingValue, setValue } from "@/lib/settings";
import type { Hono, MiddlewareHandler } from "hono";
import type { AppEnv, PersonRow } from "@/types";
import { requireAuth } from "@/middleware/auth";
import { registerMediaAppData } from "./appHost";
import { layeredWebSetting, onSharedScreen } from "./webWatch";
import { setYouTubeChoice, youtubeChoice } from "./youtubeBrowse";

export const OWN_CHANNELS_KEY = "youtube.own_hidden_channels";
export const OWN_WORDS_KEY = "youtube.own_hidden_words";
export const THUMBNAILS_KEY = "youtube.thumbnails.mode";
const keyOf = (kind: unknown) => (kind === "channel" ? OWN_CHANNELS_KEY : kind === "word" ? OWN_WORDS_KEY : null);

export const ownHidden = (personId: string, key: string): string[] => {
  const value = youtubeChoice<unknown>(personId, key, []);
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
};

export function thumbnailRow(personId: string) {
  const mode = youtubeChoice<string>(personId, THUMBNAILS_KEY, "uploader");
  const [value, next] = mode === "frame" ? ["A still from the video. Change to hide pictures.", "plain"]
    : mode === "plain" ? ["Hidden. Change to show the uploader's.", "uploader"]
      : ["As the uploader chose. Change to use a still from the video.", "frame"];
  return { id: THUMBNAILS_KEY, key: THUMBNAILS_KEY, title: "Video pictures", value, next };
}

/** A person who chose stills or no pictures gets rows that ask for that. A still has its own address, so no cached picture is reused. */
export const chosenThumbnails: MiddlewareHandler<AppEnv> = async (c, next) => {
  await next();
  const person = c.get("person");
  const mode = person ? youtubeChoice<string>(person.id, THUMBNAILS_KEY, "uploader") : "uploader";
  if (!c.res.ok || (mode !== "plain" && mode !== "frame")) return;
  const text = await c.res.clone().text();
  c.res = new Response(text.replace(/"(\/api\/media\/youtube\/thumb\/[A-Za-z0-9_-]+)"/g, mode === "frame" ? '"$1?frame=1"' : '""'), { status: c.res.status, headers: { "content-type": "application/json" } });
};

const RESTRICTIONS: Record<string, string> = { strict: "Strict: videos rated for your age", unfiltered: "No family limit", approved: "Only channels an adult approved" };
const EXPORTS = [
  { id: "opml", title: "Followed channels as OPML", url: "/api/plugins/video/follows/export.opml", name: "youtube-follows.opml" },
  { id: "feeds", title: "Followed channels as a feed list", url: "/api/plugins/video/follows/export.feeds", name: "youtube-follows.txt" },
];

const mayTurnOn = (person: PersonRow): boolean => person.role === "owner" || person.role === "admin";

registerMediaAppData("video", (person: PersonRow, dataId, params) => {
  if (dataId !== "channels") return null;
  // The Video page says why it has no YouTube: one line, with the switch for the people who may flip it.
  if (params.scope === "youtube-off" || params.scope === "youtube-off-ask") {
    if (getHouseholdSettingValue("youtube.enabled") === true || mayTurnOn(person) !== (params.scope === "youtube-off")) return [];
    return [{ id: "youtube-off", title: "YouTube is off", meta: mayTurnOn(person) ? "Turn it on to browse and save videos." : "Ask an owner to turn it on." }];
  }
  // A child's page is empty, never an error: nothing here is theirs to change.
  if (isChildRole(person.role)) return ["youtube-own-hidden", "youtube-export", "youtube-limits"].includes(params.scope ?? "") ? [] : null;
  if (params.scope === "youtube-own-hidden") return [
    ...ownHidden(person.id, OWN_CHANNELS_KEY).map((value) => ({ id: `channel:${value}`, kind: "channel", value, title: value, meta: "Hidden channel" })),
    ...ownHidden(person.id, OWN_WORDS_KEY).map((value) => ({ id: `word:${value}`, kind: "word", value, title: value, meta: "Hidden word" })),
  ];
  if (params.scope === "youtube-export") return isTeenRole(person.role) ? [] : EXPORTS;
  if (params.scope === "youtube-limits") {
    const restriction = String(layeredWebSetting("youtube.restriction", person) ?? "approved");
    return [
      { id: "restriction", title: "Family limit", meta: RESTRICTIONS[restriction] ?? RESTRICTIONS.approved! },
      { id: "shorts", title: "Shorts", meta: layeredWebSetting("youtube.no_shorts", person) === true ? "Turned off" : "Shown" },
    ];
  }
  return null;
});

export function registerYouTubeSettingsRoutes(routes: Hono<AppEnv>): void {
  routes.use("/data/*", chosenThumbnails);
  routes.post("/actions/turn-on-web-videos", requireAuth, async (c) => {
    const person = c.get("person");
    if (onSharedScreen(c.get("deviceId"))) return c.json({ error: "Open this on your own screen." }, 403);
    // The settings write checks the role again.
    const result = await setValue(person, "household", "youtube.enabled", true);
    return result.ok ? c.json({ ok: true as const }, 200) : c.json({ error: "Only an owner can turn YouTube on." }, 403);
  });
  routes.post("/actions/personal-video-hide", requireAuth, async (c) => {
    const person = c.get("person");
    if (isChildRole(person.role) || onSharedScreen(c.get("deviceId"))) return c.json({ error: "Open this on your own screen, or ask an adult." }, 403);
    const body = (await c.req.json().catch(() => ({}))) as { kind?: unknown; value?: unknown; undo?: unknown };
    const key = keyOf(body.kind);
    const value = typeof body.value === "string" ? body.value.trim().slice(0, 100) : "";
    if (!key || !value) return c.json({ error: "Type the channel name or word to hide." }, 400);
    const rest = ownHidden(person.id, key).filter((entry) => entry.toLowerCase() !== value.toLowerCase());
    setYouTubeChoice(person.id, key, body.undo === true ? rest : [...rest, value].slice(-200));
    return c.json({ ok: true as const }, 200);
  });
}
