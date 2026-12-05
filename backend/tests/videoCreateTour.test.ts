import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { Tour } from "@maipai/spec/gen/ts/tour.js";

const packageRoot = resolve(import.meta.dir, "../packages/video");
const manifest = JSON.parse(readFileSync(resolve(packageRoot, "manifest.json"), "utf8")) as {
  contributes: { tours: unknown[] };
};

describe("Video Create tour", () => {
  test("parses against the pinned tour schema and references packaged media", () => {
    const tour = manifest.contributes.tours.find((item) => (item as { id?: string }).id === "tour.video.create");
    expect(tour).toBeDefined();
    const parsed = Tour.parse(tour);

    for (const step of parsed.steps) {
      if (!step.media) continue;
      expect(step.media.src).toMatch(/^\/api\/plugins\/video\/assets\/showcase\/.+\.mp4$/);
      expect(step.media.poster).toMatch(/^\/api\/plugins\/video\/assets\/showcase\/.+\.jpg$/);
      expect(existsSync(resolve(packageRoot, step.media.src.replace("/api/plugins/video/assets/", "assets/")))).toBe(true);
      expect(existsSync(resolve(packageRoot, step.media.poster.replace("/api/plugins/video/assets/", "assets/")))).toBe(true);
      expect(step.media.alt.trim()).not.toBe("");
    }
    expect(parsed.steps.map((step) => step.try_it?.state)).toEqual([
      { prompt: "a calm lake at sunrise" },
      { look: "film" },
    ]);
  });
});
