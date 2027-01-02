import { beforeEach, expect, test } from "bun:test";
import { resetDb } from "../reset-db";
import { TestClient } from "../client";
import { setHouseholdSettingValue } from "@/lib/settings";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { __setYouTubeFetchForTests } from "@/routes/youtube";

beforeEach(() => { resetDb(); __setStackClientForTests(null); });

test("music skip lookup is gated and uses the existing per-person skip switches", async () => {
  const owner = new TestClient();
  await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  setHouseholdSettingValue("youtube.enabled", true);
  const related = "aaaaaaaaaaa";
  const sponsor = { segments: [{ UUID: "music", category: "music_offtopic", segment: [30, 45] }] };
  setHouseholdSettingValue("youtube.sponsorblock", true);
  __setYouTubeFetchForTests((async () => Response.json(sponsor)) as unknown as typeof fetch);
  const response = await owner.get(`/api/plugins/audio/youtube-music/skips/${related}`);
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject([{ kind: "music_offtopic", start_sec: 30, end_sec: 45 }]);
});
