import { beforeEach, expect, test } from "bun:test";
import { app } from "@/app";
import { db } from "@/db";
import { resetDb } from "../reset-db";
import { setHouseholdSettingValue } from "@/lib/settings";
import { household, savedVideo } from "./fixture";
import { putStamp } from "@/lib/filter/stamps";
import { filterWebVideos, watchFlags } from "@/lib/media/webWatch";
import { webVideoOf } from "@/lib/media/webVideos";
import { mediaItems } from "@/db/schema";

beforeEach(() => { resetDb(); setHouseholdSettingValue("youtube.enabled", true); });
const rating = { level: "G" as const, source: "worked_out" as const, rater: "fixture", rater_version: 1, rated_at: "2027-01-01T00:00:00.000Z" };

test("children and teens cannot write YouTube filters; an admin can", async () => {
  const { owner, child, teen } = await household();
  for (const minor of [child, teen]) for (const key of ["youtube.no_shorts", "youtube.hidden_keywords"]) expect((await minor.client.put("/api/settings", { scope: `person:${minor.id}`, key, value: key.endsWith("shorts") ? false : "blocked" })).status).toBe(403);
  expect((await owner.put("/api/settings", { scope: `person:${child.id}`, key: "youtube.hidden_keywords", value: "blocked" })).status).toBe(200);
});

test("hidden channels, keywords and Shorts disappear; shared screen flags fail closed", async () => {
  const { owner, child, adult } = await household();
  const item = await savedVideo(owner, child.id);
  putStamp({ kind: "media_item", id: item.id }, rating, "fixture");
  const video = webVideoOf(db.select().from(mediaItems).where((await import("drizzle-orm")).eq(mediaItems.id, item.id)).get()!)!;
  expect(video).not.toBeNull();
  await owner.put("/api/settings", { scope: `person:${child.id}`, key: "youtube.hidden_channels", value: "Fixture channel" });
  expect(filterWebVideos({ person: child.row() }, [video!])).toEqual([]);
  await owner.put("/api/settings", { scope: `person:${child.id}`, key: "youtube.hidden_channels", value: "" });
  await owner.put("/api/settings", { scope: `person:${child.id}`, key: "youtube.hidden_keywords", value: "Garden" });
  expect(filterWebVideos({ person: child.row() }, [video!])).toEqual([]);
  await owner.put("/api/settings", { scope: `person:${child.id}`, key: "youtube.hidden_keywords", value: "" });
  expect(filterWebVideos({ person: child.row() }, [{ ...video!, durationS: 45 }])).toHaveLength(1);
  await owner.put("/api/settings", { scope: `person:${child.id}`, key: "youtube.no_shorts", value: true });
  expect(filterWebVideos({ person: child.row() }, [{ ...video!, durationS: 45 }])).toEqual([]); // a 45-second Short
  expect(watchFlags({ person: adult.row(), shared: true })).toEqual({ autoplay: false, shorts: false, suggestions: false });
});
