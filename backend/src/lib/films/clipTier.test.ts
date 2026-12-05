import { describe, expect, test } from "bun:test";
import { filmClipCeiling, filmClipQuality, filmClipTier } from "./clipTier";
import { jobTier } from "@/lib/tiers";
import { clipRequestFor } from "@/lib/videos/doorClip";
import { spanLongLines } from "./spanLines";
import { chooseVideoQuality, videoSizeFor } from "@/lib/videos/quality";
import { readyVideoStatusForTests } from "@/lib/videos/ready";

describe("film clip tier", () => {
  test("every level but Reduced asks for the better (Boost) level, and Reduced stays Quick", () => {
    for (const level of ["standard", "boost", "max"] as const) expect(filmClipQuality(level)).toBe("detailed");
    expect(filmClipQuality("reduced")).toBe("quick");
  });
  test("the film ceiling is Boost's 5 s, so a 25 word line (10 s) is spread over shots no longer than 5 s", () => {
    expect(filmClipCeiling("standard")).toBe(5);
    const line = "Today I want to explain how a small daily habit can make your mornings calmer, and then show you three easy steps you can start tomorrow.";
    const shots = spanLongLines([{ id: "shot-1", seconds: 10, line }], filmClipCeiling("standard"));
    expect(shots.length).toBeGreaterThanOrEqual(2);
    expect(shots.every((s) => s.seconds <= 5)).toBe(true);
  });
  test("a film clip of 8 s asked at the film level stays Boost: the seconds are capped to 5, the size is not dropped to Standard", () => {
    const engine = readyVideoStatusForTests({ ltx25: "ready" });
    const choice = chooseVideoQuality({ requested: filmClipQuality("standard"), seconds: 8, engine, adultLane: true });
    expect(choice).toMatchObject({ quality: "detailed", maker: "ltx25", seconds: 5, shortened: true });
    expect(Number(videoSizeFor(choice!.maker, choice!.quality, false, engine).split("x")[0])).toBeGreaterThanOrEqual(768);
    // what the old film path did: no level asked, so a length past 5 s dropped to Standard
    expect(chooseVideoQuality({ seconds: 8, engine, household: "detailed", adultLane: true })).toMatchObject({ quality: "quick" });
  });
  test("a film clip names the Boost tier, because quality alone leaves the job at Standard (512x256) and the generic door sends level standard", () => {
    expect(filmClipTier("standard")).toBe("boost");
    expect(filmClipTier("reduced")).toBeUndefined();
    expect(jobTier("video", undefined, "detailed")).toBe("standard"); // what the film did before: quality without a tier
    expect(jobTier("video", filmClipTier("standard"), "detailed")).toBe("boost");
    const request = clipRequestFor({ prompt: "x", audience: "adult", size: "768x448", seconds: 5, tier: "boost", film_shot: { look: "a" } } as never) as unknown as { level: string };
    expect(request.level).toBe("boost");
  });
});
