import { beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { mediaCollections } from "@/db/schema";
import { addItem } from "@/lib/media/collections";
import { resetDb } from "../reset-db";
import { household, savedVideo } from "./fixture";
import { setHouseholdSettingValue } from "@/lib/settings";

beforeEach(() => { resetDb(); setHouseholdSettingValue("youtube.enabled", true); });
test("create, edit, remove and delete a playlist through its routes; child receives no gated item", async () => {
  const { owner, child, ownerRow } = await household();
  const first = await savedVideo(owner, ownerRow().id); const second = await savedVideo(owner, ownerRow().id);
  const made = await owner.post("/api/plugins/video/playlists/new", { title: "Road trip" }); expect(made.status).toBe(200);
  const { id } = await made.json() as { id: string };
  for (const media_id of [first.id, second.id]) await owner.post("/api/plugins/video/playlists/save", { playlist_id: id, media_id });
  expect((await owner.post("/api/plugins/video/playlists/rename", { playlist_id:id,title:"Trip" })).status).toBe(200);
  expect(db.select().from(mediaCollections).where(eq(mediaCollections.id,id)).get()).toMatchObject({title:"Trip"});
  expect((await owner.post("/api/plugins/video/playlists/remove",{playlist_id:id,media_id:first.id})).status).toBe(200);
  expect((await owner.post("/api/plugins/video/playlists/delete",{playlist_id:id})).status).toBe(200);
  expect(db.select().from(mediaCollections).where(eq(mediaCollections.id,id)).get()?.deletedAt).not.toBeNull();
  const denied = await child.client.post("/api/plugins/video/playlists/remove",{playlist_id:id,media_id:second.id}); expect(denied.status).toBe(404);
});
