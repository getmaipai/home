import { afterEach, beforeEach, expect, test } from "bun:test";
import { db } from "@/db";
import { attachments } from "@/db/schema";
import { appRouteAllowed } from "@/lib/apps";
import { imageAppData } from "@/lib/imageApp";
import { setFavoriteFile } from "@/lib/videos/favorites";
import { loadManifestOnly, __resetPackageCachesForTests } from "@/lib/plugins";
import { owner } from "./support/testAuth";
import { resetDb } from "./reset-db";

beforeEach(() => resetDb());
afterEach(() => __resetPackageCachesForTests());

const picture = (id: string, personId: string) => db.insert(attachments).values({ id, ownerPersonId: personId, mediaType: "image/jpeg", size: 1, sha256: id, storagePath: `x/${id}`, provenance: "generated", createdAt: new Date().toISOString(), hlc: "h" } as never).run();

test("Image Favorites lists only the pictures the person hearted, and the heart action is allowed on the image app", async () => {
  const { row } = await owner();
  picture("img-a", row.id);
  picture("img-b", row.id);
  const manifest = loadManifestOnly("image");
  expect(manifest.ok && (manifest.value.contributes as { data: Array<{ id: string }> }).data.some((item) => item.id === "favorites")).toBe(true);
  expect(appRouteAllowed(row, "image", "data", "favorites")).toBe(true);
  expect(appRouteAllowed(row, "image", "actions", "favorite")).toBe(true);
  expect(imageAppData(row, "favorites", {})).toEqual([]);
  setFavoriteFile(row, "img-b", true);
  const rows = imageAppData(row, "favorites", {}) as Array<{ id: string }>;
  expect(rows.map((item) => item.id)).toEqual(["img-b"]);
});

test("Save to cast is allowed on the image app, wired on the reference, and answers 'gone' for a picture that is not the person's", async () => {
  const { row, client } = await owner();
  expect(appRouteAllowed(row, "image", "actions", "save-to-cast")).toBe(true);
  const res = await client.post("/api/plugins/image/actions/save-to-cast", { reference: "file-not-mine" });
  expect(res.status).toBe(404);
  expect(((await res.json()) as { code: string }).code).toBe("gone");
  const { readFileSync } = await import("node:fs");
  expect(readFileSync(new URL("../packages/image/pages/create.json", import.meta.url), "utf8")).toContain("/api/plugins/image/actions/save-to-cast");
});
