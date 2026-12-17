import { beforeEach, describe, expect, test } from "bun:test";
import { clearNowPlaying, noteNowPlaying } from "@/lib/music/heardSong";
import { whatIsPlaying, type PlayerState } from "@/lib/perception/whatIsPlaying";

const tv: PlayerState = { entity_id: "media_player.den_tv", state: "playing", attributes: { media_title: "The Long Harbor", media_series_title: "Marsh Lane", friendly_name: "Den TV" } };
const idle: PlayerState = { entity_id: "media_player.kitchen", state: "idle", attributes: { media_title: "Old Song" } };
const players = (...list: PlayerState[]) => ({ readPlayers: async () => list });
let n = 0;
const device = () => `robot-playing-${++n}`;

describe("what is playing (PERCEPT-22)", () => {
  test("Home's own player wins", async () => {
    const id = device();
    noteNowPlaying(id, { title: "Blue Lantern", artist: "Nova" });
    expect(await whatIsPlaying(id, players(tv))).toEqual({ title: "Blue Lantern", artist: "Nova", from: "home" });
    clearNowPlaying(id);
    expect((await whatIsPlaying(id, players(tv)))?.from).toBe("home_assistant");
  });
  test("a playing Home Assistant player gives its title and series", async () => {
    expect(await whatIsPlaying(device(), players(idle, tv))).toEqual({ title: "The Long Harbor", series: "Marsh Lane", player: "Den TV", from: "home_assistant" });
  });
  test("nothing playing, no title, two different titles, or no Home Assistant says null", async () => {
    expect(await whatIsPlaying(device(), players(idle))).toBeNull();
    expect(await whatIsPlaying(device(), players({ ...tv, attributes: {} }))).toBeNull();
    expect(await whatIsPlaying(device(), players(tv, { ...tv, entity_id: "media_player.b", attributes: { media_title: "Other" } }))).toBeNull();
    expect(await whatIsPlaying(device(), { readPlayers: async () => { throw new Error("offline"); } })).toBeNull();
  });
});
