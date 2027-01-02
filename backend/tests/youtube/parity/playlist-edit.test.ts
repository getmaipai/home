import { beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { checkAppPackage } from "@maipai/spec/ui/app-check.js";
import { PackageManifest } from "@maipai/spec/gen/ts/manifest.js";
import { resolve } from "node:path";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { mediaCollections } from "@/db/schema";
import { resetDb } from "../../reset-db";
import { household, VIDEO } from "../fixture";
import { setHouseholdSettingValue } from "@/lib/settings";

beforeEach(() => { resetDb(); setHouseholdSettingValue("youtube.enabled", true); });

test("playlist can be named, described, edited, have an unsaved video removed, and be deleted", async () => {
  const { owner, adult, ownerRow } = await household();
  const made = await owner.post("/api/plugins/video/playlists/new", { title: "Road trip", description: "Songs for the drive" });
  expect(made.status).toBe(200);
  const { id } = await made.json() as { id: string };
  let row = db.select().from(mediaCollections).where(eq(mediaCollections.id, id)).get();
  expect(row).toMatchObject({ title: "Road trip", description: "Songs for the drive" });
  // A canonical YouTube id that has never been saved locally can still be removed by its playlist owner.
  const saved = await owner.post("/api/plugins/video/playlists/save", { playlist_id: id, media_id: `media-${VIDEO}` });
  expect(saved.status).toBe(404);
  const { addItem } = await import("@/lib/media/collections");
  const { collectionFromRow } = await import("@/lib/media/model");
  addItem(collectionFromRow(row!), `media-${VIDEO}`);
  expect((await owner.post("/api/plugins/video/playlists/remove", { playlist_id: id, media_id: `media-${VIDEO}` })).status).toBe(200);
  row = db.select().from(mediaCollections).where(eq(mediaCollections.id, id)).get();
  expect(JSON.parse(row!.items)).toHaveLength(0);
  expect((await owner.post("/api/plugins/video/playlists/rename", { playlist_id: id, title: "New trip", description: "Updated notes" })).status).toBe(200);
  expect(db.select().from(mediaCollections).where(eq(mediaCollections.id, id)).get()).toMatchObject({ title: "New trip", description: "Updated notes" });
  expect((await adult.client.post("/api/plugins/video/playlists/rename", { playlist_id: id, title: "Someone else's" })).status).toBe(404);
  expect((await adult.client.post("/api/plugins/video/playlists/remove", { playlist_id: id, media_id: `media-${VIDEO}` })).status).toBe(404);
  expect((await adult.client.post("/api/plugins/video/playlists/delete", { playlist_id: id })).status).toBe(404);
  expect((await owner.post("/api/plugins/video/playlists/delete", { playlist_id: id })).status).toBe(200);
  expect(db.select().from(mediaCollections).where(eq(mediaCollections.id, id)).get()?.deletedAt).not.toBeNull();
  expect(ownerRow().id).toBeTruthy();
});

test("playlist pages offer create, edit, delete, and remove actions", () => {
  const root = resolve(import.meta.dir, "../../../packages/video/pages");
  const pages = ["youtube-playlists", "youtube-playlist", "playlists", "playlist", "playlist-edit"].map((name) => JSON.parse(readFileSync(resolve(root, `${name}.json`), "utf8")));
  const packageRoot = resolve(import.meta.dir, "../../../packages/video");
  const read = (file: string) => JSON.parse(readFileSync(resolve(packageRoot, file), "utf8"));
  const manifest = PackageManifest.parse(read("manifest.json"));
  expect(checkAppPackage("video", manifest.contributes, (module) => read(`pages/${module}.json`), manifest.min_role)).toEqual([]);
  const text = JSON.stringify(pages);
  for (const action of ["/api/plugins/video/playlists/new", "/api/plugins/video/playlists/rename", "/api/plugins/video/playlists/delete", "/api/plugins/video/playlists/remove"]) expect(text).toContain(action);
  expect(text).toContain("description");
  expect(text).toContain("prompt_bar");
});
