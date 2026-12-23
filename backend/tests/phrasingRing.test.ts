import { beforeEach, describe, expect, test } from "bun:test";
import { __resetRingForTests, avoidNote, collision, entryFor, noteSaid, openerOf, ringFor, sameBuild, signatureTerms, skeletonOf, skeletonOverlap } from "@/lib/phrasingRing";
import { resetDb } from "./reset-db";

const A = "I see you there in glasses and a hoodie sitting in that gaming chair in a room with yellow walls with guitars hanging behind you";
const B = "I see you there in a beanie and a jacket sitting in that office chair in a room with green walls with posters hanging behind you";

beforeEach(() => { resetDb(); __resetRingForTests(); });

describe("DETAIL-03 the phrasing ring", () => {
  test("same build is caught", () => {
    expect(skeletonOverlap(skeletonOf(A), skeletonOf(B))).toBeGreaterThanOrEqual(0.6);
    expect(sameBuild(A, B)).toBe(true);
    expect(skeletonOverlap(skeletonOf("Yep, I see you."), skeletonOf(A))).toBeLessThan(0.3);
    expect(skeletonOverlap(skeletonOf("Yep, I see you."), skeletonOf(B))).toBeLessThan(0.3);
  });
  test("a different build with the same words is not flagged", () => {
    expect(sameBuild("Still do. Nice hoodie, by the way.", "Right here, as always.")).toBe(false);
  });
  test("the avoid note names openers only, newest first, at most four", () => {
    const ring = ["Well sugar you look tired", "Mm hm I see you", "Right here as always", "Yep still here", "Hey there you"].map((t) => entryFor(t));
    const note = avoidNote(ring)!;
    expect(note).toContain("well sugar you look");
    expect(note.match(/"/g)!.length).toBe(8);   // four quoted openers
    expect(note).not.toContain("tired");         // never a whole reply
    expect(avoidNote([])).toBeNull();
  });
  test("cross path: a proactive line's opener reaches the reply ring", () => {
    noteSaid("p1", "c1", "Well, sugar, the oven is still on.", "proactive");
    const ring = ringFor("p1", "c1");
    expect(avoidNote(ring)).toContain("well sugar the oven");
    expect(collision("Well, sugar, the oven light stays on.", ring)).toBe("opener");
    expect(ringFor("p1", "other-companion")).toEqual([]);   // keyed by companion
    expect(ringFor("p2", "c1")).toEqual([]);                // and by person
  });
  test("signature terms count whole words only", () => {
    expect(signatureTerms("Well, sugar, you've eaten?", ["sugar", "sweetie"])).toEqual(["sugar"]);
    expect(signatureTerms("Sugary snacks again", ["sugar"])).toEqual([]);
    expect(openerOf("  Hello, THERE my friend and more ")).toBe("hello there my friend");
  });
});
