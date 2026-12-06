import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { runGenerateMusic, prepareMusicEdit } from "@/lib/music/tool";
import { getMusicJobFor } from "@/lib/music/jobs";
import { musicForOutcomes } from "@/lib/composer";
import { resetDb } from "./reset-db";
import { installFakeMusicStack, musicState, waitForMusic, LYRICS } from "./musicFixture";
import { TestClient } from "./client";

let fake: ReturnType<typeof installFakeMusicStack>;
beforeEach(() => { resetDb(); fake = installFakeMusicStack(); });
afterEach(() => { fake.restore(); });

describe("restyle card line", () => {
  test("a restyle says it is the same song in a new sound; a remake says nothing of the kind", async () => {
    await new TestClient().post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const actor = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
    const outcome = await runGenerateMusic({ state: musicState(actor), args: { description: "an original folk song", lyrics: LYRICS, title: "Pancakes" }, callId: "rs", spoken: false });
    const id = musicForOutcomes([outcome])!.id;
    await waitForMusic(() => getMusicJobFor(actor, id)?.state === "done");
    const source = getMusicJobFor(actor, id)!;
    const limits = { min_seconds: 10, max_seconds: 240 };
    const restyle = prepareMusicEdit(source, { track: source.fileId!, change: "restyle", description: "soft jazz" } as never, limits);
    expect(restyle.ok && restyle.request.note).toBe("Restyled: same song, new sound.");
    const remake = prepareMusicEdit(source, { track: source.fileId!, change: "remake" } as never, limits);
    expect(remake.ok && remake.request.note).not.toBe("Restyled: same song, new sound.");
  });
});
