import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { PageNodeSchema } from "@/kit/schema/types";

describe("Studio planned clips page", () => {
  test("the page schema accepts a bound list of planned clips with a Make action", () => {
    const page = JSON.parse(readFileSync("packages/video/pages/studio.json", "utf8"));
    expect(PageNodeSchema.safeParse(page).success).toBe(true);
    const text = JSON.stringify(page);
    expect(text).toContain("studio-planned");
    expect(text).toContain("/api/plugins/video/actions/make-planned");
    expect(text).toContain("{prompt}");
    expect(text).toContain("{seconds}");
  });
});
