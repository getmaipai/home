// YT-GATE-01: a child is refused on stream, HLS, file, save and export, and sees no row over their ceiling in any list.
// Every row is hand-written; no video service is reached (the addresses are strings that are only parsed).
import { beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { app } from "@/app";
import { db } from "@/db";
import { mediaSources, mediaWatchDays, people, sessions } from "@/db/schema";
import { createDevice } from "@/lib/devices";
import { mediaDay } from "@/lib/media/watchTime";
import { requireAuth } from "@/middleware/auth";
import {
  filterWebVideos, isWebVideoGuard, WEB_VIDEO_OPERATIONS, webVideoGuard, webVideoRoutes, webVideoSearchMode, type WebVideo, type WebVideoEnv,
} from "@/lib/media/webWatch";
import { TestClient } from "../client";
import { resetDb } from "../reset-db";
import { __setStackClientForTests } from "@/lib/stackEngine";

beforeEach(() => { resetDb(); __setStackClientForTests({ youtubeRelated: async () => ({ items: [], altered: false }) } as never); });

const APPROVED_CHANNEL = "UCapproved000000000000aa";
const stamp = (level: "G" | "PG-13" | "R" | "Prohibited" | "Unrated") => ({ level, source: "worked_out" as const, rater: "fixture", rater_version: 1, rated_at: "2027-01-01T00:00:00.000Z", ...(level === "Prohibited" ? { reasons: ["minor_line" as const] } : {}) });
const video = (videoId: string, extra: Partial<WebVideo> = {}): WebVideo => ({ videoId, channelId: APPROVED_CHANNEL, title: "Moon song", rating: stamp("G"), ...extra });
const OK = "okvideo0001";
const OTHER = "otherchan01";
const LINKED = "linkvideo01";
const TEENISH = "teenvideo01";
const ADULTISH = "ratedr00001";
const UNRATED = "unrated0001";
const FORBIDDEN = "forbidden01";
/** A rater ran and could not rate it; only this kind of unrated can be allowed by an admin (C4, C9). */
const NO_RATING = "norating001";
const ROWS: WebVideo[] = [
  video(OK),
  video(OTHER, { channelId: "UCother000000000000000aa" }),
  video(LINKED, { channelId: "UCother000000000000000aa" }),
  video(TEENISH, { rating: stamp("PG-13") }),
  video(ADULTISH, { rating: stamp("R") }),
  video(UNRATED, { rating: null }),
  video(FORBIDDEN, { rating: stamp("Prohibited") }),
  video(NO_RATING, { rating: stamp("Unrated") }),
];
const ids = (rows: WebVideo[]) => rows.map((row) => row.videoId);
const lookup = (videoId: string): WebVideo | null => ROWS.find((row) => row.videoId === videoId) ?? null;

async function household() {
  const owner = new TestClient();
  expect((await owner.post("/api/auth/setup", { displayName: "atlas", secret: "correcthorse" })).status).toBe(201);
  async function person(displayName: string, role: string, controls?: string) {
    const res = await owner.post("/api/people", { displayName, role, secret: "0000", ...(controls ? { controls } : {}) });
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    const client = new TestClient();
    expect((await client.post("/api/auth/verify-secret", { personId: id, secret: "0000" })).status).toBe(200);
    return { id, client, row: () => db.select().from(people).where(eq(people.id, id)).get()! };
  }
  const child = await person("sprout", "child");
  const teen = await person("nova", "teen");
  const adult = await person("pippa", "adult");
  const guest = await person("raven", "guest", "child");
  function source(id: string, kind: "channel" | "link", url: string, visibleTo: "household" | string[]) {
    const now = new Date().toISOString();
    db.insert(mediaSources).values({ id, kind, scope: "household", label: "Approved", url, visibleTo: JSON.stringify(visibleTo), createdAt: now, hlc: "1:0:aaaaaa", provenance: "test" }).run();
  }
  source("msrc-channel0001", "channel", `https://www.youtube.com/channel/${APPROVED_CHANNEL}`, [child.id, guest.id]);
  source("msrc-link000001", "link", `https://youtu.be/${LINKED}`, [child.id]);
  // Shared with everyone is not an approval, and neither is a look-alike host.
  source("msrc-household01", "channel", "https://www.youtube.com/channel/UCother000000000000000aa", "household");
  source("msrc-lookalike01", "link", `https://youtube.example.com/watch?v=${OTHER}`, [child.id]);
  const set = async (personId: string, key: string, value: unknown) => expect((await owner.put("/api/settings", { scope: `person:${personId}`, key, value })).status).toBe(200);
  return { owner, child, teen, adult, guest, set };
}

const routes = new Hono().route("/api/youtube", webVideoRoutes(lookup, Object.fromEntries(
  Object.keys(WEB_VIDEO_OPERATIONS).map((name) => [name, (c: { var: WebVideoEnv["Variables"]; text: (s: string) => Response }) => c.text(c.var.webVideo.videoId)]),
) as never));

const call = (client: TestClient, operation: keyof typeof WEB_VIDEO_OPERATIONS, videoId: string) => {
  const { method, path } = WEB_VIDEO_OPERATIONS[operation];
  const url = `https://localhost/api/youtube${path.replace(":videoId", videoId).replace("*", "index.m3u8")}`;
  const cookie = (client as unknown as { cookie: string }).cookie;
  return routes.request(url, { method, headers: { host: "localhost", cookie } });
};

const OPERATIONS = Object.keys(WEB_VIDEO_OPERATIONS) as (keyof typeof WEB_VIDEO_OPERATIONS)[];

test("the five operations are stream, HLS, file, save and export", () => {
  expect(OPERATIONS).toEqual(["stream", "hls", "file", "save", "export"]);
});

test("a child is refused on stream, HLS, file, save and export, and gets only approved videos within G", async () => {
  const { child } = await household();
  for (const operation of OPERATIONS) {
    for (const refused of [OTHER, TEENISH, ADULTISH, UNRATED, NO_RATING, FORBIDDEN, "nosuchvid01", "short"]) {
      expect(`${operation} ${refused} ${(await call(child.client, operation, refused)).status}`).toBe(`${operation} ${refused} 404`);
    }
    for (const allowed of [OK, LINKED]) expect((await call(child.client, operation, allowed)).status).toBe(200);
  }
});

test("a signed-out request is refused before the gate", async () => {
  await household();
  for (const operation of OPERATIONS) {
    const { method, path } = WEB_VIDEO_OPERATIONS[operation];
    const res = await routes.request(`https://localhost/api/youtube${path.replace(":videoId", OK).replace("*", "a")}`, { method, headers: { host: "localhost" } });
    expect(res.status).toBe(401);
  }
});

test("lists: child sees approved, teen loses R and unrated, adult loses only Prohibited", async () => {
  const { child, teen, adult } = await household();
  expect(ids(filterWebVideos({ person: child.row() }, ROWS))).toEqual([OK, LINKED]);
  expect(ids(filterWebVideos({ person: teen.row() }, ROWS))).toEqual([OK, OTHER, LINKED, TEENISH]);
  expect(ids(filterWebVideos({ person: adult.row() }, ROWS))).toEqual(ids(ROWS).filter((id) => id !== FORBIDDEN));
  expect(webVideoSearchMode({ person: child.row() })).toBe("strict");
  expect(webVideoSearchMode({ person: teen.row() })).toBe("strict");
  expect(webVideoSearchMode({ person: adult.row() })).toBe("off");
});

test("a minor's list holds back a sexual title even when it is rated G", async () => {
  const { teen } = await household();
  expect(filterWebVideos({ person: teen.row() }, [video(OK, { title: "Hardcore porn" })])).toEqual([]);
});

test("an unknown speaker, a shared screen and a child surface get nothing, even signed in as an adult", async () => {
  const { adult } = await household();
  expect(filterWebVideos({ person: null }, ROWS)).toEqual([]);
  expect(filterWebVideos({ person: adult.row(), shared: true }, ROWS)).toEqual([]);
  expect(filterWebVideos({ person: adult.row(), surfaceBand: "child" }, ROWS)).toEqual([]);
  expect(webVideoSearchMode({ person: adult.row(), shared: true })).toBe("strict");
  const screen = createDevice("tv", "Living room", adult.id);
  db.update(sessions).set({ deviceId: screen.id }).where(eq(sessions.personId, adult.id)).run();
  const signedIn = new TestClient();
  expect((await signedIn.post("/api/auth/verify-secret", { personId: adult.id, secret: "0000" })).status).toBe(200);
  db.update(sessions).set({ deviceId: screen.id }).where(eq(sessions.personId, adult.id)).run();
  for (const operation of OPERATIONS) expect((await call(signedIn, operation, OK)).status).toBe(404);
});

test("an adult is unfiltered, including a video Home holds no record of", async () => {
  const { adult } = await household();
  for (const operation of OPERATIONS) {
    for (const id of [ADULTISH, UNRATED, "nosuchvid01"]) expect((await call(adult.client, operation, id)).status).toBe(200);
    expect((await call(adult.client, operation, FORBIDDEN)).status).toBe(404);
  }
});

test("an adult held to the approved list cannot play a video Home holds no record of", async () => {
  const { adult, set } = await household();
  await set(adult.id, "youtube.restriction", "approved");
  for (const operation of OPERATIONS) expect((await call(adult.client, operation, "nosuchvid01")).status).toBe(404);
});

test("every guest is held to the approved list, whatever their controls, until an admin loosens it", async () => {
  const { owner, guest } = await household();
  expect(ids(filterWebVideos({ person: guest.row() }, ROWS))).toEqual([OK]);
  db.update(people).set({ controls: "adult" }).where(eq(people.id, guest.id)).run();
  expect(ids(filterWebVideos({ person: guest.row() }, ROWS))).not.toContain(OTHER);
  expect(ids(filterWebVideos({ person: guest.row() }, ROWS))).not.toContain(LINKED);
  expect(webVideoSearchMode({ person: guest.row() })).toBe("strict");
  for (const operation of OPERATIONS) expect((await call(guest.client, operation, OTHER)).status).toBe(404);
  expect((await owner.put("/api/settings", { scope: "household", key: "youtube.guest_restriction", value: "unfiltered" })).status).toBe(200);
  expect(ids(filterWebVideos({ person: guest.row() }, ROWS))).toContain(OTHER);
});

test("an admin may change a person's limits: unrated allowed, approved list off or on", async () => {
  const { child, teen, set } = await household();
  await set(teen.id, "youtube.allow_unrated", true);
  expect(ids(filterWebVideos({ person: teen.row() }, ROWS))).toContain(NO_RATING);
  expect(ids(filterWebVideos({ person: teen.row() }, ROWS))).not.toContain(UNRATED);
  await set(teen.id, "youtube.restriction", "approved");
  expect(ids(filterWebVideos({ person: teen.row() }, ROWS))).toEqual([]);
  await set(child.id, "youtube.restriction", "strict");
  expect(ids(filterWebVideos({ person: child.row() }, ROWS))).toEqual([OK, OTHER, LINKED]);
});

test("a child and a teen cannot change their own limits", async () => {
  const { child, teen } = await household();
  for (const minor of [child, teen]) {
    for (const [key, value] of [["youtube.restriction", "unfiltered"], ["youtube.allow_unrated", true], ["content.ceiling", "X"], ["content.ceiling.web", "X"], ["content.unrated", true], ["content.unrated.web", "yes"], ["allowance.media.daily_minutes", 600]] as const) {
      const res = await minor.client.put("/api/settings", { scope: `person:${minor.id}`, key, value });
      expect(`${key} ${res.status}`).toBe(`${key} 403`);
    }
    for (const key of ["youtube.restriction", "youtube.allow_unrated"]) {
      expect((await minor.client.post("/api/settings/reset", { scope: `person:${minor.id}`, key })).status).toBe(403);
    }
    const household = await minor.client.put("/api/settings", { scope: "household", key: "youtube.guest_restriction", value: "unfiltered" });
    expect(household.status).toBe(403);
  }
});

test("when screen time is done an approved video stops playing", async () => {
  const { child, set } = await household();
  await set(child.id, "allowance.media.daily_minutes", 30);
  db.insert(mediaWatchDays).values({ personId: child.id, day: mediaDay(new Date()), usedS: 3600 }).run();
  for (const operation of OPERATIONS) expect((await call(child.client, operation, OK)).status).toBe(403);
});

/** Every route with youtube in its path, or naming `:videoId`, where anything but `requireAuth` answers before the guard. A list route
 * with no id belongs in LISTS with a test that it calls `filterWebVideos`. */
// The export takes no video id and answers counts; mediaExport.test.ts proves it copies only what filterWebVideos lets the follower see.
const LISTS: string[] = [
  "POST /api/youtube/export", "GET /api/plugins/video/history/youtube", "POST /api/plugins/video/history/youtube/clear",
  // YouTube Music: search filters every result, art refilters the server-known row, save and remove are the person's own library.
  // The stream route is not listed: it carries the guard itself.
  "GET /api/plugins/audio/youtube-music/art/:videoId", "POST /api/plugins/audio/youtube-music/search", "POST /api/plugins/audio/youtube-music/save",
  "POST /api/plugins/audio/youtube-music/remove", "ALL /api/plugins/audio/youtube-music/*",
  // The import searches through the filtered music search; the video "save to Music" entry is the app gate, its route carries the guard.
  "POST /api/plugins/audio/youtube-music/import", "ALL /api/plugins/video/youtube-music-save/*",
];
function unguarded(table: { method: string; path: string; handler: unknown }[]): string[] {
  const chains = new Map<string, unknown[]>();
  for (const route of table.filter((entry) => /youtube/i.test(entry.path) || entry.path.includes(":videoId"))) {
    const key = `${route.method} ${route.path}`;
    chains.set(key, [...(chains.get(key) ?? []), route.handler]);
  }
  return [...chains].filter(([key, chain]) => !LISTS.includes(key) && !key.includes("youtube-music/block") && !key.includes("youtube-music/blocked") && !isWebVideoGuard(chain.find((handler) => handler !== requireAuth))).map(([key]) => key);
}

test("no route in the app turns a video id into anything without the guard", () => {
  expect(unguarded(app.routes)).toEqual([]);
});

test("the route check catches a route that skips the guard, and passes the built ones", () => {
  expect(unguarded(routes.routes)).toEqual([]);
  const skips = new Hono().get("/api/youtube/video/:videoId/captions", (c) => c.text("x"));
  expect(unguarded(skips.routes)).toEqual(["GET /api/youtube/video/:videoId/captions"]);
  // A guard registered after a handler that already answered does not count.
  const late = new Hono().get("/api/plugins/youtube/:id", (c) => c.text("x")).route("/api/plugins/youtube", new Hono().get("/:id", webVideoGuard(lookup) as never));
  expect(unguarded(late.routes)).toEqual(["GET /api/plugins/youtube/:id"]);
});
