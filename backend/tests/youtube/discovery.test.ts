// YT-DISCOVERY-01: home rows from stored data, recommendations only when a person opens the page.
import { beforeEach, describe, expect, test } from "bun:test";
import { resetDb } from "../reset-db";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { runDueYouTubeChecks } from "@/lib/media/youtubeSaved";
import { __drainBackgroundWorkForTests as drain } from "@/lib/backgroundWork";
import { enable, fakeStack, household, rows } from "./browseFixtures";

beforeEach(() => { resetDb(); __setStackClientForTests(null); });

test("a background refresh sends no search, related or channel request", async () => {
  await household(); enable(); const asked = fakeStack();
  await runDueYouTubeChecks(); await drain();
  expect(asked.filter((a) => a.route !== "feed")).toEqual([]);
});

test("a child gets no discovery rows and causes no request", async () => {
  const { child } = await household(); enable(); const asked = fakeStack();
  for (const scope of ["youtube-recommended", "youtube-subscriptions", "youtube-rail", "youtube-continue"]) expect(await rows(child.client, { scope })).toEqual([]);
  expect(asked).toEqual([]);
});

test("with nothing watched there is nothing to recommend and no request", async () => {
  const { owner } = await household(); enable(); const asked = fakeStack();
  expect(await rows(owner, { scope: "youtube-recommended" })).toEqual([]);
  expect(asked).toEqual([]);
});

test("Not interested hides that video from this person's lists only", async () => {
  const { owner, child } = await household(); enable(); fakeStack();
  await rows(owner, { scope: "youtube-search", q: "gardens" });
  expect((await owner.post("/api/plugins/video/not-interested", { id: "aaaaaaaaaaa" })).status).toBe(200);
  expect((await rows(owner, { scope: "youtube-search", q: "gardens" })).map((row) => row.id)).not.toContain("aaaaaaaaaaa");
  expect((await child.client.post("/api/plugins/video/not-interested", { id: "aaaaaaaaaaa" })).status).toBe(404);
});
