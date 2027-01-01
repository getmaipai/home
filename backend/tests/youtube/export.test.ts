import { beforeEach, expect, test } from "bun:test";
import { db } from "@/db";
import { mediaItems } from "@/db/schema";
import { putStamp } from "@/lib/filter/stamps";
import { resetDb } from "../reset-db";
import { setHouseholdSettingValue } from "@/lib/settings";
import { fakeStack, household, savedVideo, VIDEO } from "./fixture";

beforeEach(() => { resetDb(); setHouseholdSettingValue("youtube.enabled", true); });
const rating = { level: "G" as const, source: "worked_out" as const, rater: "fixture", rater_version: 1, rated_at: "2027-01-01T00:00:00.000Z" };
const url = `/api/plugins/video/video/${VIDEO}/export`;

test("an adult gets the file as an attachment at an offered quality; a child is refused and nothing is asked", async () => {
  const { owner, child } = await household();
  const item = await savedVideo(owner, child.id);
  putStamp({ kind: "media_item", id: item.id }, rating, "fixture");
  expect(db.select().from(mediaItems).all()).toHaveLength(1);
  const asked = fakeStack();
  expect([403, 404]).toContain((await child.client.post(url, { quality: "720" })).status);
  expect((await owner.post(url, { quality: "4320" })).status).toBe(400);
  expect(asked).toHaveLength(0);
  const response = await owner.post(url, { quality: "720" });
  expect(response.status).toBe(200);
  expect(response.headers.get("content-disposition")).toContain("attachment");
  expect(await response.text()).toBe("hand-written fixture bytes");
  expect(asked.map((input) => input.quality)).toEqual(["720"]);
  expect((await owner.get(`${url}/formats`)).status).toBe(200);
});
