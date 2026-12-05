import { describe, expect, test } from "bun:test";
import { filmClipCeiling, filmFallbackNote, filmClipQuality, filmClipTier, makeFilmClipWithFallback } from "./clipTier";
import { jobTier } from "@/lib/tiers";
import { clipRequestFor } from "@/lib/videos/doorClip";
import { spanLongLines } from "./spanLines";
import { chooseVideoQuality, videoSizeFor } from "@/lib/videos/quality";
import { readyVideoStatusForTests } from "@/lib/videos/ready";

describe("film clip tier", () => {
  test("Max refused for capacity retries at Boost and records the admitted tier", async () => {
    const tried: string[] = [];
    const result = await makeFilmClipWithFallback({ householdLevel: "max", holdsMax: true, refusalCode: (error) => (error as Error & { code?: string }).code ?? null, make: async (tier) => { tried.push(tier); if (tier === "max") throw Object.assign(new Error("full"), { code: "never_fits" }); return "clip"; } });
    expect(tried).toEqual(["max", "boost"]);
    expect(result).toMatchObject({ value: "clip", tier: "boost", fellBack: true });
    expect(filmFallbackNote("768x448")).toBe("Made at 768x448; the Better level was not available right now.");
  });
  test("Max admitted immediately has no fallback note", async () => {
    const result = await makeFilmClipWithFallback({ householdLevel: "max", holdsMax: true, refusalCode: () => null, make: async (tier) => tier });
    expect(result).toMatchObject({ tier: "max", fellBack: false });
  });
  test("Standard household never tries Max", async () => {
    const tried: string[] = [];
    await makeFilmClipWithFallback({ householdLevel: "standard", holdsMax: true, refusalCode: () => null, make: async (tier) => { tried.push(tier); return tier; } });
    expect(tried).toEqual(["boost"]);
  });
  test("policy refusals are never retried", async () => {
    const tried: string[] = [];
    await expect(makeFilmClipWithFallback({ householdLevel: "max", holdsMax: true, refusalCode: (error) => (error as Error & { code?: string }).code ?? null, make: async (tier) => { tried.push(tier); throw Object.assign(new Error("policy"), { code: "policy" }); } })).rejects.toThrow("policy");
    expect(tried).toEqual(["max"]);
  });
  test("a full waiting line is not a clip capacity refusal", async () => {
    const tried: string[] = [];
    await expect(makeFilmClipWithFallback({ householdLevel: "max", holdsMax: true, refusalCode: (error) => (error as Error & { code?: string }).code ?? null, make: async (tier) => { tried.push(tier); throw Object.assign(new Error("queue full"), { code: "queue_full" }); } })).rejects.toThrow("queue full");
    expect(tried).toEqual(["max"]);
  });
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
