import { beforeEach, expect, test } from "bun:test";
import { resetDb } from "../reset-db";
import { __resetYouTubeRelayForTests } from "@/routes/youtube";
import { childClient } from "./relaySupport";
import { TestClient } from "../client";
import { __setYouTubeFetchForTests } from "@/routes/youtube";
import { setHouseholdSettingValue } from "@/lib/settings";
beforeEach(() => {
  resetDb();
  __resetYouTubeRelayForTests();
});
test("a child cannot request skip information", async () => {
  const child = await childClient();
  expect(
    (await child.get("/api/youtube/video/okvideo0001/signed/not-a-token"))
      .status,
  ).toBe(404);
});

test("adult skip requests map Stack rows and return DeArrow branding and dislikes", async () => {
  const adult = new TestClient();
  expect(
    (await adult.post("/api/auth/setup", {
      displayName: "Sage",
      secret: "correcthorse",
    })).status,
  ).toBe(201);
  expect(setHouseholdSettingValue("youtube.enabled", true).ok).toBe(true);
  const stackRequests: string[] = [];
  __setYouTubeFetchForTests(
    (async (input) => {
      const url = String(input);
      stackRequests.push(url);
      if (url.endsWith("/sessions")) {
        return Response.json({
          session: "skip-session",
          expires_at: new Date(Date.now() + 60_000).toISOString(),
          tracks: [],
        });
      }
      return Response.json({
        segments: [{
          segment: [12, 19],
          category: "sponsor",
          UUID: "segment-1",
        }],
        branding: { title: "Community title" },
        dislikes: { count: 41 },
      });
    }) as typeof fetch,
  );
  const play = await adult.post("/api/youtube/video/aaaaaaaaaaa/play", {});
  const { skips } = (await play.json()) as { skips: string };
  adult.clearCookie();
  const response = await adult.get(skips);
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    segments: [{
      id: "segment-1",
      startSec: 12,
      endSec: 19,
      label: "sponsor",
      kind: "sponsor",
    }],
    branding: { title: "Community title" },
    dislikes: { count: 41 },
    services: { sponsorblock: true, dearrow: true, dislikes: true },
  });
  expect(stackRequests.some((url) => url.endsWith("/skips"))).toBe(true);
});

test("all household skip switches off means no Stack skip request", async () => {
  const adult = new TestClient();
  expect(
    (await adult.post("/api/auth/setup", {
      displayName: "Sage",
      secret: "correcthorse",
    })).status,
  ).toBe(201);
  expect(setHouseholdSettingValue("youtube.enabled", true).ok).toBe(true);
  for (
    const key of ["youtube.sponsorblock", "youtube.dearrow", "youtube.dislikes"]
  ) {
    expect(setHouseholdSettingValue(key, false).ok).toBe(true);
  }
  const calls: string[] = [];
  __setYouTubeFetchForTests(
    (async (input) => {
      const url = String(input);
      calls.push(url);
      return Response.json({
        session: "skip-off-session",
        expires_at: new Date(Date.now() + 60_000).toISOString(),
        tracks: [],
      });
    }) as typeof fetch,
  );
  const play = await adult.post("/api/youtube/video/aaaaaaaaaaa/play", {});
  const { skips } = (await play.json()) as { skips: string };
  const response = await adult.get(skips);
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    segments: [],
    branding: null,
    dislikes: null,
    services: { sponsorblock: false, dearrow: false, dislikes: false },
  });
  expect(calls.filter((url) => url.endsWith("/skips"))).toHaveLength(0);
});
