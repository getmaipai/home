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
  expect(billboard?.size).toBe("banner"); // a full-height hero pushed every video off a phone screen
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

test("YouTube videos lead the Video page and search finds them", async () => {
  const { client } = await owner();
  const read = async (id: string) => ((await (await client.get(`/api/plugins/video/pages/${id}`)).json()) as { body: Array<Record<string, any>> }).body;
  const index = await read("index");
  const firstShelf = index.find((node) => node.type === "media_shelf");
  expect(firstShelf?.bind.params.scope).toBe("youtube-latest");
  expect(index.findIndex((node) => node === firstShelf)).toBeLessThan(index.findIndex((node) => node.type === "billboard"));
  expect((await read("search")).some((node) => node.bind?.params?.scope === "youtube-search")).toBe(true);
});
