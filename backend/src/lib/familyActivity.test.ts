import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { __resetFamilyActivityForTests, familyActiveCount, noteVoiceActivity } from "@/lib/familyActivity";

describe("a heard voice counts as family use", () => {
  afterEach(() => { __resetFamilyActivityForTests(); delete process.env.MAIPAI_FAMILY_ACTIVITY; });

  test("speech claims the hub at once and lets go after the hold; more speech extends it", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "fam-")), "family-active.json");
    process.env.MAIPAI_FAMILY_ACTIVITY = file;
    noteVoiceActivity(60);
    expect(familyActiveCount()).toBe(1);
    expect(JSON.parse(readFileSync(file, "utf8")).active).toBe(1);
    await new Promise((r) => setTimeout(r, 40));
    noteVoiceActivity(60);
    expect(familyActiveCount()).toBe(1);
    await new Promise((r) => setTimeout(r, 40));
    expect(familyActiveCount()).toBe(1);
    await new Promise((r) => setTimeout(r, 60));
    expect(familyActiveCount()).toBe(0);
    expect(JSON.parse(readFileSync(file, "utf8")).active).toBe(0);
  });
});
