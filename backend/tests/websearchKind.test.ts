import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { resetDb } from "./reset-db";
import { TestClient } from "./client";
import { db } from "@/db";
import { people } from "@/db/schema";
import { __resetRateLimiterForTests } from "@/lib/rateLimiter";
import { __resetSearchCacheForTests } from "@/lib/packageHost";
import { __setMusicBrainzClientForTests, createMusicBrainzClient } from "@/lib/media/musicbrainzMatch";
import { setHouseholdSettingValue } from "@/lib/settings";
import { runPlugin } from "@/lib/plugins";

let asked: string[] = [];

beforeEach(() => {
  resetDb();
  __resetRateLimiterForTests();
  __resetSearchCacheForTests();
  asked = [];
  const fetchStub = (async (input: string | URL | Request) => {
    asked.push(new URL(input instanceof Request ? input.url : String(input)).searchParams.get("query") ?? "");
    return Response.json({ recordings: [{ id: "mbid-1", title: "Blue Train", "artist-credit": [{ artist: { name: "John Coltrane" } }] }] });
  }) as typeof fetch;
  __setMusicBrainzClientForTests(createMusicBrainzClient({ fetch: fetchStub, minGapMs: 0 }));
});
afterEach(() => { __setMusicBrainzClientForTests(null); });

describe("the websearch tool's kind argument", () => {
  test("kind music reaches MusicBrainz through the tool", async () => {
    await new TestClient().post("/api/auth/setup", { displayName: "Marlow", secret: "correcthorse" });
    const adult = db.select().from(people).all()[0]!;
    // A closed local port: web search is set up, and a music search the typed source answers never needs it.
    setHouseholdSettingValue("search.searxng_url", "http://127.0.0.1:9");
    const out = await runPlugin("websearch", adult, { expression: "Blue Train", kind: "music" });
    expect(out.ok).toBe(true);
    expect(asked).toEqual(["Blue Train"]);
    expect(JSON.stringify(out)).toContain("MusicBrainz");
  });
});
