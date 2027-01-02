import { afterEach, beforeEach, expect, test } from "bun:test";
import { resetDb } from "../../reset-db";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { enable, fakeStack, household, rows } from "../browseFixtures";

beforeEach(() => { resetDb(); });
afterEach(() => { __setStackClientForTests(null); });

test("a picture is asked of the Stack once, then served from disk and kept by the browser", async () => {
  const { owner } = await household(); enable(); const asked = fakeStack();
  const [video] = await rows(owner, { scope: "youtube-search", q: "gardens" });
  const path = `/api/media/youtube/thumb/${video!.id}`;
  const first = await owner.get(path), second = await owner.get(path);
  expect([first.status, second.status]).toEqual([200, 200]);
  expect(new Uint8Array(await second.arrayBuffer())).toEqual(new Uint8Array([1, 2]));
  expect(second.headers.get("cache-control")).toBe("private, max-age=2592000");
  expect(asked.filter((a) => a.route === "image").length).toBeLessThanOrEqual(1);
});

test("a child is refused a picture even when it is already on disk", async () => {
  const { owner, child } = await household(); enable(); fakeStack();
  const [video] = await rows(owner, { scope: "youtube-search", q: "gardens" });
  expect((await owner.get(`/api/media/youtube/thumb/${video!.id}`)).status).toBe(200);
  expect((await child.client.get(`/api/media/youtube/thumb/${video!.id}`)).status).not.toBe(200);
});
