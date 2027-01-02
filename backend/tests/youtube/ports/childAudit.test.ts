// YTPORT-01: a child is refused on every YouTube list read. The scopes are read out of the source, so a new one has to
// be listed here (and so tried as a child) before it ships. Byte routes are audited in childGate.test.ts.
import { beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { resetDb } from "../../reset-db";
import { CHANNEL_ID, VIDEO, enable, fakeStack, household, rows } from "../browseFixtures";

beforeEach(() => { resetDb(); __setStackClientForTests(null); });

function scopesInSource(): string[] {
  const found = new Set<string>();
  for (const file of ["src/routes/mediaApps.ts", "src/lib/media/youtubeApp.ts", "src/lib/media/youtubeBrowse.ts"]) {
    for (const match of readFileSync(resolve(import.meta.dir, "../../..", file), "utf8").matchAll(/"(youtube-[a-z-]+)"/g)) found.add(match[1]!);
  }
  return [...found].filter((scope) => !scope.startsWith("youtube-music") && scope !== "youtube-").sort();
}

const PARAMS = { q: VIDEO, id: VIDEO, value: VIDEO, channel: CHANNEL_ID, query: "garden" };
const WORDS = ["Garden tour", "Quick seed", "Lovely beds"];

test("the scope list is the one the source holds", () => {
  expect(scopesInSource().length).toBeGreaterThan(20);
});

test("a child gets no upstream video from any YouTube list scope", async () => {
  const { owner, child } = await household(); enable(); fakeStack();
  // An adult has looked first, so the video is known to Home: a child asking about it must still get nothing.
  await rows(owner, { scope: "youtube-search", q: "garden" });
  const leaked: string[] = [];
  for (const scope of scopesInSource()) {
    for (const extra of [PARAMS, { ...PARAMS, q: CHANNEL_ID, id: CHANNEL_ID }]) {
      const body = JSON.stringify(await rows(child.client, { scope, ...extra }));
      // An echo of the asked id in a control row is not a leak: look for the fixture's own words.
      const hit = WORDS.find((word) => body.includes(word));
      if (hit) leaked.push(`${scope}: ${hit}`);
    }
  }
  expect(leaked).toEqual([]);
});

test("the same reads show an adult the fixture, so an empty child answer means refused", async () => {
  const { owner } = await household(); enable(); fakeStack();
  await rows(owner, { scope: "youtube-search", q: "garden" });
  const seen: string[] = [];
  for (const scope of scopesInSource()) {
    const body = JSON.stringify(await rows(owner, { scope, ...PARAMS }));
    if (body.includes("Garden tour") || body.includes("Lovely beds")) seen.push(scope);
  }
  expect(seen).toContain("youtube-search");
  expect(seen).toContain("youtube-comments");
});
