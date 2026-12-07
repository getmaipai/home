import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { __resetRateLimiterForTests } from "@/lib/rateLimiter";
import { __resetVoiceCatalogForTests, type VoiceCatalogEntry } from "@/lib/voiceCatalog";
import { buildVoiceLibrary, searchVoiceLibrary } from "@/lib/voiceLibrary";
import { vctkEntry } from "@/lib/voiceSources/vctkSource";

const entries: VoiceCatalogEntry[] = [
  { path: "vctk/p225_023.wav", collection: "vctk" },
  { path: "vctk/p225_023_enhanced.wav", collection: "vctk" },
  { path: "vctk/p226_023.wav", collection: "vctk" },
  { path: "vctk/p280_023.wav", collection: "vctk" },
  { path: "expresso/p225_023.wav", collection: "expresso" },
];

function catalogServer(paths = entries.map((e) => e.path)) {
  return Bun.serve({ hostname: "127.0.0.1", port: 0, fetch() {
    return new Response(JSON.stringify(paths.map((path) => ({ type: "file", path }))), { headers: { "content-type": "application/json" } });
  } });
}

beforeEach(() => { resetDb(); __resetRateLimiterForTests(); __resetVoiceCatalogForTests(); });
afterEach(() => { delete process.env.MAIPAI_VOICE_CATALOG_URL; delete process.env.MAIPAI_VOICE_SAMPLE_BASE; __resetVoiceCatalogForTests(); });

describe("voice library builder", () => {
  test("prefers enhanced, skips absent and excluded collections, and emits plain unique names", () => {
    const voices = buildVoiceLibrary(entries);
    expect(voices).toHaveLength(3); // p225, p226, p280; expresso is never included
    const p225 = voices.find((v) => v.id.includes("p225"))!;
    expect(p225.quality).toBe("best");
    expect(p225.id).toBe("vctk/p225_023_enhanced.wav");
    expect(voices.every((v) => !/p\d+|\.wav/i.test(`${v.name} ${v.detail}`))).toBe(true);
    expect(new Set(voices.map((v) => v.name)).size).toBe(voices.length);
    expect(voices.find((v) => v.id.includes("p280"))?.name).toContain("accent not recorded");
    expect(voices.find((v) => v.id.includes("p225"))?.country).toBe("GB");
    expect(voices.find((v) => v.id.includes("p226"))?.countryName).toBe("England");
  });

  test("search and filters combine case-insensitively, over the shared entry shape", () => {
    const voices = buildVoiceLibrary(entries).map(vctkEntry);
    expect(searchVoiceLibrary(voices, { q: "ENGLAND", gender: "man" })).toHaveLength(1);
    expect(searchVoiceLibrary(voices, { language: "en", country: "GB", quality: "best" })).toHaveLength(1);
    expect(searchVoiceLibrary(voices, { q: "accent not recorded", country: "GB" })).toHaveLength(0);
  });

  test("a tone filter keeps only entries with that tone (VCTK carries none)", () => {
    const voices = [{ ...buildVoiceLibrary(entries).map(vctkEntry)[0]!, tone_tags: ["calm", "warm"] }, ...buildVoiceLibrary(entries).map(vctkEntry).slice(1)];
    expect(searchVoiceLibrary(voices, { tone: "warm" })).toHaveLength(1);
    expect(searchVoiceLibrary(voices, { tone: "deep" })).toHaveLength(0);
    expect(searchVoiceLibrary(voices, { q: "calm" })).toHaveLength(1);
  });

  test("a search word also matches the accent word (VOICE-BROWSER-02), same as the browser's filter", () => {
    const [first, ...rest] = buildVoiceLibrary(entries).map(vctkEntry);
    const voices = [{ ...first!, accent: { label: "Zorbian", verified: true } }, ...rest.map((v) => ({ ...v, accent: { label: "Other", verified: true } }))];
    expect(searchVoiceLibrary(voices, { q: "zorbian" }).map((v) => v.id)).toEqual([first!.id]);
  });
});

describe("voice library routes", () => {
  test("requires owner or admin and returns the catalog-backed library", async () => {
    const server = catalogServer();
    process.env.MAIPAI_VOICE_CATALOG_URL = `http://127.0.0.1:${server.port}/tree`;
    try {
      const owner = new TestClient();
      const setup = await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
      expect(setup.status).toBe(201);
      const add = await owner.post("/api/people", { displayName: "Alex", role: "adult", secret: "alexsecret1" });
      expect(add.status).toBe(201);
      const member = new TestClient();
      await member.post("/api/auth/verify-secret", { personId: (await add.json() as { id: string }).id, secret: "alexsecret1" });
      expect((await member.get("/api/voice/library")).status).toBe(403);
      const res = await owner.get("/api/voice/library");
      expect(res.status).toBe(200);
      const body = await res.json() as { voices: unknown[]; entries: Array<{ id: string; clip: { url: string }; source: { id: string } }> };
      expect(body.voices.length).toBe(3);
      expect(body.entries.length).toBe(3);
      expect(body.entries.every((e) => e.source.id === "vctk" && e.clip.url.startsWith("/api/voice/library/sample?path="))).toBe(true);
      expect(setup.status).toBe(201);
    } finally { server.stop(true); }
  });

  test("rejects non-VCTK and uncatalogued paths, then streams a real catalog sample", async () => {
    const cat = catalogServer();
    const sample = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(req) {
      return new Response(`sample:${new URL(req.url).pathname}`, { headers: { "content-type": "audio/wav" } });
    } });
    process.env.MAIPAI_VOICE_CATALOG_URL = `http://127.0.0.1:${cat.port}/tree`;
    process.env.MAIPAI_VOICE_SAMPLE_BASE = `http://127.0.0.1:${sample.port}/resolve/main`;
    try {
      const owner = new TestClient();
      await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
      expect((await owner.get("/api/voice/library/sample?path=expresso%2Fclip.wav")).status).toBe(400);
      expect((await owner.get("/api/voice/library/sample?path=vctk%2Fp999_023.wav")).status).toBe(404);
      const path = "vctk/p225_023.wav";
      const res = await owner.get(`/api/voice/library/sample?path=${encodeURIComponent(path)}`);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("audio/wav");
      expect(await res.text()).toContain("/resolve/main/vctk/p225_023.wav");
    } finally { cat.stop(true); sample.stop(true); }
  });

  test("choosing a library voice saves it as a home voice (the live engine cannot use an hf:// voice) and reuses it the second time", async () => {
    const cat = catalogServer();
    const sample = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch() { return new Response(new Uint8Array(2000), { headers: { "content-type": "audio/wav" } }); } });
    process.env.MAIPAI_VOICE_CATALOG_URL = `http://127.0.0.1:${cat.port}/tree`;
    process.env.MAIPAI_VOICE_SAMPLE_BASE = `http://127.0.0.1:${sample.port}/resolve/main`;
    try {
      const owner = new TestClient();
      const { person } = await (await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).json() as { person: { id: string } };
      const path = "vctk/p225_023.wav";
      expect((await owner.post("/api/voice/catalog/select", { path })).status).toBe(200);
      const voices = (await (await owner.get("/api/voice/cloned")).json() as { voices: Array<{ id: string; label: string }> }).voices;
      expect(voices).toHaveLength(1);
      const stored = async () => ((await (await owner.get(`/api/settings?scope=person:${person.id}`)).json()) as Array<{ key: string; value: unknown }>).find((row) => row.key === "tts.voice_id")?.value;
      expect(await stored()).toBe(voices[0]!.id);
      expect((await owner.post("/api/voice/catalog/select", { path })).status).toBe(200);
      expect((await (await owner.get("/api/voice/cloned")).json() as { voices: unknown[] }).voices).toHaveLength(1);
    } finally { cat.stop(true); sample.stop(true); }
  });
});
