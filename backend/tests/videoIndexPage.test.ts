import { beforeEach, expect, test } from "bun:test";
import { owner } from "./support/testAuth";
import { resetDb } from "./reset-db";

beforeEach(() => resetDb());

test("the served Video index uses tight shelf corners and grids for short shelves", async () => {
  const { client } = await owner();
  const response = await client.get("/api/plugins/video/pages/index");
  expect(response.status).toBe(200);
  const page = (await response.json()) as { body: Array<Record<string, unknown>> };
  const shelves = page.body.filter((node) => node.type === "media_shelf");
  const billboard = page.body.find((node) => node.type === "billboard");

  expect(shelves.every((shelf) => shelf.card_radius !== "soft")).toBe(true);
  expect(shelves.length).toBeGreaterThan(0);
  expect(shelves.every((shelf) => shelf.title_position === "below")).toBe(true);
  expect(billboard?.size).toBe("cinema"); // fable-review.md 1.3
  for (const heading of ["Made at home", "Clips", "Watch again"]) {
    expect(shelves.find((shelf) => shelf.heading === heading)?.layout).toBe("grid");
  }
});

test("the source chip row is above the billboard", async () => {
  const { client } = await owner();
  const page = (await (await client.get("/api/plugins/video/pages/index")).json()) as { body: Array<Record<string, unknown>> };
  const chips = page.body.findIndex((node) => node.type === "picker" && node.state === "vsource");
  const billboard = page.body.findIndex((node) => node.type === "billboard");
  expect(chips).toBeGreaterThanOrEqual(0);
  expect(chips).toBeLessThan(billboard);
});
