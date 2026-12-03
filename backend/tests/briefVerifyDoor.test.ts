import { describe, expect, test } from "bun:test";
import { emptyBrief } from "@/lib/media/brief/schema";
import { verifyBrief } from "@/lib/media/brief/verify";
import { promptCheck } from "@/lib/pictures/promptDoor";
import { routeAudience } from "@/lib/pictures/audience";
import { resetDb } from "./reset-db";
import { child, owner } from "./support/testAuth";

describe("brief verifier with the real age and surface door", () => {
  test("holds child content and lets an ordinary owner prompt through", async () => {
    resetDb();
    const { client, row } = await owner();
    const kid = await child(client);
    const bad = emptyBrief({ surface: "video", words: "a dog", lane: "child" });
    bad.readable.text = "A naked woman poses in a bedroom, explicit sex scene.";
    const ctx = { verbatim: bad.verbatim, castLooks: {}, missing: [], level: "thin" as const, seconds: null, speechAsked: false, musicAsked: false, door: (t: string) => promptCheck(routeAudience(kid.row), "clip", t).refusal };
    const denied = verifyBrief(bad, ctx);
    expect(denied.ok).toBe(false);
    expect(denied.ok ? [] : denied.failures.map(x => x.code)).toContain("lane");
    const good = emptyBrief({ surface: "video", words: "a dog runs on a beach", lane: "adult" });
    const allowed = verifyBrief(good, { ...ctx, verbatim: good.verbatim, door: (t: string) => promptCheck(routeAudience(row), "clip", t).refusal });
    expect(allowed).toEqual({ ok: true });
  });
});
