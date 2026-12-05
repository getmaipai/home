import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { runGenerateMusic } from "@/lib/music/tool";
import { getMusicJobFor } from "@/lib/music/jobs";
import { musicForOutcomes } from "@/lib/composer";
import { resetDb } from "./reset-db";
import { installFakeMusicStack, musicState, waitForMusic, LYRICS } from "./musicFixture";
import { TestClient } from "./client";

let fake: ReturnType<typeof installFakeMusicStack>;
beforeEach(() => { resetDb(); fake = installFakeMusicStack(); });
afterEach(() => { fake.restore(); });

describe("save a song to Music", () => {
  test("saving gives one Music item per finished version, the same ones when asked twice, and nothing for a song that is not there", async () => {
    const client = new TestClient();
    await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const actor = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
    const outcome = await runGenerateMusic({ state: musicState(actor), args: { description: "an original folk song", lyrics: LYRICS, title: "Pancakes" }, callId: "sv", spoken: false });
    const id = musicForOutcomes([outcome])!.id;
    await waitForMusic(() => getMusicJobFor(actor, id)?.state === "done");
    const first = await client.post(`/api/music/jobs/${id}/save`, {});
    expect(first.status).toBe(200);
    const saved = await first.json() as { item_ids: string[] };
    expect(saved.item_ids).toHaveLength(1);
    const again = await (await client.post(`/api/music/jobs/${id}/save`, {})).json() as { item_ids: string[] };
    expect(again.item_ids).toEqual(saved.item_ids);
    expect((await client.post("/api/music/jobs/mus-nope/save", {})).status).toBe(404);
  });
});
