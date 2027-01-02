import { beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { mediaProgress } from "@/db/schema";
import { putStamp } from "@/lib/filter/stamps";
import { youtubeHistory, clearYoutubeHistory } from "@/lib/videos/history";
import { resetDb } from "../reset-db";
import { setHouseholdSettingValue } from "@/lib/settings";
import { household, savedVideo } from "./fixture";

beforeEach(() => { resetDb(); setHouseholdSettingValue("youtube.enabled", true); });
const rating = { level: "G" as const, source: "worked_out" as const, rater: "fixture", rater_version: 1, rated_at: "2027-01-01T00:00:00.000Z" };
function progress(personId: string, mediaId: string, id: string) { db.insert(mediaProgress).values({ id, personId, mediaId, position: JSON.stringify({ seconds: 31 }), durationS: 100, updatedAt: "2027-01-01T12:00:00.000Z", hlc: "1:0:fixture", provenance: "test" }).run(); }

test("history groups by day, searches, clears only own YouTube rows and hides unreadable or unstamped videos", async () => {
  const { owner, child, teen } = await household();
  const item = await savedVideo(owner, child.id);
  progress(child.id, item.id, "progress-child-1");
  progress(teen.id, item.id, "progress-teen-1");
  expect(youtubeHistory(child.row())).toEqual([]);
  putStamp({ kind: "media_item", id: item.id }, rating, "fixture");
  expect(youtubeHistory(child.row(), "garden")).toHaveLength(1);
  expect(youtubeHistory(child.row(), "garden")[0]).toMatchObject({ day: "2027-01-01", videoId: "aaaaaaaaaaa" });
  expect(youtubeHistory(child.row(), "missing")).toEqual([]);
  const cleared = clearYoutubeHistory(child.row());
  expect(cleared.ok && cleared.value.removed).toBe(1);
  expect(db.select().from(mediaProgress).where(eq(mediaProgress.personId, teen.id)).all()).toHaveLength(1);
  expect(youtubeHistory(child.row(), "", true)).toEqual([]);
});
