// YTPORT-19: podcasts plug into the same download hours and failure store as videos.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

test("the podcast auto-save lane asks the shared download hours and keeps its failure there", () => {
  const source = readFileSync(resolve(import.meta.dir, "../../../src/lib/media/podcasts.ts"), "utf8");
  expect(source).toContain('from "./downloads"');
  expect(source).toContain('setDownloadFailure("podcast"');
});
