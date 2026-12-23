import { beforeEach, describe, expect, test } from "bun:test";
import { __resetDigestForTests, digestFor, markMentioned, pickOneFact } from "@/lib/sceneDigest";
import type { SeenObject } from "@/lib/robotVision";

const obj = (label: string, extra: Partial<SeenObject> = {}): SeenObject => ({ label, count: 1, uncertain: false, lastSeen: 0, ...extra });
const room = [obj("person"), obj("chair"), obj("guitar", { count: 2 })];
beforeEach(() => __resetDigestForTests());

describe("DETAIL-06 the scene digest", () => {
  test("one new thing, once", () => {
    let t = 1_000_000;
    // the first look is a baseline: nothing in a room you just woke up in is news
    expect(pickOneFact(digestFor("d", "p|c", room, t))).toBeNull();
    // the same scene five times offers nothing
    for (let i = 0; i < 5; i++) expect(pickOneFact(digestFor("d", "p|c", room, (t += 5_000)))).toBeNull();
    // a mug appears: changed, offered, and once said it is not offered again
    const withMug = [...room, obj("mug", { colour: "blue" })];
    const mug = pickOneFact(digestFor("d", "p|c", withMug, (t += 5_000)));
    expect(mug?.phrase).toBe("a blue mug");
    markMentioned("d", "p|c", mug!.id);
    expect(pickOneFact(digestFor("d", "p|c", withMug, (t += 5_000)))).toBeNull();
    // another person with the same robot has not heard it yet
    expect(pickOneFact(digestFor("d", "other|c", withMug, (t += 1_000)))?.phrase).toBe("a blue mug");
  });
  test("a change goes stale, a guess is never offered, and a thing that leaves and returns is new again", () => {
    let t = 2_000_000;
    digestFor("d", "p|c", room, t);
    const guess = [...room, obj("mug", { uncertain: true })];
    expect(pickOneFact(digestFor("d", "p|c", guess, (t += 1_000)))).toBeNull();
    const sure = [...room, obj("lamp")];
    expect(digestFor("d", "p|c", sure, (t += 1_000)).find((i) => i.id === "obj:lamp")?.changed).toBe(true);
    expect(digestFor("d", "p|c", sure, (t += 100_000)).find((i) => i.id === "obj:lamp")?.changed).toBe(false);
    digestFor("d", "p|c", room, (t += 1_000));
    expect(digestFor("d", "p|c", sure, (t += 1_000)).find((i) => i.id === "obj:lamp")?.changed).toBe(true);
  });
  test("people are never items", () => {
    digestFor("d", "p|c", [], 3_000_000);
    expect(digestFor("d", "p|c", [obj("person", { count: 2 })], 3_001_000)).toEqual([]);
  });
});
