// A limit an admin turns on for a person has to hold where media is served, not only where it is stored.
// "Approved media only" (media.allowlist_only) is read by lib/media/access.ts, which every media read goes through.
import { beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ALLOWANCE_CATEGORIES, allowanceKeyFor } from "@/settings/allowanceKeys";
import { db } from "@/db";
import { mediaItems, mediaSources, people } from "@/db/schema";
import type { PersonRow } from "@/types";
import { allowedSources, readableIn } from "@/lib/media/appHost";
import { readableItem } from "@/lib/media/access";
import { listValues, getSettingValueForPerson, setValue, __resetSettingsCacheForTests } from "@/lib/settings";
import { UNMETERED_LIMIT_KEYS } from "@/lib/settingsRegistry";
import { stampSeededMedia } from "./support/stampSeeded";
import { resetDb } from "./reset-db";

let admin: PersonRow, teen: PersonRow, adult: PersonRow, child: PersonRow;
const FEED = "msrc-feed00000001";
const ITEM = "media-feedvideo01";

beforeEach(() => {
  resetDb();
  __resetSettingsCacheForTests();
  const now = new Date().toISOString();
  const add = (name: string, role: string, birthdate: string | null) => {
    db.insert(people).values({ id: `person-${name}00001`, displayName: name, role, birthdate, avatarSeed: "s", source: "local", createdAt: now, updatedAt: now, hlc: "1:0:aaaaaa" }).run();
    return db.select().from(people).all().find((row) => row.displayName === name) as PersonRow;
  };
  admin = add("atlas", "owner", null);
  adult = add("marlow", "adult", null);
  teen = add("nova", "teen", "2011-03-01");
  child = add("sprout", "child", "2018-03-01");
  // A household feed that names nobody: outside every allowlist.
  db.insert(mediaSources).values({ id: FEED, kind: "feed", scope: "household", visibleTo: '"household"', label: "Other feed", createdAt: now, hlc: "1:0:aaaaaa", provenance: "test" }).run();
  db.insert(mediaItems).values({ id: ITEM, sourceId: FEED, kind: "video", locUrl: "https://example.com/v.mp4", title: "Other feed video", bandOk: "child", mediaType: "video/mp4", playable: "original", addedAt: now, createdAt: now, hlc: "1:0:aaaaaa", provenance: "test" }).run();
  stampSeededMedia();
});

const sees = (who: PersonRow) => ({
  source: allowedSources(who).some((source) => source.id === FEED),
  item: readableItem(who, ITEM) !== null,
  inApp: readableIn(who, "video", ITEM) !== null,
});

test("a household that never set the limit plays the feed as before", () => {
  for (const who of [teen, adult]) expect(sees(who)).toEqual({ source: true, item: true, inApp: true });
});

test("an admin who turns on approved media only hides an unnamed feed from that person", () => {
  for (const who of [teen, adult]) {
    expect(setValue(admin, `person:${who.id}`, "media.allowlist_only", true).ok).toBe(true);
    expect(sees(who)).toEqual({ source: false, item: false, inApp: false });
  }
});

// Every limit control a person's Limits tab draws is read by something; one that is not is left off the screen.
test("each daily-minutes limit is either read by enforcement or left out of the settings list", () => {
  const src = resolve(import.meta.dir, "../src");
  const files = [...new Bun.Glob("**/*.ts").scanSync(src)].filter((file) => file !== "lib/allowance.ts");
  const readers = files.map((file) => readFileSync(resolve(src, file), "utf8")).join("\n");
  for (const category of ALLOWANCE_CATEGORIES) {
    const read = new RegExp(`dailyMinutesAllowed\\([^)]*"${category}"\\)`).test(readers);
    expect({ category, drawn: !UNMETERED_LIMIT_KEYS.has(allowanceKeyFor(category)) }).toEqual({ category, drawn: read });
  }
});

test("the list a child's Limits tab is drawn from has Media minutes only, and a stored value stays", () => {
  const fun = allowanceKeyFor("Fun");
  expect(setValue(admin, `person:${child.id}`, fun, 30).ok).toBe(true);
  const listed = listValues(admin, `person:${child.id}`);
  if (!listed.ok) throw new Error(listed.error);
  expect(listed.value.map((row) => row.key).filter((key) => key.endsWith(".daily_minutes"))).toEqual([allowanceKeyFor("Media")]);
  expect(getSettingValueForPerson(child.id, fun)).toBe(30);
});
