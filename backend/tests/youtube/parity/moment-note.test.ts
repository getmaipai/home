import { beforeEach, expect, test } from "bun:test";
import { __forgetYouTubeBrowseForTests } from "@/lib/media/youtubeBrowse";
import { __resetProgressForTests } from "@/lib/media/progress";
import { setHouseholdSettingValue } from "@/lib/settings";
import { household, enable, fakeStack } from "../browseFixtures";
import { resetDb } from "../../reset-db";

beforeEach(() => { resetDb(); __resetProgressForTests(); __forgetYouTubeBrowseForTests(); });

async function viewer() {
  const { owner, me } = await household();
  setHouseholdSettingValue("youtube.enabled", true);
  await owner.put("/api/settings", { scope: `person:${me}`, key: "youtube.restriction", value: "unfiltered" });
  fakeStack(); enable();
  await owner.post("/api/plugins/video/data/channels", { scope: "youtube-search", q: "garden", filter: "video" });
  return owner;
}
const saved = async (owner: Awaited<ReturnType<typeof viewer>>) => (await (await owner.post("/api/plugins/video/data/channels", { scope: "youtube-saved-moments", id: "aaaaaaaaaaa" })).json() as Array<{ title: string; seconds: number }>);

test("a note is kept on the last saved moment and shown with its time", async () => {
  const owner = await viewer();
  expect((await owner.post("/api/plugins/video/moment", { media_id: "{media_id}", video_id: "aaaaaaaaaaa", at_s: 12 })).status).toBe(200);
  expect((await owner.post("/api/plugins/video/moment/note", { note: "  Corner joints " })).status).toBe(200);
  expect(await saved(owner)).toMatchObject([{ title: "0:12 Corner joints", seconds: 12 }]);
});

test("a note with no saved moment says what to do", async () => {
  const owner = await viewer();
  const answer = await owner.post("/api/plugins/video/moment/note", { note: "Corner joints" });
  expect(answer.status).toBe(404);
});
