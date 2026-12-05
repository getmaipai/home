// PAR8a/U4-8: Rename a song without making a new version: POST /api/music/jobs/:id/rename changes the title on the card, keeps the versions, and refuses an empty title.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { resetDb } from "./reset-db";
import { TestClient } from "./client";
import { installFakeMusicStack, musicState, waitForMusic, LYRICS } from "./musicFixture";
import { runGenerateMusic } from "@/lib/music/tool";
import { musicForOutcomes } from "@/lib/composer";
import { getMusicJobFor, musicVersions } from "@/lib/music/jobs";
import { __resetThrottleForTests } from "@/lib/secretThrottle";
import type { PersonRow } from "@/types";

let fake: ReturnType<typeof installFakeMusicStack>;
beforeEach(() => { resetDb(); __resetThrottleForTests(); fake = installFakeMusicStack(); });
afterEach(() => { fake.restore(); });
async function owner() {
  const client = new TestClient(); expect((await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  return { client, actor: db.select().from(people).where(eq(people.displayName, "Sage")).get() as PersonRow };
}
async function song(actor: PersonRow) {
  const state = musicState(actor);
  const outcome = await runGenerateMusic({ state, args: { description: "an original folk song", lyrics: LYRICS, title: "Pancakes", seconds: 60 }, callId: "g", spoken: false });
  const id = musicForOutcomes([outcome])!.id;
  await waitForMusic(() => getMusicJobFor(actor, id)?.state === "done");
  return getMusicJobFor(actor, id)!;
}

describe("POST /api/music/jobs/:id/rename", () => {
  test("changes the title, keeps the versions, and a blank title is refused", async () => {
    const { client, actor } = await owner(); const parent = await song(actor);
    const before = await (await client.get(`/api/music/jobs/${parent.id}`)).json() as { title: string; versions: unknown[] };
    expect(before.title).toBe("Pancakes");
    const renamed = await client.post(`/api/music/jobs/${parent.id}/rename`, { title: "Waffles" });
    expect(renamed.status).toBe(200);
    const after = await (await client.get(`/api/music/jobs/${parent.id}`)).json() as { title: string; versions: unknown[] };
    expect(after.title).toBe("Waffles");
    expect(after.versions.length).toBe(before.versions.length);
    expect(musicVersions(actor, getMusicJobFor(actor, parent.id)!).length).toBe(1);
    expect((await client.post(`/api/music/jobs/${parent.id}/rename`, { title: "   " })).status).toBe(400);
  });
  test("another person cannot rename it", async () => {
    const { client, actor } = await owner(); const parent = await song(actor);
    const stranger = new TestClient();
    expect((await stranger.post(`/api/music/jobs/${parent.id}/rename`, { title: "Mine now" })).status).toBeGreaterThanOrEqual(401);
    void client;
  });
});
