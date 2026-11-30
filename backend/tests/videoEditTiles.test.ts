import { afterEach, beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { __resetPackageCachesForTests } from "@/lib/plugins";
import { owner } from "./support/testAuth";
import { resetDb } from "./reset-db";

beforeEach(() => resetDb());
afterEach(() => __resetPackageCachesForTests());

test("Edit is a grid of tool tiles with a picture, a name and one line, each opening its tool page", async () => {
  const { client } = await owner();
  const res = await client.post("/api/plugins/video/data/recipes", { scope: "edit-tools" });
  expect(res.status).toBe(200);
  const rows = await res.json() as Array<{ id: string; title: string; subtitle: string; thumbnail: string }>;
  expect(rows.map((row) => row.id)).toEqual(["studio", "swap", "voiceover", "captions", "talking-avatar"]);
  for (const row of rows) { expect(row.title.length).toBeGreaterThan(2); expect(row.subtitle.length).toBeGreaterThan(8); expect(row.thumbnail).toStartWith("/api/plugins/video/assets/"); expect(row.thumbnail).toEndWith(".jpg"); }
  const page = JSON.parse(readFileSync(new URL("../packages/video/pages/edit.json", import.meta.url), "utf8")) as { body: Array<Record<string, any>> };
  const shelf = page.body.find((node) => node.type === "media_shelf")!;
  expect(shelf).toMatchObject({ bind: { source: "package", path: "recipes", params: { scope: "edit-tools" } }, layout: "grid", aspect: "wide", media_loop: true, item_loop_field: "loop", on_select: { navigate: { to: "/apps/video/{id}" } } });
});
