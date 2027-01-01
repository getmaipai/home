import { beforeEach, expect, test } from "bun:test";
import { db } from "@/db";
import { mediaSources, people } from "@/db/schema";
import { eq } from "drizzle-orm";
import { exportFollows, importFollows } from "@/lib/media/youtubePortability";
import { TestClient } from "../client";
import { resetDb } from "../reset-db";
import { household } from "./fixture";

beforeEach(() => resetDb());

async function adult() {
  const client = new TestClient();
  const response = await client.post("/api/auth/setup", { displayName: "atlas", secret: "correcthorse" });
  expect(response.status).toBe(201);
  const setup = await response.json() as { person: { id: string } };
  const personId = setup.person.id;
  if (!personId) throw new Error("The test adult was not created.");
  return db.select().from(people).where(eq(people.id, personId)).get();
}

test("imports quoted Takeout titles as no-save follows and staggers their first checks", async () => {
  const person = await adult();
  if (!person) throw new Error("The test adult was not created.");
  const csv = 'Channel Id,Channel Url,Channel Title\nUC1234567890123456789012,https://www.youtube.com/channel/UC1234567890123456789012,"Makers, ""Tools"""\nUC2234567890123456789012,https://www.youtube.com/channel/UC2234567890123456789012,Second';
  const result = importFollows(person, "csv", csv);
  expect(result).toMatchObject({ ok: true, imported: 2, skipped: 0 });
  const rows = db.select().from(mediaSources).all();
  expect(rows.map((row) => JSON.parse(row.auto).save)).toEqual(["none", "none"]);
  expect(rows[0]!.label).toBe('Makers, "Tools"');
  expect(rows.map((row) => row.lastCheckedAt).sort()).toHaveLength(2);
  expect(rows[0]!.lastCheckedAt).not.toBe(rows[1]!.lastCheckedAt);
  expect(exportFollows(person, "feeds")).toContain("feeds/videos.xml?channel_id=UC1234567890123456789012");
  expect(exportFollows(person, "opml")).toContain("<opml");
});

test("imports OPML feeds and skips duplicate follows", async () => {
  const person = await adult();
  if (!person) throw new Error("The test adult was not created.");
  const xml = '<opml version="2.0"><body><outline type="rss" text="Channel" xmlUrl="https://www.youtube.com/feeds/videos.xml?channel_id=UC1234567890123456789012"/></body></opml>';
  expect(importFollows(person, "opml", xml)).toMatchObject({ ok: true, imported: 1, skipped: 0 });
  expect(importFollows(person, "opml", xml)).toMatchObject({ ok: true, imported: 0, skipped: 1 });
});

test("a child is refused on import and both exports, and nothing is due at import", async () => {
  const { owner, child } = await household();
  const csv = "Channel Id,Channel Url,Channel Title\nUC1234567890123456789012,https://www.youtube.com/channel/UC1234567890123456789012,One";
  expect((await child.client.post("/api/plugins/video/follows/import", { text: csv })).status).toBeGreaterThanOrEqual(403);
  expect((await child.client.get("/api/plugins/video/follows/export.opml")).status).toBeGreaterThanOrEqual(403);
  expect((await child.client.get("/api/plugins/video/follows/export.feeds")).status).toBeGreaterThanOrEqual(403);
  expect(db.select().from(mediaSources).all()).toHaveLength(0);
  expect((await owner.post("/api/plugins/video/follows/import", { text: csv })).status).toBe(200);
  const row = db.select().from(mediaSources).get()!;
  expect(Date.parse(row.lastCheckedAt!) + row.pollMinutes * 60_000).toBeGreaterThan(Date.now());
});
