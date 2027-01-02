import { afterEach, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { model, reset, station, tracks } from "./aistationSupport";

afterEach(reset);
type Row = { id: string; title: string; play_id: string; offline_line?: string; description?: string };

test("the hub lists a station under offline once its songs are saved, and not before", async () => {
  model();
  const made = await station(() => ({ items: tracks() }));
  const read = async () => (await (await made.owner.post("/api/plugins/audio/data/songs", { scope: "youtube-music-offline-stations" })).json()) as Row[];
  expect(await read()).toEqual([]);
  const copy = join(tmpdir(), "maipai-stationhub.m4a"); writeFileSync(copy, new Uint8Array([1, 2, 3]));
  __setStackClientForTests({ privacy: async () => ({ rows: [{ id: "youtube-read" }] }), submitJob: async (job: { input: { url: string } }) => { const id = job.input.url.split("v=")[1]!; return { id: `job-${id}`, kind: "media.fetch", state: "done", result: { items: [{ id, title: "Fixture", path: copy, ext: "m4a" }] } }; } } as never);
  expect((await made.owner.post(`/api/plugins/audio/youtube-music/offline/${tracks()[0]!.id}`, { station: true })).status).toBe(200);
  const rows = await read();
  expect(rows.map((row) => row.id)).toEqual([made.id]);
  expect(rows[0]!.play_id).toBe(`ytm-station:${made.id}`);
  expect(rows[0]!.offline_line).toMatch(/^\d+ songs? saved$/);
  expect((await (await made.child.post("/api/plugins/audio/data/songs", { scope: "youtube-music-offline-stations" })).json() as Row[])).toEqual([]);
});

test("the owner rewrites a station's description; nobody else can", async () => {
  model();
  const made = await station(() => ({ items: tracks() }));
  const write = (client: typeof made.owner, value: string) => client.post("/api/plugins/audio/youtube-music/save", { aiManage: true, action: "description", id: made.id, value });
  expect((await write(made.owner, "Slow songs for Sunday")).status).toBe(200);
  const header = await (await made.owner.post("/api/plugins/audio/data/songs", { scope: "youtube-music-station-header", id: made.id })).json() as Row;
  expect(header.description).toBe("Slow songs for Sunday");
  expect((await write(made.child, "Changed")).status).toBe(403);
});
