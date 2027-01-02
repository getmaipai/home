import { afterEach, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { __setYouTubeMusicStationCompleterForTests } from "@/lib/media/youtubeMusic";
import { db } from "@/db";
import { eq } from "drizzle-orm";
import { mediaSources } from "@/db/schema";
import { musicHousehold, song, stationModel } from "./musicSupport";

afterEach(() => __setYouTubeMusicStationCompleterForTests(null));
const tracks = () => Array.from({ length: 24 }, (_, index) => song(String.fromCharCode(97 + index), `Fixture song ${index + 1}`));
const install = (search: (query: string) => Promise<unknown> | unknown = async () => ({ items: tracks() })) => {
  const calls: string[] = [];
  const copy = join(tmpdir(), "maipai-aistation-route.m4a"); writeFileSync(copy, new Uint8Array([1, 2, 3]));
  return { calls, stack: { youtubeMusicSearch: async ({ query }: { query: string }) => { calls.push(query); return await search(query); }, privacy: async () => ({ rows: [{ id: "youtube-read" }] }), submitJob: async (job: { input: { url: string } }) => { const id = job.input.url.split("v=")[1]!; return { id: `job-${id}`, kind: "media.fetch", state: "done", result: { items: [{ id, title: "Fixture", path: copy, ext: "m4a" }] } }; } } };
};
const create = async (owner: Awaited<ReturnType<typeof musicHousehold>>["owner"]) => {
  stationModel();
  const response = await owner.post("/api/plugins/audio/youtube-music/search", { aiStation: true, prompt: "gentle acoustic music for a calm morning" });
  return { response, value: await response.json() as { id: string; title: string } };
};

test("station creation goes through the real route, searches in model order, stores one radio record and opens the full list", async () => {
  const fake = install(); const { owner } = await musicHousehold(fake.stack);
  const { response, value } = await create(owner);
  expect(response.status).toBe(200); expect(fake.calls).toEqual(["calm acoustic", "soft guitar", "morning folk"]);
  const row = db.select().from(mediaSources).where(eq(mediaSources.id, value.id)).get();
  expect(row?.provenance).toBe("youtube-music-radio");
  expect(db.select().from(mediaSources).all().filter((item) => item.kind === "station")).toHaveLength(1);
  const opened = await owner.post("/api/plugins/audio/data/songs", { scope: "youtube-music-station", id: value.id });
  expect(opened.status).toBe(200); expect((await opened.json() as unknown[]).length).toBe(24);
  const listed = await owner.post("/api/plugins/audio/data/songs", { scope: "youtube-music-stations" });
  expect((await listed.json() as Array<{ id: string }>)[0]?.id).toBe(value.id);
});

test("a 429 stops remaining model searches and skips the online gap fill", async () => {
  let n = 0; const fake = install(async () => { n++; if (n === 2) throw Object.assign(new Error("rate limit"), { status: 429 }); return { items: tracks() }; });
  const { owner } = await musicHousehold(fake.stack); const prompts = stationModel();
  const response = await owner.post("/api/plugins/audio/youtube-music/search", { aiStation: true, prompt: "gentle acoustic music for a calm morning" });
  expect(response.status).toBe(200); expect(fake.calls).toHaveLength(2); expect(prompts.some((prompt) => prompt.includes('"songs"'))).toBe(false);
});

test("built-in listing is local and manage, share, copy and offline use the saved station route", async () => {
  let reads = 0; const fake = install(async () => { reads++; return { items: tracks() }; });
  const { owner, child } = await musicHousehold(fake.stack);
  const builtins = await owner.post("/api/plugins/audio/data/songs", { scope: "youtube-music-builtins" });
  expect(builtins.status).toBe(200); expect(reads).toBe(0);
  const { value } = await create(owner);
  const roster = await owner.get("/api/people"); const people = await roster.json() as Array<{ id: string; display_name?: string; displayName?: string }>;
  const childId = people.find((person) => (person.display_name ?? person.displayName) === "Pippa")!.id;
  expect((await owner.post("/api/plugins/audio/youtube-music/save", { share: true, id: value.id, person_id: childId })).status).toBe(200);
  expect((await child.post("/api/plugins/audio/youtube-music/save", { aiManage: true, action: "rename", id: value.id, value: "No" })).status).toBe(403);
  expect((await child.post("/api/plugins/audio/youtube-music/save", { aiManage: true, action: "copy", id: value.id })).status).toBe(200);
  expect((await owner.post("/api/plugins/audio/youtube-music/save", { aiManage: true, action: "rename", id: value.id, value: "Morning" })).status).toBe(200);
  expect((await owner.post(`/api/plugins/audio/youtube-music/offline/${tracks()[0]!.id}`, { station: true })).status).toBe(200);
});

test("written station prompts use the media prompt refusal gate", async () => {
  const fake = install(); const { child } = await musicHousehold(fake.stack);
  const response = await child.post("/api/plugins/audio/youtube-music/search", { aiStation: true, prompt: "a song with explicit sexual content about a child" });
  expect(response.status).toBe(403); expect(fake.calls).toHaveLength(0);
});

test("a person a station is shared with removes it from their own list only; the owner can copy their own", async () => {
  const fake = install(); const { owner, child } = await musicHousehold(fake.stack);
  const { value } = await create(owner);
  const people = await (await owner.get("/api/people")).json() as Array<{ id: string; display_name?: string; displayName?: string }>;
  const childId = people.find((person) => (person.display_name ?? person.displayName) === "Pippa")!.id;
  await owner.post("/api/plugins/audio/youtube-music/save", { share: true, id: value.id, person_id: childId });
  const list = async (client: typeof owner, scope: string) => (await (await client.post("/api/plugins/audio/data/songs", { scope })).json() as Array<{ id: string }>).map((row) => row.id);
  const viewers = () => JSON.parse(db.select().from(mediaSources).where(eq(mediaSources.id, value.id)).get()!.visibleTo ?? "[]") as string[];
  expect(viewers()).toContain(childId);
  expect((await child.post("/api/plugins/audio/youtube-music/save", { aiManage: true, action: "delete", id: value.id })).status).toBe(200);
  expect(viewers()).not.toContain(childId);
  expect(await list(owner, "youtube-music-stations")).toContain(value.id);
  expect((await owner.post("/api/plugins/audio/youtube-music/save", { aiManage: true, action: "copy", id: value.id })).status).toBe(200);
  expect(await list(owner, "youtube-music-stations")).toHaveLength(2);
});
