import { describe, expect, test } from "bun:test";
import { timeLabel } from "./MusicStudioView";
import { compressBody, effectBody, eqBody, laneDownloadUrl, studioCompareTakes, nextVersionId, previousVersionId, studioLanes } from "./musicStudioFx";
import { defaultEffects, makeSelection } from "@maipai/ui/src/elements/track-studio";
import type { MusicCard } from "@/lib/musicApi";

const card = (patch: Partial<MusicCard>): MusicCard => ({ state: "done", title: "Pancakes", current_id: "a", versions: [{ id: "a", label: "Version 1", url: "/a.m4a" }], ...patch }) as MusicCard;
type Lane = { id: string; pieces: { ref: string; src: string; in_s: number; out_s: number }[] };

describe("studioCompareTakes (PAR10a)", () => {
  const withVersions = (current: string) => card({ current_id: current, versions: [{ id: "a", label: "Version 1", url: "/a.m4a", has_file: true }, { id: "b", label: "Volume changed", url: "/b.m4a", has_file: true }] });
  test("after an effect the earlier and the new version are the two takes; the first version has none", () => {
    const takes = studioCompareTakes(withVersions("b"));
    expect(takes?.a).toMatchObject({ id: "a", url: "/a.m4a" });
    expect(takes?.b).toMatchObject({ id: "b", url: "/b.m4a" });
    expect(studioCompareTakes(withVersions("a"))).toBeNull();
    expect(studioCompareTakes(card({}))).toBeNull();
  });
});

describe("laneDownloadUrl (K2-4)", () => {
  test("the full song lane and a stem lane give their own file; an unknown lane gives null", () => {
    const lanes = studioLanes(card({}), card({ versions: [{ id: "v", label: "Vocals", url: "/v.m4a" }] }), 60);
    expect(laneDownloadUrl(lanes, "music")).toBe("/a.m4a");
    expect(laneDownloadUrl(lanes, "stem-vocals")).toBe("/v.m4a");
    expect(laneDownloadUrl(lanes, "stem-drums")).toBeNull();
  });
});

describe("studioLanes", () => {
  test("the full song is the Music lane", () => {
    const lanes = studioLanes(card({}), undefined, 90) as Lane[];
    expect(lanes.map((l) => l.id)).toEqual(["music"]);
    expect(lanes[0]!.pieces[0]).toMatchObject({ ref: "a", src: "/a.m4a", in_s: 0, out_s: 90 });
  });
  test("a hub file gets its peaks route, so the browser never decodes it; a stem too", () => {
    const hub = (id: string) => `/api/music/jobs/j1/files/${id}`;
    const lanes = studioLanes(card({ versions: [{ id: "a", label: "Version 1", url: hub("a") }] }), card({ versions: [{ id: "v", label: "Vocals", url: hub("v") }] }), 60) as { pieces: { peaks_url?: string }[] }[];
    expect(lanes[0]!.pieces[0]!.peaks_url).toBe("/api/music/jobs/j1/files/a/peaks");
    expect(lanes[1]!.pieces[0]!.peaks_url).toBe("/api/music/jobs/j1/files/v/peaks");
    expect((studioLanes(card({}), undefined, 90) as { pieces: { peaks_url?: string }[] }[])[0]!.pieces[0]!.peaks_url).toBeUndefined();
  });
  test("the version on show is the card's current one", () => {
    const song = card({ current_id: "b", versions: [{ id: "a", label: "Version 1", url: "/a" }, { id: "b", label: "Version 2", url: "/b" }] });
    expect((studioLanes(song, undefined, 30) as Lane[])[0]!.pieces[0]!.src).toBe("/b");
  });
  test("a finished split adds one stem lane per stem, in the kit's ids", () => {
    const stems = card({ versions: [{ id: "v", label: "Vocals", url: "/v" }, { id: "d", label: "Drums", url: "/d" }, { id: "x", label: "Piano", url: "/x" }] });
    expect((studioLanes(card({}), stems, 60) as Lane[]).map((l) => l.id)).toEqual(["music", "stem-vocals", "stem-drums"]);
  });
  test("a split still being made adds nothing, and a song of unknown length has no lanes", () => {
    expect(studioLanes(card({}), card({ state: "running" }), 60).length).toBe(1);
    expect(studioLanes(card({}), undefined, 0)).toEqual([]);
  });
});

describe("effect requests", () => {
  const sel = makeSelection(10, 20, 100);
  test("a slider effect carries its amount, an effect on a selection carries the range", () => {
    expect(effectBody("gain", { amount: -6 }, sel)).toEqual({ change: "gain", amount: -6, from_s: 10, to_s: 20 });
    expect(effectBody("speed", {}, null)).toEqual({ change: "speed", amount: 1.25 });
    expect(effectBody("reverse", { amount: 9 }, null)).toEqual({ change: "reverse" });
    expect(effectBody("pan", { amount: 0.4 }, null)).toEqual({ change: "pan", amount: 0.4 });
    expect(effectBody("pan", {}, null)).toEqual({ change: "pan", amount: -0.5 });
    expect(effectBody("eq_preset", { preset: "bass_boost" }, null)).toEqual({ change: "eq", preset: "bass_boost" });
  });
  test("the EQ panel's six bands and the compressor panel's settings map to eq and compress", () => {
    const fx = { ...defaultEffects(), eq: [3, 0, 0, 0, -2, 0] };
    expect(eqBody(fx, null)).toEqual({ change: "eq", bands: [3, 0, 0, 0, -2, 0] });
    expect(compressBody({ ...fx, compressor: { threshold_db: -24, ratio: 4, attack_ms: 10, release_ms: 250, makeup_db: 3 } }, sel))
      .toEqual({ change: "compress", compressor: { threshold_db: -24, ratio: 4, attack_ms: 10, release_ms: 250, makeup_db: 3 }, from_s: 10, to_s: 20 });
  });
});

describe("Undo and Redo walk the versions", () => {
  const song = (current: string) => card({ current_id: current, versions: [{ id: "a", label: "1", url: "/a" }, { id: "b", label: "2", url: "/b" }, { id: "c", label: "3", url: "/c" }] });
  test("previous and next", () => {
    expect(previousVersionId(song("c"))).toBe("b"); expect(nextVersionId(song("c"))).toBeNull();
    expect(previousVersionId(song("a"))).toBeNull(); expect(nextVersionId(song("a"))).toBe("b");
    expect(previousVersionId(card({}))).toBeNull();
  });
});

test("timeLabel", () => { expect(timeLabel(125)).toBe("2:05"); });
