import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const mainTsx = readFileSync(new URL("./main.tsx", import.meta.url), "utf8");
const offlineHtml = readFileSync(
  new URL("../public/offline.html", import.meta.url),
  "utf8"
);

describe("offline and boot copy", () => {
  test("main.tsx says restart MaiPai instead of restart the hub", () => {
    expect(mainTsx).not.toContain("restart the hub");
    expect(mainTsx).toContain("If it keeps happening, restart MaiPai.");
  });

  test("offline.html has no hub wording", () => {
    expect(offlineHtml).not.toMatch(/\bhub\b/i);
  });

  test("offline.html declares a light theme", () => {
    expect(offlineHtml).toContain("prefers-color-scheme: light");
  });
});
