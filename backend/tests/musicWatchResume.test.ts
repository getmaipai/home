import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { runGenerateMusic } from "@/lib/music/tool";
import { getMusicJobFor, resumeMusicJobs, __setMusicPollMsForTests } from "@/lib/music/jobs";
import { liveJobs, watching } from "@/lib/music/store";
import { musicForOutcomes } from "@/lib/composer";
import { resetDb } from "./reset-db";
import { installFakeMusicStack, musicState, waitForMusic, LYRICS } from "./musicFixture";
import { TestClient } from "./client";

let fake: ReturnType<typeof installFakeMusicStack>;
beforeEach(() => { resetDb(); fake = installFakeMusicStack(); __setMusicPollMsForTests(20); });
afterEach(() => { __setMusicPollMsForTests(null); fake.restore(); });

describe("the watch loop across a restart", () => {
  test("a song still running on the Stack is picked up again after a restart, without a second submission, and finishes", async () => {
    await new TestClient().post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const actor = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
    fake.pollsToFinish = 100_000;
    const outcome = await runGenerateMusic({ state: musicState(actor), args: { description: "an original folk song", lyrics: LYRICS, title: "Pancakes" }, callId: "restart", spoken: false });
    const id = musicForOutcomes([outcome])!.id;
    await waitForMusic(() => !!getMusicJobFor(actor, id)?.stackJob && getMusicJobFor(actor, id)?.state === "running");
    expect(fake.submitted).toHaveLength(1);

    // The process restarts: everything in memory is gone, the row stays.
    for (const controller of watching.values()) controller.abort();
    watching.clear(); liveJobs.clear();
    fake.pollsToFinish = 1;
    resumeMusicJobs();
    await waitForMusic(() => getMusicJobFor(actor, id)?.state === "done");
    expect(fake.submitted).toHaveLength(1);
    expect(getMusicJobFor(actor, id)?.fileId).toBeTruthy();
  });
});
