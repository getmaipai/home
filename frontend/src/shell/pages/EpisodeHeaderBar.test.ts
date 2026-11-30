import { expect, test } from "bun:test";
import { scanWord } from "./EpisodeHeaderBar";

test("the scan badge is one word for each step and nothing when no scan runs", () => {
  expect(scanWord("downloading", "Downloading 40%")).toBe("Downloading");
  expect(scanWord("listening", "Listening for ads")).toBe("Transcribing");
  expect(scanWord("finding", "Finding ads")).toBe("Cleaning");
  expect(scanWord("waiting", undefined)).toBe("Starting");
  expect(scanWord("ready", undefined)).toBeNull();
});
