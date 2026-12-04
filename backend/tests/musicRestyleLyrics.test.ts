import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { mediaItems, mediaSources, people } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { resetDb } from "./reset-db";
import { TestClient } from "./client";
import { installFakeMusicStack, waitForMusic, testM4a } from "./musicFixture";
import type { PersonRow } from "@/types";
import { getMusicJobFor } from "@/lib/music/jobs";
import { __resetThrottleForTests } from "@/lib/secretThrottle";

let fake: ReturnType<typeof installFakeMusicStack>;
beforeEach(() => { resetDb(); __resetThrottleForTests(); fake = installFakeMusicStack(); fake.stems = true; });
afterEach(() => { fake.restore(); });

const NOTE = "No words were found for this file, so the new version has no singer. Add the lyrics to sing them.";
async function setup(name: string, lyrics?: unknown) {
  const client = new TestClient(); expect((await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  const actor = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
  const form = new FormData(); form.set("file", new File([new Uint8Array([...testM4a(), ...new TextEncoder().encode(`own-${name}`)])], name, { type: "audio/mp4" }));
  const file = (await (await client.postForm("/api/library/upload", form)).json()) as { id: string };
  if (lyrics !== undefined) {
    const now = new Date().toISOString(); const hlc = nextHlc();
    db.insert(mediaSources).values({ id: "msrc-restyle", kind: "root", scope: "household", label: "Music", rootPath: "/tmp/restyle-music", rootKinds: JSON.stringify(["track"]), createdAt: now, hlc, provenance: "test" } as never).run();
    db.insert(mediaItems).values({ id: "media-restyle", kind: "track", title: name, sourceId: "msrc-restyle", locFileId: file.id, mediaType: "audio/mp4", playable: "original", bandOk: "adult", lyrics: JSON.stringify(lyrics), addedAt: now, createdAt: now, hlc, provenance: "test" } as never).run();
  }
  return { client, actor, file };
}
async function restyle(client: TestClient, actor: PersonRow, fileId: string, extra: object = {}) {
  const response = await client.post("/api/music/from-file/edit", { file_id: fileId, change: "restyle", style: "soft jazz", ...extra });
  expect(response.status).toBe(200);
  const card = await response.json() as { id: string; note?: string | null };
  await waitForMusic(() => getMusicJobFor(actor, card.id)?.state === "done");
  return { card, sent: fake.submitted.at(-1) as { lyrics?: string } };
}

describe("restyling an owned file sings the file's own words", () => {
  test("stored lyrics reach the Stack body with their section tags", async () => {
    const { client, actor, file } = await setup("Stored.m4a", { source: "lrclib", text: "la la", timed: [
      { t: 1, line: "first line", section: "Verse 1" }, { t: 5, line: "second line", section: "Verse 1" }, { t: 9, line: "big chorus", section: "Chorus" }] });
    const { card, sent } = await restyle(client, actor, file.id);
    expect(sent.lyrics).toBe("[Verse 1]\nfirst line\nsecond line\n[Chorus]\nbig chorus");
    expect(card.note ?? null).toBeNull();
  });
  test("long stored lyrics are trimmed at a line boundary to 4000 characters", async () => {
    const lines = Array.from({ length: 400 }, (_, i) => ({ t: i, line: `line number ${i} of the song` }));
    const { client, actor, file } = await setup("Long.m4a", { source: "lrclib", text: "x", timed: lines });
    const { sent } = await restyle(client, actor, file.id);
    expect(sent.lyrics!.length).toBeLessThanOrEqual(4000);
    expect(sent.lyrics!.length).toBeGreaterThan(3900);
    expect(sent.lyrics!.split("\n").every((l) => /^line number \d+ of the song$/.test(l))).toBe(true);
  });
  test("an explicit lyrics field wins over stored words", async () => {
    const { client, actor, file } = await setup("Own.m4a", { source: "lrclib", text: "stored words" });
    const { sent } = await restyle(client, actor, file.id, { lyrics: "[Verse]\nmy own words" });
    expect(sent.lyrics).toBe("[Verse]\nmy own words");
  });
  test("no words anywhere sends empty lyrics and puts the plain note on the card", async () => {
    const { client, actor, file } = await setup("None.m4a");
    const { card, sent } = await restyle(client, actor, file.id);
    expect(sent.lyrics ?? "").toBe("");
    expect(card.note).toBe(NOTE);
  });
});
