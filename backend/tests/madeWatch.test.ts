// The watch page for a video made at home: the maker's words become a short title and a description, and Up next holds the other made videos.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { resetDb } from "./reset-db";
import { scanRoot } from "@/lib/media/scan";
import { buildMediaTree } from "./support/mediaTree";
import { household, makeClip, PLAIN_PROMPT } from "./fixtures/adultLock";
import { installFakeVideoStack, type FakeVideoStack } from "./videoFixture";
import { __resetVideoAdapterCacheForTests } from "@/lib/videos/adapters";
import { __setVideoStatusForTests, readyVideoStatusForTests } from "@/lib/videos/ready";
import { __setAgeCheckRunnerForTests } from "@/lib/pictures/ageCheck";

let fake: FakeVideoStack;
beforeEach(() => {
  resetDb(); __resetVideoAdapterCacheForTests();
  fake = installFakeVideoStack();
  fake.ltx25 = "ready"; __setVideoStatusForTests(readyVideoStatusForTests({ ltx25: "ready" }));
  __setAgeCheckRunnerForTests(async (images) => images.map(() => ({ ok: true as const, verdict: { adult: false } as never })));
});
afterEach(() => { fake.restore(); __setVideoStatusForTests(undefined); });

describe("the watch page of a made video", () => {
  test("names the maker and day, describes it with the prompt, and lists the other made videos", async () => {
    const h = await household();
    const adult = { client: h.owner };
    // The Video app is only there once the home has a video source.
    const added = await h.owner.post("/api/media/sources", { label: "videos", path: buildMediaTree().videos, kinds: ["video"] });
    await scanRoot(((await added.json()) as { source: { id: string } }).source.id, { prober: null, pruneGraceMs: 0 });
    const first = await makeClip(adult.client, h.row("Sage"), PLAIN_PROMPT);
    const second = await makeClip(adult.client, h.row("Sage"), `${PLAIN_PROMPT} at night`);
    const item = (await (await adult.client.post("/api/plugins/video/data/item", { id: first.fileId })).json()) as { rows?: Array<Record<string, unknown>> } & Record<string, unknown>;
    const view = item.rows?.[0] ?? item;
    expect(view.description).toBe(PLAIN_PROMPT);
    expect(String(view.made_label)).toStartWith("Made ");
    expect(String(view.title).length).toBeLessThanOrEqual(70);
    const next = (await (await adult.client.post("/api/plugins/video/data/up-next", { id: first.fileId })).json()) as Array<{ id: string }>;
    expect(next.map((row) => row.id)).toEqual([second.fileId]);
  });
});
