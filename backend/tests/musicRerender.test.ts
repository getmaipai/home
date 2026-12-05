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

async function made(replay: boolean) {
  fake.replay = replay;
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const actor = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
  const outcome = await runGenerateMusic({ state: musicState(actor), args: { description: "an original folk song", lyrics: LYRICS, title: "Pancakes", seed: 321 }, callId: "rr", spoken: false });
  const id = musicForOutcomes([outcome])!.id;
  await waitForMusic(() => getMusicJobFor(actor, id)?.state === "done");
  return { client, actor, id };
}

describe("re-render from the saved recipe", () => {
  test("the Stack's replay handle is kept on the song, and re-render sends the same seed as a new version", async () => {
    const { client, actor, id } = await made(true);
    expect(getMusicJobFor(actor, id)?.request.replay).toMatchObject({ seed: 321, engine: "base" });
    const res = await client.post(`/api/music/jobs/${id}/rerender`, {});
    expect(res.status).toBe(200);
    await waitForMusic(() => fake.submitted.length >= 2);
    expect(fake.submitted[1]!.seed).toBe(321);
  });
  test("a song with no saved recipe answers with a plain line and makes nothing", async () => {
    const { client, id } = await made(false);
    const res = await client.post(`/api/music/jobs/${id}/rerender`, {});
    expect(res.status).toBe(422);
    expect((await res.json() as { error: string }).error).toContain("no saved recipe");
    expect(fake.submitted).toHaveLength(1);
  });
});
