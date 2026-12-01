import { describe, expect, test } from "bun:test";
import { featureOfPath, withStackFeature } from "@/lib/stack/feature";
import { withStackCaller } from "@/lib/stack/caller";

describe("ACTIVITY-02 Stack feature header", () => {
  test("a path names its feature, and nothing else is guessed", () => {
    expect(featureOfPath("/api/plugins/podcasts/shows")).toBe("Podcasts");
    expect(featureOfPath("/api/films")).toBe("Films");
    expect(featureOfPath("/api/filmsx")).toBeNull();
    expect(featureOfPath("/api/settings")).toBeNull();
  });
  test("the header rides with the caller header only inside a feature", () => {
    expect(withStackCaller({}, {}).get("x-maipai-feature")).toBeNull();
    expect(withStackFeature("Podcasts", () => withStackCaller({}, {}).get("x-maipai-feature"))).toBe("Podcasts");
  });
});
