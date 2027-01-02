import { beforeEach, expect, test } from "bun:test";
import { app } from "@/app";
import { isWebVideoGuard } from "@/lib/media/webWatch";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { setHouseholdSettingValue } from "@/lib/settings";
import { requireAuth } from "@/middleware/auth";
import { resetDb } from "../reset-db";
import { TestClient } from "../client";

beforeEach(() => { resetDb(); __setStackClientForTests(null); });

test("YouTube Music cover art is a gated byte route", () => {
  const route = app.routes.find((entry) => entry.method === "GET" && entry.path === "/api/plugins/audio/youtube-music/art/:videoId");
  expect(route).toBeDefined();
  const middleware = app.routes
    .filter((entry) => entry.method === "GET" && entry.path === "/api/plugins/audio/youtube-music/art/:videoId")
    .map((entry) => entry.handler)
    .filter((handler) => handler !== requireAuth);
  expect(middleware.some((handler) => isWebVideoGuard(handler))).toBe(true);
});

test("a child cannot fetch online music cover art without an approved source", async () => {
  const owner = new TestClient();
  await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const created = await owner.post("/api/people", { displayName: "Pippa", role: "child", secret: "0000" });
  const { id } = await created.json() as { id: string };
  const child = new TestClient();
  await child.post("/api/auth/verify-secret", { personId: id, secret: "0000" });
  setHouseholdSettingValue("youtube.enabled", true);
  let imageCalls = 0;
  __setStackClientForTests({
    youtubeMusicSearch: async () => ({ items: [{ id: "aaaaaaaaaaa", title: "Fixture Song", explicit: false }] }),
    youtubeImage: async () => { imageCalls++; return { bytes: new Uint8Array([1]), contentType: "image/jpeg" }; },
  } as never);
  await owner.post("/api/plugins/audio/youtube-music/search", { query: "fixture" });
  expect((await child.request("/api/plugins/audio/youtube-music/art/aaaaaaaaaaa")).status).toBe(404);
  expect(imageCalls).toBe(0);
});
