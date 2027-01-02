// "Made for you" shows the mixes and this person's own listening numbers; a child sees none of them.
import { beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { listeningStats, restingRows, unplayedRows } from "@/lib/media/musicMixes";
import { resetDb } from "../reset-db";
import { household } from "../fixtures/adultLock";

beforeEach(() => resetDb());

test("no plays, or a child, gives no numbers", async () => {
  const h = await household();
  expect(listeningStats(h.row("Marlow"))).toEqual([]);
  expect(listeningStats(h.row("Sprout"))).toEqual([]);
  for (const rows of [restingRows, unplayedRows]) {
    expect(rows(h.row("Marlow"))).toEqual([]);
    expect(rows(h.row("Sprout"))).toEqual([]);
  }
});

test("the page carries the mixes and the numbers instead of coming soon", () => {
  const page = readFileSync(resolve(import.meta.dir, "../../packages/audio/pages/made-for-you.json"), "utf8");
  for (const scope of ["made", "daylist", "replay", "most-played", "jump-back", "stats", "resting", "unplayed"]) expect(page).toContain(`"${scope}"`);
  expect(page).not.toContain("coming soon");
});
