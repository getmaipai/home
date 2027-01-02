import { beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { db } from "@/db";
import { attachments } from "@/db/schema";
import { imageAppData } from "@/lib/imageApp";
import { scanRoot } from "@/lib/media/scan";
import { buildMediaTree } from "./support/mediaTree";
import { owner } from "./support/testAuth";
import { resetDb } from "./reset-db";

beforeEach(() => resetDb());

const page = (app: string) => readFileSync(new URL(`../packages/${app}/pages/library.json`, import.meta.url), "utf8");

test("Image Library groups by day and Video Library does not (design review, 2027-01-02); rows still carry created_at except in a-z order", async () => {
  expect(page("image")).toContain('"group_by_field": "created_at"');
  expect(page("video")).not.toContain('"group_by_field": "created_at"');
  const { row, client } = await owner();
  db.insert(attachments).values({ id: "img-day", ownerPersonId: row.id, mediaType: "image/jpeg", size: 1, sha256: "img-day", storagePath: "x/img-day", provenance: "generated", createdAt: new Date().toISOString(), hlc: "h" } as never).run();
  const pictures = imageAppData(row, "library", {}) as Array<{ id: string; created_at?: string }>;
  expect(pictures.find((item) => item.id === "img-day")?.created_at).toMatch(/^\d{4}-\d\d-\d\dT/);
  const byNamePictures = imageAppData(row, "library", { sort: "name" }) as Array<{ created_at?: string }>;
  expect(byNamePictures.length).toBeGreaterThan(0);
  expect(byNamePictures.some((item) => item.created_at !== undefined)).toBe(false);
  expect(readFileSync(new URL("../packages/image/pages/index.json", import.meta.url), "utf8")).toContain('"group_by_field": "created_at"');
  const tree = buildMediaTree();
  const source = await client.post("/api/media/sources", { label: "videos", path: tree.videos, kinds: ["video"] });
  await scanRoot(((await source.json()) as { source: { id: string } }).source.id, { prober: null, pruneGraceMs: 0 });
  const newest = (await (await client.post("/api/plugins/video/data/library", { sort: "recents" })).json()) as Array<{ created_at?: string }>;
  expect(newest.length).toBeGreaterThan(0);
  expect(newest.every((item) => /^\d{4}-\d\d-\d\dT/.test(item.created_at ?? ""))).toBe(true);
  const byName = (await (await client.post("/api/plugins/video/data/library", { sort: "a-z" })).json()) as Array<{ created_at?: string }>;
  expect(byName.length).toBeGreaterThan(0);
  expect(byName.some((item) => item.created_at !== undefined)).toBe(false);
});
