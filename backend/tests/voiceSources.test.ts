import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { db } from "@/db";
import { packageInstalls } from "@/db/schema";
import { installedPackageVersionDir } from "@/lib/paths";
import { __resetVoiceCatalogForTests } from "@/lib/voiceCatalog";
import { __resetRateLimiterForTests } from "@/lib/rateLimiter";
import { listVoiceLibrary, findVoiceEntry, voiceLibraryClip, VoiceSourceError, type VoiceLibraryEntry, type VoiceSource } from "@/lib/voiceSources";
import { packVoiceSources } from "@/lib/voiceSources/packSource";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

// The shared entry shape, written by hand the way a package's voices.json row is (no `clip.url`: the hub adds it).
const row = (id: string, more: Partial<VoiceLibraryEntry> = {}): Omit<VoiceLibraryEntry, "recommended"> & { recommended?: boolean } => ({
  id, name: "Calm - UK woman", gender: "woman", language: "en", language_name: "English", country: "GB", country_name: "United Kingdom",
  accent: { label: "British", verified: true }, tone_tags: ["calm"], source: { id: id.split("/")[0]!, corpus: "Fake corpus", speaker_id: "spk-1" },
  licence: "CC0-1.0", attribution: "Fake credit.", clip: { address: "clips/one.flac", media_type: "audio/flac" }, render: { kind: "clip" }, ...more,
}) as never;

function fakeSource(id: string, rows: unknown[], clips: Record<string, string> = {}): VoiceSource {
  return {
    id,
    async list() { return rows as VoiceLibraryEntry[]; },
    async clip(entryId) { return clips[entryId] ? { bytes: new TextEncoder().encode(clips[entryId]), mediaType: "audio/flac" } : null; },
  };
}

describe("voice source seam (VOICES-10)", () => {
  test("any source lists in the one shape: ids under its prefix, hub clip urls, recommended first", async () => {
    const listing = await listVoiceLibrary([
      fakeSource("fake", [row("fake/a", { name: "Deep - UK man", gender: "man" }), row("fake/b", { name: "Bright - UK woman", recommended: true })]),
      fakeSource("other", [row("other/c", { name: "Warm - US woman", country: "US", country_name: "United States" })]),
    ]);
    expect(listing.entries.map((e) => e.id)).toEqual(["fake/b", "fake/a", "other/c"]);
    expect(listing.entries.every((e) => e.clip.url === `/api/voice/library/sample?path=${encodeURIComponent(e.id)}`)).toBe(true);
    expect(listing.sources.map((s) => [s.id, s.count])).toEqual([["fake", 2], ["other", 1]]);
  });

  test("a source that cannot list is skipped; only when every source fails does the listing fail", async () => {
    const broken: VoiceSource = { id: "gone", async list() { throw new Error("offline"); }, async clip() { return null; } };
    const listing = await listVoiceLibrary([broken, fakeSource("fake", [row("fake/a")])]);
    expect(listing.entries.map((e) => e.id)).toEqual(["fake/a"]);
    await expect(listVoiceLibrary([broken])).rejects.toThrow("no voice source could list");
  });

  test("an entry that breaks the shape, sits under another source's prefix or repeats an id is dropped, not shown", async () => {
    const listing = await listVoiceLibrary([fakeSource("fake", [row("fake/a"), { ...row("fake/b"), gender: "robot" }, row("elsewhere/c"), row("fake/a")])]);
    expect(listing.entries.map((e) => e.id)).toEqual(["fake/a"]);
  });

  test("a clip is found by the source its id names; an id no source owns is a 400 and a missing voice a 404", async () => {
    const sources = [fakeSource("fake", [row("fake/a")], { "fake/a": "AUDIO" })];
    expect(new TextDecoder().decode((await voiceLibraryClip("fake/a", sources)).bytes)).toBe("AUDIO");
    await expect(voiceLibraryClip("nobody/x", sources)).rejects.toMatchObject({ status: 400 });
    await expect(voiceLibraryClip("fake/zzz", sources)).rejects.toMatchObject({ status: 404 });
    expect((await findVoiceEntry("fake/a", sources))?.id).toBe("fake/a");
    expect(await findVoiceEntry("nobody/x", sources)).toBeNull();
  });
});

describe("installed voice packages as a source", () => {
  let root: string;
  beforeEach(() => { root = mkdtempSync(join(tmpdir(), "voice-pack-")); });
  afterEach(() => rmSync(root, { recursive: true, force: true }));
  function writePack(rows: unknown[], files: Record<string, string> = { "clips/one.flac": "FLAC-BYTES" }, kind = "voice") {
    writeFileSync(join(root, "manifest.json"), JSON.stringify({ id: "lib", kind }));
    writeFileSync(join(root, "voices.json"), JSON.stringify({ source: { id: "fake" }, voices: rows }));
    for (const [name, content] of Object.entries(files)) { mkdirSync(join(root, name, ".."), { recursive: true }); writeFileSync(join(root, name), content); }
    return packVoiceSources({ ids: () => ["lib"], dir: () => root });
  }

  test("lists the pack's rows, reads the clip file, and keeps a recommended flag from the manifest", async () => {
    const [source] = writePack([row("fake/a", { recommended: true }), row("fake/b")]);
    expect(source!.id).toBe("fake");
    const listing = await listVoiceLibrary([source!]);
    expect(listing.entries.map((e) => [e.id, e.recommended])).toEqual([["fake/a", true], ["fake/b", false]]);
    expect(new TextDecoder().decode((await source!.clip("fake/a"))!.bytes)).toBe("FLAC-BYTES");
    expect((await source!.clip("fake/a"))!.mediaType).toBe("audio/flac");
  });

  test("a pack that is not a voice package, or has no clip rows, is not a source", () => {
    expect(writePack([row("fake/a")], undefined, "plugin")).toEqual([]);
    expect(writePack([{ id: "starter-warm", licence: "CC0-1.0", attribution: "x" }])).toEqual([]);
  });

  test("a clip address that leaves the package folder is refused", async () => {
    const [source] = writePack([row("fake/a", { clip: { address: "../outside.flac", media_type: "audio/flac" } }), row("fake/b", { clip: { address: "clips/missing.flac", media_type: "audio/flac" } })]);
    await expect(source!.clip("fake/a")).rejects.toBeInstanceOf(VoiceSourceError);
    await expect(source!.clip("fake/b")).rejects.toBeInstanceOf(VoiceSourceError);
  });
});

describe("voice library routes with an installed voice package", () => {
  beforeEach(() => { resetDb(); __resetRateLimiterForTests(); __resetVoiceCatalogForTests(); });
  afterEach(() => { delete process.env.MAIPAI_VOICE_CATALOG_URL; __resetVoiceCatalogForTests(); });
  const dir = installedPackageVersionDir("voice-library-test", "0.1.0");
  afterEach(() => rmSync(join(dir, ".."), { recursive: true, force: true }));

  function installPack() {
    mkdirSync(join(dir, "clips"), { recursive: true });
    writeFileSync(join(dir, "manifest.json"), JSON.stringify({ id: "voice-library-test", kind: "voice" }));
    writeFileSync(join(dir, "clips", "one.flac"), new Uint8Array(4000));
    const rows = [
      row("fake/a", { name: "Calm - UK woman", tone_tags: ["calm", "warm"] }),
      row("fake/b", { name: "Bright - US man", gender: "man", country: "US", country_name: "United States", tone_tags: ["bright"], recommended: true }),
    ];
    writeFileSync(join(dir, "voices.json"), JSON.stringify({ source: { id: "fake" }, voices: rows }));
    db.insert(packageInstalls).values({ packageId: "voice-library-test", version: "0.1.0", sourceCommit: "test", permissions: "[]", installedAt: new Date().toISOString() }).run();
  }

  test("lists the pack's voices offline, recommended first, with a tone filter; plays a clip; picking one makes a normal home voice", async () => {
    // The VCTK catalog is unreachable on purpose: installed packages still list.
    process.env.MAIPAI_VOICE_CATALOG_URL = "http://127.0.0.1:1/tree";
    installPack();
    const owner = new TestClient();
    await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const all = await (await owner.get("/api/voice/library")).json() as { entries: VoiceLibraryEntry[]; sources: Array<{ id: string }> };
    expect(all.entries.map((e) => e.id)).toEqual(["fake/b", "fake/a"]);
    expect(all.entries[0]!.recommended).toBe(true);
    expect(all.sources.map((s) => s.id)).toEqual(["fake"]);
    // A name is plain words: no file id, no speaker id, no extension.
    expect(all.entries.every((e) => !/[_/.]|spk-|flac/i.test(e.name))).toBe(true);
    const warm = await (await owner.get("/api/voice/library?tone=warm")).json() as { entries: VoiceLibraryEntry[] };
    expect(warm.entries.map((e) => e.id)).toEqual(["fake/a"]);

    const clip = await owner.get(`/api/voice/library/sample?path=${encodeURIComponent("fake/a")}`);
    expect(clip.status).toBe(200);
    expect(clip.headers.get("content-type")).toBe("audio/flac");
    expect((await clip.arrayBuffer()).byteLength).toBe(4000);
    expect((await owner.get("/api/voice/library/sample?path=fake%2Fnone")).status).toBe(404);
    expect((await owner.get("/api/voice/library/sample?path=nobody%2Fx")).status).toBe(400);

    expect((await owner.post("/api/voice/catalog/select", { path: "fake/a" })).status).toBe(200);
    const made = (await (await owner.get("/api/voice/cloned")).json() as { voices: Array<{ id: string; label: string }> }).voices;
    expect(made.map((v) => v.label)).toEqual(["Calm - UK woman"]);
    expect((await owner.post("/api/voice/catalog/select", { path: "fake/a" })).status).toBe(200);
    expect((await (await owner.get("/api/voice/cloned")).json() as { voices: unknown[] }).voices).toHaveLength(1);
    expect((await owner.post("/api/voice/catalog/select", { path: "fake/missing" })).status).toBe(400);
  });
});
