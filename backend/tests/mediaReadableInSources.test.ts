// MEDIA-READ-05b: a page of items reads the allowed sources once, and passing the sources in changes no permission result.
import { beforeEach, expect, spyOn, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db, sqlite } from "@/db";
import { stampSeededMedia } from "./support/stampSeeded";
import { people, mediaItems, mediaSources } from "@/db/schema";
import type { PersonRow } from "@/types";
import { allowedSources, itemsInOrder, musicLibrary, readableIn, mediaAppData } from "@/lib/media/appHost";
import { addItem, ensureStandingCollections, resolveCollection } from "@/lib/media/collections";
import { setValue, __resetSettingsCacheForTests } from "@/lib/settings";
import { resetDb } from "./reset-db";
import { __resetProgressForTests } from "@/lib/media/progress";

let atlas: PersonRow, marlow: PersonRow, sprout: PersonRow, pippa: PersonRow, nova: PersonRow;
const person = (name: string) => db.select().from(people).where(eq(people.displayName, name)).get() as PersonRow;
const tid = (n: number) => `media-rsrc${String(n).padStart(4, "0")}`;
const IDS = Array.from({ length: 20 }, (_, i) => tid(i + 1));
const now = new Date().toISOString();

const track = (id: string, title: string, extra: Partial<typeof mediaItems.$inferInsert> = {}) =>
  db.insert(mediaItems).values({ id, sourceId: "msrc-library0001", kind: "track", locRootId: "msrc-library0001", locPath: `${id}.mp3`, title, artist: "Riff", album: "Days", genre: "Family", year: 2021,
    bandOk: "child", mediaType: "audio/mpeg", playable: "original", addedAt: now, createdAt: now, hlc: "1:0:aaaaaa", provenance: "test", ...extra }).run();

beforeEach(() => {
  resetDb(); __resetProgressForTests(); __resetSettingsCacheForTests();
  for (const [name, role, birthdate] of [["atlas", "owner", null], ["marlow", "adult", null], ["nova", "teen", "2011-03-01"], ["sprout", "child", "2018-03-01"], ["pippa", "guest", null]] as const) {
    db.insert(people).values({ id: `person-${name}00001`, displayName: name, role, birthdate, avatarSeed: "s", source: "local", createdAt: now, updatedAt: now, hlc: "1:0:aaaaaa" }).run();
  }
  [atlas, marlow, nova, sprout, pippa] = ["atlas", "marlow", "nova", "sprout", "pippa"].map(person) as [PersonRow, PersonRow, PersonRow, PersonRow, PersonRow];
  db.insert(mediaSources).values({ id: "msrc-library0001", kind: "root", scope: "household", label: "Library", createdAt: now, hlc: "1:0:aaaaaa", provenance: "test" }).run();
  // A root only atlas may see: excluded for everyone else by visible_to.
  db.insert(mediaSources).values({ id: "msrc-private0001", kind: "root", scope: "household", visibleTo: JSON.stringify([atlas.id]), label: "Private", createdAt: now, hlc: "1:0:aaaaaa", provenance: "test" }).run();
  IDS.forEach((id, i) => track(id, `Song ${i + 1}`));
  track("media-rsrcprivate", "Private song", { sourceId: "msrc-private0001", locRootId: "msrc-private0001" });
  stampSeededMedia();
});

const peopleList = () => [["child", sprout], ["guest", pippa], ["adult", marlow], ["owner", atlas], ["teen", nova]] as const;

test("itemsInOrder reads sources once", () => {
  const prepare = spyOn(sqlite, "prepare");
  try {
    for (const who of [marlow, sprout]) {
      prepare.mockClear();
      expect(itemsInOrder(who, "audio", IDS, 100)).toHaveLength(20);
      const sourceReads = prepare.mock.calls.filter(([sql]) => /from "media_sources"/i.test(String(sql))).length;
      // Each item still re-checks its own source (readableItem); the full source list is read once for the page.
      const fullReads = prepare.mock.calls.filter(([sql]) => /from "media_sources"/i.test(String(sql)) && !/"id" = \?/i.test(String(sql))).length;
      expect(sourceReads).toBeGreaterThan(0);
      expect(fullReads).toBeLessThanOrEqual(1);
    }
  } finally { prepare.mockRestore(); }
});

test("readableIn with and without sources agree", () => {
  const ids = [...IDS.slice(0, 3), "media-rsrcprivate", "media-missing0001"];
  for (const [, who] of peopleList()) {
    const sources = allowedSources(who);
    for (const id of ids) {
      for (const app of ["audio", "video"] as const) expect(readableIn(who, app, id, undefined, sources)).toEqual(readableIn(who, app, id));
    }
  }
  // A person with no sources at all: an empty list still means "no sources".
  expect(readableIn(sprout, "audio", IDS[0]!, undefined, [])).toBeNull();
  expect(readableIn(marlow, "audio", IDS[0]!, undefined, [])).toBeNull();
  // A person named on a source via the allowlist setting.
  setValue(atlas, `person:${nova.id}`, "media.allowlist_only", true);
  for (const id of ids) expect(readableIn(nova, "audio", id, undefined, allowedSources(nova))).toEqual(readableIn(nova, "audio", id));
});

test("likedTracks parity: hidden, deleted and sound items never appear in the liked tile", () => {
  track("media-rsrchidden1", "Hidden song", { hidden: true });
  track("media-rsrcdeleted", "Deleted song", { deletedAt: now });
  track("media-rsrcsound01", "A sound", { kind: "sound" });
  track("media-rsrcadult001", "Adult song", { bandOk: "adult", advisoryExplicit: true });
  stampSeededMedia();
  const liked = ["media-rsrcadult001", "media-rsrchidden1", "media-rsrcdeleted", "media-rsrcsound01", IDS[2]!, "media-rsrcprivate", IDS[0]!];
  for (const who of [atlas, marlow, sprout]) {
    ensureStandingCollections(who.id);
    let collection = resolveCollection(who.id, "liked")!;
    for (const id of liked) collection = addItem(collection, id);
  }
  // The pre-change answer: liked ids (newest first) that are readable AND in the music library.
  const before = (who: PersonRow) => { const readable = new Set(musicLibrary(who).map((item) => item.id)); return itemsInOrder(who, "audio", [...liked].reverse(), 1_000_000).filter((item) => readable.has(item.id)).map((item) => item.id); };
  const after = (who: PersonRow) => (mediaAppData(who, "audio", "album", { id: "liked-songs" }) as unknown as Array<{ id: string }>).map((row) => row.id);
  expect(before(atlas)).toEqual([IDS[0]!, "media-rsrcprivate", IDS[2]!, "media-rsrcadult001"]);
  expect(before(marlow)).toEqual([IDS[0]!, IDS[2]!, "media-rsrcadult001"]);
  expect(before(sprout)).toEqual([IDS[0]!, IDS[2]!]);
  for (const who of [atlas, marlow, sprout]) expect(after(who)).toEqual(before(who));
});
