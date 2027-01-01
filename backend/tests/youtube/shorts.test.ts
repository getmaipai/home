// YT-SHORTS-01: the Shorts queue, and what the no-Shorts flag removes.
import { beforeEach, describe, expect, test } from "bun:test";
import { resetDb } from "../reset-db";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { CHANNEL_ID, SHORT, enable, fakeStack, household, rows } from "./browseFixtures";

beforeEach(() => { resetDb(); __setStackClientForTests(null); });

test("the queue asks for Shorts and the home page links to it", async () => {
  const { owner } = await household(); enable(); const asked = fakeStack();
  expect((await rows(owner, { scope: "youtube-links" })).map((row) => row.page)).toEqual(["youtube-shorts"]);
  expect((await rows(owner, { scope: "youtube-shorts", q: "seeds" })).map((row) => row.id)).toContain(SHORT);
  expect(asked[0]!.body.filter).toBe("short");
});

test("no-Shorts removes the link, the queue, the filter, the channel tab and every Short row", async () => {
  const { owner, me } = await household(); enable(); const asked = fakeStack();
  expect((await owner.put("/api/settings", { scope: `person:${me}`, key: "youtube.no_shorts", value: true })).status).toBe(200);
  for (const body of [{ scope: "youtube-links" }, { scope: "youtube-shorts", q: "seeds" }, { scope: "youtube-search", q: "seeds", filter: "short" }, { scope: "youtube-channel", id: CHANNEL_ID, filter: "shorts" }]) {
    expect(await rows(owner, body)).toEqual([]);
  }
  expect(asked).toEqual([]);
  expect((await rows(owner, { scope: "youtube-search", q: "seeds" })).map((row) => row.id)).not.toContain(SHORT);
});

test("a child gets no unapproved Shorts and cannot turn the flag off", async () => {
  const { child } = await household(); enable(); fakeStack();
  expect(await rows(child.client, { scope: "youtube-shorts", q: "seeds" })).toEqual([]);
  expect((await child.client.put("/api/settings", { scope: `person:${child.id}`, key: "youtube.no_shorts", value: false })).status).toBe(403);
});
