import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { PageNodeSchema } from "@/kit/schema/types";

const load = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8")) as { body: Array<Record<string, unknown>> };

test("the Video Studio page is one workspace and passes the schema", () => {
  const page = load("../packages/video/pages/studio.json");
  expect(PageNodeSchema.safeParse(page).success).toBe(true);
  const studio = page.body.find((n) => n.type === "studio");
  expect(studio?.layout).toBe("workspace");
  expect(studio?.on_back).toEqual({ navigate: { to: "/apps/video/clips" } });
  const header = page.body.find((n) => n.type === "creation_header");
  expect(header?.variant).toBe("byline");
  expect(header?.share_change).toBeTruthy();
});

test("the Image Edit page uses the workspace layout and passes the schema", () => {
  const page = load("../packages/image/pages/studio.json");
  expect(PageNodeSchema.safeParse(page).success).toBe(true);
  expect(page.body.find((n) => n.type === "image_editor")?.layout).toBe("workspace");
});

// The hub validates every page against the UI JSON schema when it loads an app; a field the pinned spec does not list makes the whole app refuse.
import { appLoadProblems } from "@/lib/apps";
for (const id of ["video", "image"]) {
  test(`the ${id} app loads: every page passes the hub's UI schema`, () => {
    expect(appLoadProblems(id) ?? []).toEqual([]);
  });
}
