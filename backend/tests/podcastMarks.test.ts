// AD-MARK-01: the status marks on an episode row.
import { expect, test } from "bun:test";
import { adStateOf, episodeMarks, type EpisodeAdInfo } from "@/lib/media/podcastAdStats";
import type { PersonRow } from "@/types";

const person = { id: "p", locale: "en-US" } as unknown as PersonRow;
const info = (found: number, willSkip: number, skipped = 0, count = 2): EpisodeAdInfo => ({ found_seconds: found, found_count: found ? count : 0, will_skip_seconds: willSkip, skipped_seconds: skipped, can_play_clean: found > 0 && willSkip < found });

test("an episode's ad state follows the plan, the preparation and this person's settings", () => {
  expect(adStateOf("not_processed", info(0, 0), false)).toBe("not_scanned");
  expect(adStateOf("not_processed", info(0, 0), true)).toBe("scanning");
  expect(adStateOf("processing", info(0, 0), false)).toBe("scanning");
  expect(adStateOf("ready", info(0, 0), false)).toBe("clean");
  expect(adStateOf("ready", info(120, 0), false)).toBe("found");
  expect(adStateOf("ready", info(120, 120), false)).toBe("stripped");
  expect(adStateOf("ready", info(120, 0, 60), false)).toBe("stripped");
});

test("marks: the ad mark is always there, played and saved only when they apply, the count rides on found and stripped", () => {
  expect(episodeMarks(person, { played: false, saved: false }, { state: "not_scanned", count: 0 }).map((m) => m.id)).toEqual(["ads"]);
  const all = episodeMarks(person, { played: true, saved: true }, { state: "stripped", count: 3 });
  expect(all.map((m) => m.id)).toEqual(["played", "ads"]);
  expect(all[1]).toMatchObject({ icon: "broom", tone: "ok", badge: 3 });
  expect(episodeMarks(person, { played: false, saved: true }, { state: "not_scanned", count: 0 }).map((m) => m.id)).toEqual(["saved", "ads"]);
  expect(episodeMarks(person, { played: false, saved: false }, { state: "found", count: 2 })[0]).toMatchObject({ icon: "broom", tone: "warn", badge: 2 });
  expect(episodeMarks(person, { played: false, saved: false }, { state: "scanning", count: 0 })[0]).toMatchObject({ busy: true });
  expect(episodeMarks(person, { played: false, saved: false }, null)).toEqual([]);
});
