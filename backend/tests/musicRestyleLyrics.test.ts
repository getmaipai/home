import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { lyricsLookupState, lyricsLookups, mediaItems, mediaSources, people } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { resetDb } from "./reset-db";
import { TestClient } from "./client";
import { installFakeMusicStack, waitForMusic, testM4a } from "./musicFixture";
import type { PersonRow } from "@/types";
import { getMusicJobFor } from "@/lib/music/jobs";
import { __resetThrottleForTests } from "@/lib/secretThrottle";
import { setHouseholdSettingValue } from "@/lib/settings";
import { __resetRateLimiterForTests } from "@/lib/rateLimiter";
import { ensureStoredWords } from "@/lib/music/restyleLyrics";

let fake: ReturnType<typeof installFakeMusicStack>;
beforeEach(() => { resetDb(); db.delete(lyricsLookups).run(); db.delete(lyricsLookupState).run(); __resetThrottleForTests(); __resetRateLimiterForTests(); fake = installFakeMusicStack(); fake.stems = true; });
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
async function scanned(name: string) {
  const setupResult = await setup(name);
  const now = new Date().toISOString(), hlc = nextHlc();
  db.insert(mediaSources).values({ id: "msrc-restyle", kind: "root", scope: "household", label: "Music", rootPath: "/tmp/restyle-music", rootKinds: JSON.stringify(["track"]), createdAt: now, hlc, provenance: "test" } as never).run();
  db.insert(mediaItems).values({ id: "media-restyle", kind: "track", title: name.replace(".m4a", ""), artist: "Original Artist", sourceId: "msrc-restyle", locFileId: setupResult.file.id, mediaType: "audio/mp4", playable: "original", bandOk: "adult", lyrics: null, addedAt: now, createdAt: now, hlc, provenance: "test" } as never).run();
  return setupResult;
}
function lrclibBody() {
  return { syncedLyrics: Array.from({ length: 12 }, (_, i) => `[00:${String(i * 3).padStart(2, "0")}.00] Fresh invented line ${i + 1}`).join("\n"), plainLyrics: "Fresh invented words" };
}
async function restyle(client: TestClient, actor: PersonRow, fileId: string, extra: object = {}) {
  const response = await client.post("/api/music/from-file/edit", { file_id: fileId, change: "restyle", style: "soft jazz", ...extra });
  expect(response.status).toBe(200);
  const card = await response.json() as { id: string; note?: string | null };
  await waitForMusic(() => getMusicJobFor(actor, card.id)?.state === "done");
  return { card, sent: fake.submitted.at(-1)! };
}

describe("restyling an owned file sings the file's own words", () => {
  test("looks up words for a scanned track and makes a new song", async () => {
    const { client, actor, file } = await scanned("Lookup.m4a");
    // @ts-ignore the Bun fetch type also wants preconnect; the mock only needs to answer a request
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(async (input) => String(input).includes("lrclib.net/api/get") ? new Response(JSON.stringify(lrclibBody()), { status: 200 }) : new Response("", { status: 404 }));
    try {
      const { sent } = await restyle(client, actor, file.id);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(sent.task).toBe("text2music");
      expect(sent.lyrics).toMatch(/\[(?:verse|chorus|outro)\]/i);
    } finally { fetchSpy.mockRestore(); }
  });
  test("a stored lookup result prevents a second network request", async () => {
    const { client, actor, file } = await scanned("Repeat.m4a");
    // @ts-ignore the Bun fetch type also wants preconnect; the mock only needs to answer a request
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(async () => new Response(JSON.stringify(lrclibBody()), { status: 200 }));
    try { await restyle(client, actor, file.id); await restyle(client, actor, file.id); expect(fetchSpy).toHaveBeenCalledTimes(1); }
    finally { fetchSpy.mockRestore(); }
  });
  test("setting off keeps the cover fallback", async () => {
    const { client, actor, file } = await scanned("Off.m4a"); setHouseholdSettingValue("music.lyrics_online", false);
    // @ts-ignore the Bun fetch type also wants preconnect; the mock only needs to answer a request
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async () => new Response("", { status: 404 })) as unknown as typeof fetch);
    try { const { card, sent } = await restyle(client, actor, file.id); expect(fetchSpy).not.toHaveBeenCalled(); expect(sent.task).not.toBe("text2music"); expect(card.note).toBe(NOTE); }
    finally { fetchSpy.mockRestore(); }
  });
  test("lookup miss keeps the cover fallback", async () => {
    const { client, actor, file } = await scanned("Miss.m4a");
    // @ts-ignore the Bun fetch type also wants preconnect; the mock only needs to answer a request
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(async () => new Response("", { status: 404 }));
    try { const { card } = await restyle(client, actor, file.id); expect(fetchSpy).toHaveBeenCalledTimes(1); expect(card.note).toBe(NOTE); }
    finally { fetchSpy.mockRestore(); }
  });
  test("child profile never fetches lyrics", async () => {
    const { client, actor, file } = await scanned("Child.m4a");
    db.update(people).set({ role: "child", birthdate: "2018-03-01" }).where(eq(people.id, actor.id)).run();
    const child = db.select().from(people).where(eq(people.id, actor.id)).get()!;
    // @ts-ignore the Bun fetch type also wants preconnect; the mock only needs to answer a request
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(async () => new Response("", { status: 404 }));
    try { await ensureStoredWords(child, file.id); expect(fetchSpy).not.toHaveBeenCalled(); }
    finally { fetchSpy.mockRestore(); }
  });
  test("timed words make a new song with style caption and no audio reference", async () => {
    const timed = ["verse one", "verse two", "verse three", "verse four", "hook one", "hook two", "hook three", "hook four", "hook one", "hook two", "hook three", "hook four"].map((line, i) => ({ t: i * 3, line, section: i < 4 ? "Verse" : "Chorus" }));
    const { client, actor, file } = await setup("Timed.m4a", { source: "lrclib", text: "stored lyrics", timed });
    const { card, sent } = await restyle(client, actor, file.id);
    expect(sent.task).toBe("text2music");
    expect(sent.lyrics).toContain("[verse]");
    expect(sent.lyrics).toContain("[chorus]");
    expect(sent.caption).toBe("soft jazz");
    expect(sent.source).toBeUndefined();
    expect(sent.source_sha256).toBeUndefined();
    expect(sent.duration_s).toBe(10);
    expect(sent.strength).toBeUndefined();
    expect(sent.origin).toBe("owned_file");
    expect(card.note).toBe("Made as a new version from the song's words in your chosen style.");
  });
  test("explicit section tagged lyrics pass through unchanged", async () => {
    const { client, actor, file } = await setup("ExplicitTagged.m4a");
    const { sent } = await restyle(client, actor, file.id, { lyrics: "[verse]\nmy words\n[chorus]\nmy hook" });
    expect(sent.task).toBe("text2music");
    expect(sent.lyrics).toBe("[verse]\nmy words\n[chorus]\nmy hook");
  });
  test("explicit untagged lyrics receive section tags", async () => {
    const { client, actor, file } = await setup("ExplicitPlain.m4a");
    const { sent } = await restyle(client, actor, file.id, { lyrics: "one line\nanother line\nthird line" });
    expect(sent.task).toBe("text2music");
    expect(sent.lyrics).toMatch(/^\[(?:verse|outro)\]/);
  });
  test("lyric text stays out of the response and console logs", async () => {
    const { client, actor, file } = await setup("Private.m4a");
    const secretLine = "private lyric never disclose";
    const logged: unknown[][] = [];
    const spies = [spyOn(console, "log"), spyOn(console, "warn"), spyOn(console, "error")];
    for (const spy of spies) spy.mockImplementation((...args: unknown[]) => { logged.push(args); });
    try {
      const response = await client.post("/api/music/from-file/edit", { file_id: file.id, change: "restyle", style: "soft jazz", lyrics: secretLine });
      expect(response.status).toBe(200);
      const result = await response.text();
      await waitForMusic(() => fake.submitted.length > 0);
      expect(result).not.toContain(secretLine);
      expect(JSON.stringify(logged)).not.toContain(secretLine);
    } finally { for (const spy of spies) spy.mockRestore(); }
    expect(actor).toBeDefined();
  });
  test("stored lyrics reach the Stack body with their section tags", async () => {
    const { client, actor, file } = await setup("Stored.m4a", { source: "lrclib", text: "la la", timed: [
      { t: 1, line: "first line", section: "Verse 1" }, { t: 5, line: "second line", section: "Verse 1" }, { t: 9, line: "big chorus", section: "Chorus" }] });
    const { card, sent } = await restyle(client, actor, file.id);
    expect(sent.lyrics).toBe("[Verse 1]\nfirst line\nsecond line\n[Chorus]\nbig chorus");
    expect(card.note).toBe(NOTE);
  });
  test("long stored lyrics are trimmed at a line boundary to 4000 characters", async () => {
    const lines = Array.from({ length: 400 }, (_, i) => ({ t: i, line: `line number ${i} of the song` }));
    const { client, actor, file } = await setup("Long.m4a", { source: "lrclib", text: "x", timed: lines });
    const { sent } = await restyle(client, actor, file.id);
    expect(sent.task).toBe("text2music");
    expect(sent.lyrics!.length).toBeLessThanOrEqual(4000);
    expect(sent.lyrics).toMatch(/^\[(?:verse|outro)\]/);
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
