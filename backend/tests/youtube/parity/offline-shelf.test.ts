import { beforeEach, expect, test } from "bun:test";
import { mediaAppData } from "@/lib/media/appHost";
import { setHouseholdSettingValue } from "@/lib/settings";
import { resetDb } from "../../reset-db";
import { household, savedVideo } from "../fixture";

beforeEach(() => { resetDb(); setHouseholdSettingValue("youtube.enabled", true); });

test("the offline shelf lists saved copies by source and shows a child none", async () => {
  const { owner, child, ownerRow } = await household();
  await savedVideo(owner);
  const titles = (person: ReturnType<typeof ownerRow>, scope: string) => (mediaAppData(person, "video", "channels", { scope }) as Array<{ title: string }>).map((row) => row.title);
  expect(titles(ownerRow(), "youtube-offline")).toContain("Garden tour");
  expect(titles(ownerRow(), "youtube-offline-manual")).toContain("Garden tour");
  expect(titles(ownerRow(), "youtube-offline-automatic")).toEqual([]);
  expect(titles(child.row(), "youtube-offline")).toEqual([]);
});
