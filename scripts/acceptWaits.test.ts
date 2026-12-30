// A fixed wall-clock wait in an acceptance test passes on a quiet machine and fails under load (main went red on one, 2026-12-30). Wait for
// the event instead: poll until it happens, with a generous deadline. A long fixed wait is only for proving that nothing happens.
import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ACCEPT = join(import.meta.dir, "..", "backend", "tests", "accept");

/** The fixed waits of 10 seconds or more in a source text, in milliseconds. */
export function longWaits(source: string): number[] {
  return [...source.matchAll(/Bun\.sleep\(\s*([\d_]+(?:\s*\*\s*[\d_]+)*)\s*\)/g)]
    .map((m) => m[1]!.split("*").reduce((ms, n) => ms * Number(n.replaceAll("_", "").trim()), 1))
    .filter((ms) => ms >= 10_000);
}

// What was there when the rule came in. These numbers only go down.
const BASELINE: Record<string, number> = {
  "care_sensors.test.ts": 2,
  "face_persist.test.ts": 1,
  "media_dialogue.test.ts": 1,
  "notice_e2e.test.ts": 1,
  "offer_spoken.test.ts": 2,
  "pet_remark.test.ts": 2,
  "posture_care.test.ts": 4,
  "safety_sound.test.ts": 1,
  "sound_glance.test.ts": 2,
  "unnamed_face.test.ts": 1,
  "voiceFaceRig.ts": 1,
  "wake_face.test.ts": 3,
  "watch_me.test.ts": 1,
  "whats_playing.test.ts": 1,
};

test("finds long fixed waits, products included, and leaves polling alone", () => {
  expect(longWaits("await Bun.sleep(30_000); await Bun.sleep(4 * 60_000); while (x) await Bun.sleep(3000);")).toEqual([30_000, 240_000]);
});

test("no acceptance test gains a fixed wait of 10 seconds or more", () => {
  const added = readdirSync(ACCEPT).filter((f) => f.endsWith(".ts")).flatMap((f) => {
    const found = longWaits(readFileSync(join(ACCEPT, f), "utf8")).length;
    return found > (BASELINE[f] ?? 0) ? [`${f}: ${found} long fixed waits, ${BASELINE[f] ?? 0} allowed. Poll for the event with a deadline instead.`] : [];
  });
  expect(added).toEqual([]);
});
