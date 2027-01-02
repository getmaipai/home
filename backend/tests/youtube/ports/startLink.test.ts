// YTPORT-04: a pasted link that names a start time opens the video there.
import { beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { resetDb } from "../../reset-db";
import { VIDEO, enable, fakeStack, household, rows } from "../browseFixtures";

beforeEach(() => { resetDb(); __setStackClientForTests(null); });

for (const [tail, seconds] of [["?t=90", "90"], ["?t=90s", "90"], ["?t=1h2m3s", "3723"], ["?start=45", "45"]] as const) {
  test(`youtu.be/…${tail} opens at ${seconds} seconds`, async () => {
    const { owner } = await household(); enable(); fakeStack();
    const [row] = await rows(owner, { scope: "youtube-search", q: `https://youtu.be/${VIDEO}${tail}` });
    expect(row).toMatchObject({ id: VIDEO, t: seconds });
  });
}

test("no start time, or a nonsense one, opens with an empty value so the resume position holds", async () => {
  const { owner } = await household(); enable(); fakeStack();
  for (const tail of ["", "?t=abc", "?t=-5", "?t=0"]) {
    const [row] = await rows(owner, { scope: "youtube-search", q: `https://youtu.be/${VIDEO}${tail}` });
    expect(row?.t).toBe("");
  }
  const found = await rows(owner, { scope: "youtube-search", q: "garden" });
  expect(found.every((row) => row.t === "")).toBe(true);
});

test("the search results pass the start time to the watch page", () => {
  const page = readFileSync(resolve(import.meta.dir, "../../../packages/video/pages/youtube-home.json"), "utf8");
  expect(page).toContain('"t": "{t}"');
});
