import { afterEach, expect, test } from "bun:test";
import { model, reset, station, tracks } from "./aistationSupport";

afterEach(reset);
type Tile = { id: string; title: string; color: string; station: string };

test("a station's colour is chosen from swatches, kept, and shown on its cover", async () => {
  model();
  const made = await station(() => ({ items: tracks() }));
  const read = async <T>(scope: string) => (await (await made.owner.post("/api/plugins/audio/data/songs", { scope, id: made.id })).json()) as T;
  const choose = (client: typeof made.owner, value: string) => client.post("/api/plugins/audio/youtube-music/save", { aiManage: true, action: "color", id: made.id, value });
  const before = await read<Tile[]>("youtube-music-station-colors");
  expect(before.length).toBeGreaterThanOrEqual(6);
  expect(before.every((tile) => /^#[0-9a-f]{6}$/.test(tile.color) && tile.station === made.id)).toBe(true);
  expect((await choose(made.owner, "teal")).status).toBe(200);
  expect((await read<Tile[]>("youtube-music-station-colors")).filter((tile) => tile.title.includes("chosen")).map((tile) => tile.id)).toEqual(["teal"]);
  const header = await read<{ thumbnail: string }>("youtube-music-station-header");
  expect(header.thumbnail).toBe("/api/plugins/audio/youtube-music/art/station-color-teal");
  const art = await made.owner.get(header.thumbnail);
  expect(art.status).toBe(200);
  expect(art.headers.get("content-type")).toBe("image/svg+xml");
  expect(await art.text()).toContain(before.find((tile) => tile.id === "teal")!.color);
  expect((await choose(made.owner, "not-a-colour")).status).toBe(403);
  expect((await choose(made.child, "rose")).status).toBe(403);
});
