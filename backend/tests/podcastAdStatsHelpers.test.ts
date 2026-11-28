// AD-STATS-01 helpers: which ranges count as ads, how lengths are worded, what an episode row reports. Pure functions over plans and numbers.
import { beforeEach, describe, expect, test } from "bun:test";
import { adLineFor, clockLength, episodeAdInfo, isAcceptedAdRange, plainLength, type PlanLike } from "@/lib/media/podcastAdStats";
import { resetDb } from "./reset-db";
import type { PersonRow } from "@/types";

beforeEach(() => resetDb());

const person = { id: "person-sage" } as never as PersonRow;

describe("isAcceptedAdRange", () => {
  test("accepts the kinds a listener thinks of as ads", () => {
    expect(isAcceptedAdRange({ kind: "ad", status: "ready" })).toBe(true);
    expect(isAcceptedAdRange({ kind: "sponsor", status: "ready" })).toBe(true);
    expect(isAcceptedAdRange({ kind: "bumper", status: "ready" })).toBe(true);
  });

  test("rejects held or rejected status and non-ad kinds", () => {
    expect(isAcceptedAdRange({ kind: "ad", status: "held" })).toBe(false);
    expect(isAcceptedAdRange({ kind: "sponsor", status: "rejected" })).toBe(false);
    expect(isAcceptedAdRange({ kind: "intro", status: "ready" })).toBe(false);
    expect(isAcceptedAdRange({ kind: "music", status: "ready" })).toBe(false);
    expect(isAcceptedAdRange({})).toBe(false);
  });
});

describe("plainLength and clockLength", () => {
  test("plainLength spells lengths in words", () => {
    expect(plainLength(59)).toBe("59 sec");
    expect(plainLength(372)).toBe("6 min");
    expect(plainLength(3600)).toBe("1 hr");
    expect(plainLength(3840)).toBe("1 hr 4 min");
  });

  test("clockLength reads like a player clock", () => {
    expect(clockLength(59)).toBe("0:59");
    expect(clockLength(372)).toBe("6:12");
    expect(clockLength(3600)).toBe("1:00:00");
    expect(clockLength(3849)).toBe("1:04:09");
  });
});

describe("episodeAdInfo", () => {
  const plan: PlanLike = {
    state: "ready",
    ranges: [
      { kind: "ad", startSec: 100, endSec: 280, status: "ready" },
      { kind: "sponsor", startSec: 500, endSec: 740, status: "ready" },
      { kind: "ad", startSec: 900, endSec: 1200, status: "held" },
    ],
  };

  test("sums only accepted ranges and offers a clean play", () => {
    const info = episodeAdInfo(plan, "person-sage", "media-ep1");
    expect(info.found_seconds).toBe(420);
    expect(info.will_skip_seconds).toBe(0);
    expect(info.skipped_seconds).toBe(0);
    expect(info.can_play_clean).toBe(true);
  });

  test("settings that skip every ad leave nothing to play clean", () => {
    const skipping: PlanLike = { state: "ready", ranges: [{ kind: "ad", startSec: 0, endSec: 420, status: "ready", mode: "skip" }] };
    const info = episodeAdInfo(skipping, "person-sage", "media-ep1");
    expect(info.found_seconds).toBe(420);
    expect(info.will_skip_seconds).toBe(420);
    expect(info.can_play_clean).toBe(false);
  });

  test("an unprocessed episode has no ads", () => {
    const info = episodeAdInfo({ state: "not_processed" }, "person-sage", "media-ep1");
    expect(info.found_seconds).toBe(0);
    expect(info.will_skip_seconds).toBe(0);
    expect(info.skipped_seconds).toBe(0);
    expect(info.can_play_clean).toBe(false);
  });
});

describe("adLineFor", () => {
  test("a 38 minute episode with 7 minutes of ads says so exactly", () => {
    const info = { found_seconds: 420, found_count: 2, will_skip_seconds: 0, skipped_seconds: 0, can_play_clean: true };
    const line = adLineFor(info, 38 * 60, person);
    expect(line).toContain("7");
    expect(line).toContain("ads");
    expect(line).toBe("38 min, 7 min of ads");
  });
});
