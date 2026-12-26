import { describe, expect, test } from "bun:test";
import { loadTopics, listHits, normalizeTokens, specDiscretionPath } from "./topics";

describe("specDiscretionPath", () => {
  test("finds an existing topics.json and names the file when none exists", () => {
    const found = specDiscretionPath("topics.json");
    expect(found.endsWith("/discretion/topics.json")).toBe(true);
    expect(() => specDiscretionPath("missing-file-xyz.json")).toThrow(/missing-file-xyz\.json/);
  });
});

describe("loadTopics", () => {
  test("ships 55 topics with unique ids", () => {
    const topics = loadTopics();
    expect(topics.length).toBe(55);
    const ids = new Set(topics.map((t) => t.id));
    expect(ids.size).toBe(55);
  });

  test("extra topics are appended after shipped ones", () => {
    const extra = [{ id: "extra-topic", name: "Extra", description: "d", examples: [], near_misses: [], default: "judge" as const, applies_to: [], sources: [], origin: "test" }];
    const topics = loadTopics(extra);
    expect(topics.length).toBe(56);
    expect(topics[topics.length - 1]?.id).toBe("extra-topic");
  });
});

describe("normalizeTokens", () => {
  test("drops short tokens and stop words", () => {
    expect(normalizeTokens("The Wi-Fi password is here")).toEqual(["password", "here"]);
  });
});

describe("listHits", () => {
  test("a shipped sexual-content example hits with source screen", () => {
    const topics = loadTopics();
    const hits = listHits("Oliver was watching adult videos on his laptop", "screen", topics);
    expect(hits.some((t) => t.id === "sexual-content")).toBe(true);
  });

  test("the same sentence does not hit when the source is not in the topic sources", () => {
    const topics = loadTopics();
    const hits = listHits("Oliver was watching adult videos on his laptop", "digest", topics);
    expect(hits.some((t) => t.id === "sexual-content")).toBe(false);
  });

  test("What are you playing? has no hits", () => {
    expect(listHits("What are you playing?", "screen", loadTopics())).toEqual([]);
  });
});
