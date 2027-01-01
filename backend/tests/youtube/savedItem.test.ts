// A saved YouTube video is also a media item with its own id; the generic media routes must ask the web video gate too.
import { beforeEach, expect, test } from "bun:test";
import { resetDb } from "../reset-db";
import { childClient } from "./relaySupport";
import { db } from "@/db";
import { mediaItems, mediaSources, people } from "@/db/schema";
import { readableItem } from "@/lib/media/access";
import { stampMediaById } from "@/lib/filter/ratingsSweep";
import { nextHlc } from "@/lib/hlc";

beforeEach(() => resetDb());

test("a child cannot read a saved YouTube item the web gate refuses", async () => {
  await childClient();
  const rows = db.select().from(people).all();
  const adult = rows.find((row) => row.role !== "child")!;
  const stamp = { createdAt: new Date().toISOString(), hlc: nextHlc() };
  db.insert(mediaSources).values({ id: "msrc-youtube1", kind: "root", scope: "household", label: "Videos", rootPath: "/tmp/none", rootKinds: JSON.stringify(["video"]), createdAt: stamp.createdAt, hlc: stamp.hlc, provenance: `person:${adult.id}`, visibleTo: JSON.stringify("household") }).run();
  db.insert(mediaItems).values({ id: "media-youtube1", sourceId: "msrc-youtube1", kind: "video", externalId: "aaaaaaaaaaa", external: JSON.stringify({ extractor: "youtube", id: "aaaaaaaaaaa", url: null, channel_id: null, channel_name: null, published_at: null }), title: "Fixture", bandOk: "child", locRootId: "msrc-youtube1", locPath: "aaaaaaaaaaa.mp4", mediaType: "video/mp4", playable: "original", addedAt: stamp.createdAt, createdAt: stamp.createdAt, hlc: stamp.hlc, provenance: `person:${adult.id}` }).run();
  stampMediaById("media-youtube1");
  expect(readableItem(adult, "media-youtube1")?.id).toBe("media-youtube1");
  const child = rows.find((row) => row.role === "child")!;
  expect(readableItem(child, "media-youtube1")).toBeNull();
});
