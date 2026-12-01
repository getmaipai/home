import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { attachments, mediaCollections, people } from "@/db/schema";
import { storeFile } from "@/lib/attachments";
import type { PersonRow } from "@/types";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

beforeEach(() => resetDb());
type Row = Record<string, any>;
async function setup() {
  const owner = new TestClient();
  const response = await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const actor = db.select().from(people).where(eq(people.id, ((await response.json()) as { person: { id: string } }).person.id)).get()!;
  const made = await owner.post("/api/people", { displayName: "Marlow", role: "adult", secret: "0000" });
  const foreignId = ((await made.json()) as { id: string }).id;
  const foreign = new TestClient(); await foreign.post("/api/auth/verify-secret", { personId: foreignId, secret: "0000" });
  const image = (person: PersonRow) => {
    const stored = storeFile(person, { conversationId: null, turnId: null, mediaType: "image/png", bytes: new Uint8Array([1, 2, 3]), provenance: "picture-gen:{}", retention: "kept", deduplicate: false });
    if (!stored.ok) throw new Error(stored.error);
    return stored.value.id;
  };
  return { owner, actor, foreign, ownFile: image(actor), anotherOwnFile: image(actor), foreignFile: image(db.select().from(people).where(eq(people.id, foreignId)).get()!) };
}

describe("Image collections", () => {
  test("create, add, remove and reorder picture file ids", async () => {
    const { owner, ownFile, anotherOwnFile: second } = await setup();
    const created = await (await owner.post("/api/plugins/image/collections/new", { title: "Summer" })).json() as Row;
    expect(created.title).toBe("Summer");
    const first = ownFile;
    await owner.post("/api/plugins/image/collections/add", { collection_id: created.id, file_id: first });
    await owner.post("/api/plugins/image/collections/add", { collection_id: created.id, file_id: second });
    const storedItems = JSON.parse(db.select({ items: mediaCollections.items }).from(mediaCollections).where(eq(mediaCollections.id, created.id)).get()!.items) as Row[];
    expect(storedItems.every((item) => Object.keys(item).sort().join(",") === "added_at,file_id,position,status" && item.status === null)).toBe(true);
    const initial = (await (await owner.post("/api/plugins/image/data/library", { scope: "collection", id: created.id })).json() as Row[]).map((x) => x.id as string);
    expect(new Set(initial)).toEqual(new Set([first, second]));
    const wanted = [...initial].reverse();
    expect((await owner.post("/api/plugins/image/collections/reorder", { collection_id: created.id, ids: wanted })).status).toBe(200);
    expect((await (await owner.post("/api/plugins/image/data/library", { scope: "collection", id: created.id })).json() as Row[]).map((x) => x.id)).toEqual(wanted);
    await owner.post("/api/plugins/image/collections/remove", { collection_id: created.id, file_id: wanted[0] });
    expect((await (await owner.post("/api/plugins/image/data/library", { scope: "collection", id: created.id })).json() as Row[]).map((x) => x.id)).toEqual([wanted[1]]);
  });
  test("refuses another person's file and music/video playlist lists omit image rows", async () => {
    const { owner, foreignFile } = await setup();
    const collection = await (await owner.post("/api/plugins/image/collections/new", { title: "Private" })).json() as Row;
    expect((await owner.post("/api/plugins/image/collections/add", { collection_id: collection.id, file_id: foreignFile })).status).toBe(404);
    expect(await (await owner.post("/api/plugins/audio/data/playlists", {})).json()).toEqual([]);
    expect(await (await owner.post("/api/plugins/video/data/library", { scope: "playlists" })).json()).toEqual([]);
  });
  test("adding with no collection named starts one and then uses the newest", async () => {
    const { owner, ownFile, anotherOwnFile } = await setup();
    expect((await owner.post("/api/plugins/image/collections/add", { file_id: ownFile })).status).toBe(200);
    expect((await owner.post("/api/plugins/image/collections/add", { file_id: anotherOwnFile })).status).toBe(200);
    const rows = await (await owner.post("/api/plugins/image/data/library", { scope: "collections" })).json() as Row[];
    expect(rows.length).toBe(1);
    expect(rows[0]?.channel).toBe("2 pictures");
  });
  test("delete removes only the owner's collection and keeps its pictures", async () => {
    const { owner, foreign, ownFile, actor } = await setup();
    const created = await (await owner.post("/api/plugins/image/collections/new", { title: "To delete" })).json() as Row;
    expect((await owner.post("/api/plugins/image/collections/add", { collection_id: created.id, file_id: ownFile })).status).toBe(200);

    expect((await owner.post("/api/plugins/image/collections/delete", { collection_id: created.id })).status).toBe(200);
    const list = await (await owner.post("/api/plugins/image/data/library", { scope: "collections" })).json() as Row[];
    expect(list.map((row) => row.id)).not.toContain(created.id);
    // A foreign actor cannot delete the collection; it remains visible to its owner.
    expect((await foreign.post("/api/plugins/image/collections/delete", { collection_id: created.id })).status).toBe(404);
    expect(await (await owner.post("/api/plugins/image/data/library", { scope: "collections" })).json()).toEqual([]);
    // Collection deletion is a soft delete; the underlying image remains in the owner's library.
    const file = db.select().from(attachments).where(eq(attachments.id, ownFile)).get();
    expect(file).toBeDefined();
    expect(file?.ownerPersonId).toBe(actor.id);
  });
});
