// YTPORT-20: a family member publishes a clip made at home; it has a creator page and can be a Family Pick.
import { beforeEach, expect, test } from "bun:test";
import { resetDb } from "../../reset-db";
import { household } from "../../fixtures/adultLock";
import { storeFile } from "@/lib/attachments";
import { mediaAppData } from "@/lib/media/appHost";
import { addPick } from "@/lib/media/familyPicks";
import { publishClip, unpublishClip } from "@/lib/media/publish";
import type { PersonRow } from "@/types";

beforeEach(() => resetDb());

function clip(actor: PersonRow, audience: "all-ages" | "adult-only"): string {
  const made = storeFile(actor, { conversationId: null, turnId: null, mediaType: "video/mp4", bytes: new Uint8Array([1, 2, 3]), deduplicate: false, provenance: `video-gen:{"audience":"${audience}","job":"fake-clip"}` });
  if (!made.ok) throw new Error(made.error);
  return made.value.id;
}
const titles = (person: PersonRow, channel: string) => (mediaAppData(person, "video", "library", { channel }) as Array<{ title: string }>).map((row) => row.title);

test("a published clip is on its maker's page for the family, and leaves when taken back", async () => {
  const h = await household();
  const maker = h.row("Marlow"), other = h.row("Quill");
  const id = clip(maker, "all-ages");
  expect(titles(other, maker.displayName)).toEqual([]);
  expect(publishClip(maker, id, { title: "Our kite" })).toEqual({ ok: true });
  expect(titles(other, maker.displayName)).toEqual(["Our kite"]);
  const channels = mediaAppData(other, "video", "channels", {}) as { rows: Array<{ label: string }> };
  expect(channels.rows.map((row) => row.label)).toContain(maker.displayName);
  expect(addPick(other, id).ok).toBe(true);
  expect(unpublishClip(maker, id)).toEqual({ ok: true });
  expect(titles(other, maker.displayName)).toEqual([]);
});

test("an adult-only clip never reaches the family, and a child publishes nothing", async () => {
  const h = await household();
  const maker = h.row("Marlow");
  const locked = clip(maker, "adult-only");
  expect(publishClip(maker, locked, { title: "No" }).ok).toBe(false);
  expect(addPick(maker, locked).ok).toBe(false);
  const child = h.row("Sprout");
  expect(publishClip(child, clip(maker, "all-ages"), { title: "No" }).ok).toBe(false);
});
