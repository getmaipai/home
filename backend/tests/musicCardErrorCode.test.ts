import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { db } from "@/db";
import { people } from "@/db/schema";
import { eq } from "drizzle-orm";
import { runGenerateMusic } from "@/lib/music/tool";
import { getMusicJobFor } from "@/lib/music/jobs";
import { musicForOutcomes } from "@/lib/composer";
import { resetDb } from "./reset-db";
import { installFakeMusicStack, musicState, waitForMusic, LYRICS } from "./musicFixture";
import { TestClient } from "./client";

let fake: ReturnType<typeof installFakeMusicStack>;
beforeEach(() => { resetDb(); fake = installFakeMusicStack(); });
afterEach(() => { fake.restore(); });

describe("song card error code", () => {
  test("a failed song's card carries the stable error_code beside the plain line, and a good card has none", async () => {
    const client = new TestClient();
    await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const actor = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
    fake.fail = { code: "duration_too_long", error: "That is longer than the engine can make." };
    const outcome = await runGenerateMusic({ state: musicState(actor), args: { description: "an original folk song", lyrics: LYRICS, title: "Pancakes" }, callId: "code", spoken: false });
    const id = musicForOutcomes([outcome])!.id;
    await waitForMusic(() => getMusicJobFor(actor, id)?.state === "failed");
    const card = await (await client.get(`/api/music/jobs/${id}`)).json() as { error_code: string | null; error_line: string | null };
    expect(card.error_code).toBe(getMusicJobFor(actor, id)!.errorCode ?? "missing");
    expect(card.error_code).toBeTruthy();
    expect(card.error_line).toBeTruthy();
    fake.fail = null;
    const good = runGenerateMusic({ state: musicState(actor), args: { description: "another folk song", lyrics: LYRICS, title: "Waffles" }, callId: "ok", spoken: false });
    const goodId = musicForOutcomes([await good])!.id;
    await waitForMusic(() => getMusicJobFor(actor, goodId)?.state === "done");
    const done = await (await client.get(`/api/music/jobs/${goodId}`)).json() as { error_code: string | null };
    expect(done.error_code).toBeNull();
  });
});
