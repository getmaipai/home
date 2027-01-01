import { describe, expect, test } from "bun:test";
import { LiveServiceRequestBlocked } from "../preload";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

describe("offline video service guard", () => {
  test("blocks a request before it can leave the test process", async () => {
    await expect(fetch("https://www.youtube.com/watch?v=abcdefghijk")).rejects.toBeInstanceOf(LiveServiceRequestBlocked);
  });
  test("the source lint rejects a live host call in a temporary fixture", () => {
    const dir = mkdtempSync(join(tmpdir(), "youtube-lint-"));
    const file = join(dir, "bad.test.ts");
    try {
      writeFileSync(file, 'fetch("https://www.youtube.com/watch?v=abcdefghijk");\n');
      const result = spawnSync("bash", ["../../../scripts/lint-no-live-video-requests.sh", file], { cwd: import.meta.dir, encoding: "utf8" });
      expect(result.status).toBe(1);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
