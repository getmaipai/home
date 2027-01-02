// Publish and unpublish a clip made at home. Publishing is the owner's (or an admin's) act; a child publishes nothing, and an
// adult-only clip never reaches the household: both are the share rules, asked here rather than repeated.
import type { PersonRow } from "@/types";
import { changeVideoCreationShare } from "./appHost";
import { publicationOf, recordPublication, removePublication } from "./publications";

type Answer = { ok: true } | { ok: false; status: 400 | 403 | 404; error: string };

export function publishClip(person: PersonRow, fileId: string, input: { title: string; description?: string }): Answer {
  const title = input.title.trim().slice(0, 120);
  if (!title) return { ok: false, status: 400, error: "Give the video a title, then publish it." };
  const shared = changeVideoCreationShare(person, "add", fileId, "household");
  if (!shared.ok) return { ok: false, status: shared.status as 400 | 403 | 404, error: shared.error };
  recordPublication(fileId, { title, description: (input.description ?? "").trim().slice(0, 2000), by: person.id, at: publicationOf(fileId)?.at ?? new Date().toISOString() });
  return { ok: true };
}

export function unpublishClip(person: PersonRow, fileId: string): Answer {
  const unshared = changeVideoCreationShare(person, "remove", fileId, "household");
  if (!unshared.ok) return { ok: false, status: unshared.status as 400 | 403 | 404, error: unshared.error };
  removePublication(fileId);
  return { ok: true };
}
