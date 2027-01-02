// YTUI-11: the one search box also opens a pasted video link.
import { beforeEach, expect, test } from "bun:test";
import { resetDb } from "../../reset-db";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { VIDEO, enable, fakeStack, household, rows } from "../browseFixtures";

beforeEach(() => { resetDb(); __setStackClientForTests(null); });

for (const link of [`https://youtu.be/${VIDEO}`, `https://www.youtube.com/watch?v=${VIDEO}&t=3`, `https://m.youtube.com/shorts/${VIDEO}`]) {
  test(`a pasted link ${link} answers with that one video, not a text search`, async () => {
    const { owner } = await household(); enable(); const asked = fakeStack();
    const found = await rows(owner, { scope: "youtube-search", q: link });
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ id: VIDEO, page: "youtube-watch" });
    expect(String(found[0]!.thumbnail)).toStartWith("/api/media/");
    expect(asked.filter((call) => call.route.includes("search"))).toHaveLength(0);
  });
}

test("a child gets nothing for a pasted link to a video nobody approved", async () => {
  const { child } = await household(); enable(); fakeStack();
  expect(await rows(child.client, { scope: "youtube-search", q: `https://youtu.be/${VIDEO}` })).toEqual([]);
});

test("a look-alike address is searched as words, not opened", async () => {
  const { owner } = await household(); enable(); const asked = fakeStack();
  await rows(owner, { scope: "youtube-search", q: `https://youtube.com.example.com/watch?v=${VIDEO}` });
  expect(asked.filter((call) => call.route.includes("search")).length).toBeGreaterThan(0);
});
