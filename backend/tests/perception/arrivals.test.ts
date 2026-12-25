import { beforeEach, describe, expect, test } from "bun:test";
import { __resetArrivalsForTests, markGreeted, noteFaces } from "@/lib/perception/arrivals";

const nova = { personId: "p-nova", name: "Nova" };
const H = 3600_000;

beforeEach(() => __resetArrivalsForTests());

describe("noteFaces", () => {
  test("one sighting gives nothing", () => {
    expect(noteFaces("d1", [nova], 1000)).toEqual([]);
  });
  test("two sightings inside 90 s give one arrival, a third gives none", () => {
    noteFaces("d1", [nova], 1000);
    expect(noteFaces("d1", [nova], 5000)).toEqual([nova]);
    expect(noteFaces("d1", [nova], 9000)).toEqual([]);
  });
  test("two sightings 91 s apart give nothing", () => {
    noteFaces("d1", [nova], 0);
    expect(noteFaces("d1", [nova], 91_000)).toEqual([]);
  });
  test("after markGreeted nothing for 90 minutes on any device", () => {
    markGreeted("p-nova", 0);
    noteFaces("d1", [nova], 1000);
    expect(noteFaces("d1", [nova], 2000)).toEqual([]);
    noteFaces("d2", [nova], H);
    expect(noteFaces("d2", [nova], H + 1000)).toEqual([]);
  });
  test("greeting works again after 90 minutes", () => {
    markGreeted("p-nova", 0);
    noteFaces("d1", [nova], 1.5 * H + 1000);
    expect(noteFaces("d1", [nova], 1.5 * H + 2000)).toEqual([nova]);
  });
  test("an arrival says how long the person was out of view before this stay", () => {
    noteFaces("d1", [nova], 1000);
    noteFaces("d1", [nova], 2000);
    noteFaces("d1", [nova], 600_000);
    expect(noteFaces("d1", [nova], 601_000)).toEqual([{ ...nova, awayMs: 598_000 }]);
  });
  test("two people arriving together are both returned", () => {
    const iris = { personId: "p-iris", name: "Iris" };
    noteFaces("d1", [nova, iris], 1000);
    expect(noteFaces("d1", [nova, iris], 2000)).toEqual([nova, iris]);
  });
  test("sightings are kept per device", () => {
    noteFaces("d1", [nova], 1000);
    expect(noteFaces("d2", [nova], 2000)).toEqual([]);
  });
});
