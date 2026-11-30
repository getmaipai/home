import { and, eq, isNull } from "drizzle-orm";
import type { PersonRow } from "@/types";
import { isGuestRole } from "@/lib/audience";
import { db } from "@/db";
import { attachments } from "@/db/schema";
import { createCollection, deleteCollection, listCollections, renameCollection, save } from "@/lib/media/collections";
import type { MediaCollection } from "@/lib/media/model";

export type ImageCollectionResult = { ok: true; value: { id: string; title: string } } | { ok: false; status: number; error: string };
const fail = (status: number, error: string): ImageCollectionResult => ({ ok: false, status, error });
const owned = (person: PersonRow, id: unknown): MediaCollection | null => typeof id === "string" ? listCollections(person.id, "playlist").find((c) => c.id === id && c.media_kind === "image") ?? null : null;
const result = (c: MediaCollection): ImageCollectionResult => ({ ok: true, value: { id: c.id, title: c.title } });
const imageItem = (item: MediaCollection["items"][number], position: number) => ({ file_id: item.file_id!, added_at: item.added_at, position, status: null });

export function imageCollections(person: PersonRow): MediaCollection[] {
  return listCollections(person.id, "playlist").filter((c) => c.media_kind === "image");
}
export function createImageCollection(person: PersonRow, title: unknown): ImageCollectionResult {
  if (isGuestRole(person.role)) return fail(403, "Guests cannot make collections.");
  const safeTitle = typeof title === "string" ? title.trim().slice(0, 100) : "";
  const collection = createCollection(person.id, "playlist", safeTitle || `Collection ${imageCollections(person).length + 1}`, "image");
  return result(collection);
}
export function addPictureToCollection(person: PersonRow, args: Record<string, unknown>): ImageCollectionResult {
  // No collection named: the newest one takes the picture, and the first picture starts one (the same as Video's Save to playlist).
  let collection = typeof args.collection_id === "string" && args.collection_id ? owned(person, args.collection_id) : (imageCollections(person)[0] ?? null);
  if (!collection && !args.collection_id) {
    const made = createImageCollection(person, "");
    collection = made.ok ? owned(person, made.value.id) : null;
  }
  if (!collection) return fail(404, "That collection is not available.");
  const fileId = typeof args.file_id === "string" ? args.file_id : "";
  const file = fileId.startsWith("file-") ? db.select().from(attachments).where(and(eq(attachments.id, fileId), eq(attachments.ownerPersonId, person.id), isNull(attachments.deletedAt))).get() : undefined;
  if (!file || !file.mediaType.toLowerCase().startsWith("image/")) return fail(404, "Choose a picture from your own Library.");
  const existing = collection.items.some((item) => item.file_id === fileId);
  if (!existing) {
    const items = [...collection.items.filter((item) => item.file_id).map((item, index) => imageItem(item, index)), { file_id: fileId, added_at: new Date().toISOString(), position: collection.items.length, status: null }];
    save(collection.id, { items: JSON.stringify(items), coverFileId: collection.cover_file_id ?? fileId });
  }
  return result(collection);
}
export function removePictureFromCollection(person: PersonRow, args: Record<string, unknown>): ImageCollectionResult {
  const c = owned(person, args.collection_id); if (!c) return fail(404, "That collection is not available.");
  const id = typeof args.file_id === "string" ? args.file_id : "";
  const items = c.items.filter((item) => item.file_id && item.file_id !== id).map(imageItem);
  save(c.id, { items: JSON.stringify(items) });
  const next = imageCollections(person).find((entry) => entry.id === c.id)!;
  if (next.cover_file_id === id) save(next.id, { coverFileId: next.items.find((item) => item.file_id)?.file_id ?? null });
  return result(next);
}
export function reorderImageCollection(person: PersonRow, args: Record<string, unknown>): ImageCollectionResult {
  const c = owned(person, args.collection_id); if (!c) return fail(404, "That collection is not available.");
  if (!Array.isArray(args.ids) || args.ids.some((id) => typeof id !== "string")) return fail(400, "Choose an order for the pictures.");
  const ids = args.ids as string[]; const map = new Map(c.items.flatMap((item) => item.file_id ? [[item.file_id, item] as const] : []));
  const ordered = [...new Set(ids)].map((id) => map.get(id)).filter((x): x is NonNullable<typeof x> => !!x);
  const rest = c.items.filter((item) => !ids.includes(item.file_id ?? ""));
  save(c.id, { items: JSON.stringify([...ordered, ...rest].map(imageItem)) });
  return result(c);
}
export function renameImageCollection(person: PersonRow, args: Record<string, unknown>): ImageCollectionResult {
  const c = owned(person, args.collection_id); if (!c) return fail(404, "That collection is not available.");
  const title = typeof args.title === "string" ? args.title.trim().slice(0, 100) : "";
  if (!title) return fail(400, "Type a name for the collection.");
  return result(renameCollection(c, title));
}
export function deleteImageCollection(person: PersonRow, args: Record<string, unknown>): ImageCollectionResult {
  const c = owned(person, args.collection_id); if (!c) return fail(404, "That collection is not available.");
  deleteCollection(c); return result(c);
}
