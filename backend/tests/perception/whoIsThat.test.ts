import { fetchCommonsFile } from "@/lib/perception/castSource";
// PERCEPT-28 part 3: who is that? Every dependency is injected, so these tests need no network and no models.
import { expect, test } from "bun:test";
import sharp from "sharp";
import { whoIsThat, type WhoIsThatDeps } from "@/lib/perception/whoIsThat";
import { castOf } from "@/lib/perception/castSource";
import type { PersonRow } from "@/types";

const DIM = 16;
const vec = (hot: number) => Float32Array.from({ length: DIM }, (_, i) => (i === hot ? 1 : 0));

const actor = { id: "person-sage", role: "owner", displayName: "Sage" } as unknown as PersonRow;

/** Two cast faces at a known distance from the face on the screen (vec(1)): one matches it exactly, the other sits 53 degrees away. */
const closeFace = vec(1);
const farFace = Float32Array.from({ length: DIM }, (_, i) => (i === 1 ? 0.6 : i === 3 ? 0.8 : 0));

/** A real little picture, so the PNG step has something to read without any model. */
const pictureBytes = (): Promise<Uint8Array> => sharp({ create: { width: 24, height: 24, channels: 3, background: "#7f8fa6" } }).png().toBuffer().then((buffer) => new Uint8Array(buffer));

type Calls = { classify: number; recall: number; castOf: string[]; headshot: string[]; faceOf: number; remember: Array<[string, Float32Array]>; maySearch: number };
const freshCalls = (): Calls => ({ classify: 0, recall: 0, castOf: [], headshot: [], faceOf: 0, remember: [], maySearch: 0 });

function depsFor(calls: Calls, options: { said?: string | null; remembered?: { name: string; similarity: number } | null; cast?: Array<{ name: string; face: Float32Array }>; seenFace?: Float32Array | null; keep?: boolean } = {}): WhoIsThatDeps {
  const cast = options.cast ?? [];
  const seen = options.seenFace ?? vec(1);
  return {
    classify: async () => { calls.classify += 1; return options.said === undefined ? "media" : options.said; },
    recall: (face) => { calls.recall += 1; void face; return options.remembered ?? null; },
    castOf: async (title) => { calls.castOf.push(title); return cast.map((entry) => entry.name); },
    headshot: async (name) => {
      calls.headshot.push(name);
      const index = cast.findIndex((entry) => entry.name === name);
      if (index === -1) return null;
      const picture = new Uint8Array(4);
      picture[0] = index + 1;
      return picture;
    },
    faceOf: async (picture) => {
      calls.faceOf += 1;
      // The first call is the screen itself; later calls are headshots, tagged by their first byte.
      if (calls.faceOf === 1) return options.seenFace === null ? null : seen;
      return cast[picture[0]! - 1]!.face;
    },
    remember: (name, face) => { calls.remember.push([name, face]); },
    maySearch: () => { calls.maySearch += 1; return true; },
  };
}

test("a child is told an adult has to ask, and no dependency runs", async () => {
  const calls = freshCalls();
  const answer = await whoIsThat({ actor, band: "child", title: "Blade Runner 2049", picture: await pictureBytes(), keep: true }, depsFor(calls));
  expect(answer.toLowerCase()).toContain("adult");
  expect(calls).toEqual({ classify: 0, recall: 0, castOf: [], headshot: [], faceOf: 0, remember: [], maySearch: 0 });
});

test("a private screen names nobody and calls nothing further", async () => {
  const calls = freshCalls();
  const answer = await whoIsThat({ actor, band: "adult", title: "Blade Runner 2049", picture: await pictureBytes(), keep: true }, depsFor(calls, { said: "private" }));
  expect(answer.toLowerCase()).toContain("not look like a media screen");
  expect(calls.recall).toBe(0);
  expect(calls.castOf).toEqual([]);
  expect(calls.headshot).toEqual([]);
  expect(calls.faceOf).toBe(0);
  expect(calls.remember).toEqual([]);
});

test("an unsure screen is treated as private", async () => {
  const calls = freshCalls();
  const answer = await whoIsThat({ actor, band: "adult", title: "Severance", picture: await pictureBytes(), keep: true }, depsFor(calls, { said: "I am not sure" }));
  expect(answer.toLowerCase()).toContain("not look like a media screen");
  expect(calls.faceOf).toBe(0);
});

test("a match from the cast of the title names the person", async () => {
  const calls = freshCalls();
  const deps = depsFor(calls, { cast: [{ name: "Nova Reed", face: closeFace }, { name: "Marlow Quinn", face: farFace }] });
  const answer = await whoIsThat({ actor, band: "adult", title: "Severance", picture: await pictureBytes(), keep: true }, deps);
  expect(answer).toBe("That looks like Nova Reed.");
  expect(calls.castOf).toEqual(["Severance"]);
  expect(calls.headshot).toEqual(["Nova Reed", "Marlow Quinn"]);
  expect(calls.remember.map(([name]) => name)).toEqual(["Nova Reed"]);
});

test("a remembered performer ends the look without a search", async () => {
  const calls = freshCalls();
  const deps = depsFor(calls, { remembered: { name: "Sage Marlow", similarity: 0.9 }, cast: [{ name: "Nova Reed", face: vec(2) }] });
  expect(await whoIsThat({ actor, band: "adult", title: "Severance", picture: await pictureBytes(), keep: true }, deps)).toBe("That looks like Sage Marlow.");
  expect(calls.castOf).toEqual([]);
});

test("no face on the screen says so", async () => {
  const calls = freshCalls();
  const deps = depsFor(calls, { seenFace: null });
  const answer = await whoIsThat({ actor, band: "adult", title: "Severance", picture: await pictureBytes(), keep: true }, deps);
  expect(answer.toLowerCase()).toContain("cannot see a face");
  expect(calls.recall).toBe(0);
});

test("keep false stores nothing", async () => {
  const calls = freshCalls();
  const deps = depsFor(calls, { cast: [{ name: "Nova Reed", face: closeFace }, { name: "Marlow Quinn", face: farFace }] });
  const answer = await whoIsThat({ actor, band: "adult", title: "Severance", picture: await pictureBytes(), keep: false }, deps);
  expect(answer).toBe("That looks like Nova Reed.");
  expect(calls.remember).toEqual([]);
});

/** A fake Wikidata: the search lists a song and then the series, the series item carries two cast ids, and one of them was born last year. */
function wikidataStub(birthYear: number) {
  const urls: string[] = [];
  const fetchJson = async (url: string): Promise<unknown> => {
    urls.push(url);
    if (url.includes("wbsearchentities")) {
      return { search: [
        { id: "Q7777", label: "Severance", description: "song by Nova" },
        { id: "Q11425", label: "Severance", description: "television series" },
      ] };
    }
    if (url.includes("ids=Q11425&props=claims")) {
      return { entities: { Q11425: { claims: { P161: [
        { mainsnak: { datavalue: { value: { id: "Q2001" } } } },
        { mainsnak: { datavalue: { value: { id: "Q2002" } } } },
        { mainsnak: { datavalue: { value: { id: "Q2003" } } } },
      ] } } } };
    }
    return { entities: {
      Q2001: { labels: { en: { value: "Nova Reed" } }, claims: { P18: [{ mainsnak: { datavalue: { value: "Nova Reed 2026.jpg" } } }], P569: [{ mainsnak: { datavalue: { value: { time: "+1980-04-02T00:00:00Z" } } } }] } },
      Q2002: { labels: { en: { value: "Marlow Quinn" } }, claims: { P18: [{ mainsnak: { datavalue: { value: "Marlow Quinn.png" } } }], P569: [{ mainsnak: { datavalue: { value: { time: `+${birthYear}-01-15T00:00:00Z` } } } }] } },
      Q2003: { labels: { en: { value: "Nameless Entry" } }, claims: { P569: [{ mainsnak: { datavalue: { value: { time: "+1971-01-15T00:00:00Z" } } } }] } },
    } };
  };
  return { fetchJson, urls };
}

test("castOf reads a fake Wikidata answer and drops a minor", async () => {
  const { fetchJson, urls } = wikidataStub(new Date().getFullYear() - 10);
  const cast = await castOf("Severance", fetchJson);
  // Marlow Quinn was born ten years ago, so they are out of the cast list.
  expect(cast).toEqual(["Nova Reed"]);
  // Three calls: the search, the series item's cast list, then the performers' labels, pictures and birth dates.
  expect(urls).toHaveLength(3);
  expect(urls[0]).toContain("wbsearchentities");
  expect(urls[1]).toContain("ids=Q11425");
  expect(urls[2]).toContain("Q2001%7CQ2002%7CQ2003");
});

test("castOf keeps an adult born long ago and skips a show whose hit is not a series", async () => {
  const { fetchJson } = wikidataStub(1962);
  expect(await castOf("Severance", fetchJson)).toEqual(["Nova Reed", "Marlow Quinn"]);
});
test("a headshot follows Commons redirects to the upload host and nowhere else", async () => {
  const hops: string[] = [];
  const to = (location: string) => new Response(null, { status: 302, headers: { location } });
  const good = await fetchCommonsFile("https://commons.wikimedia.org/wiki/Special:FilePath/a.jpg", async (url) => (hops.push(url), url.includes("thumb.") ? new Response("x") : to(url.includes("upload.") ? "https://thumb.wikimedia.org/a.jpg" : "https://upload.wikimedia.org/a.jpg")));
  expect(good?.status).toBe(200);
  expect(hops).toEqual(["https://commons.wikimedia.org/wiki/Special:FilePath/a.jpg", "https://upload.wikimedia.org/a.jpg", "https://thumb.wikimedia.org/a.jpg"]);
  expect(await fetchCommonsFile("https://commons.wikimedia.org/x", async () => to("https://example.com/a.jpg"))).toBeNull();
  expect(await fetchCommonsFile("https://commons.wikimedia.org/x", async () => to("http://upload.wikimedia.org/a.jpg"))).toBeNull();
});
