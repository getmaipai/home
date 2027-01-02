import { afterEach, expect, test } from "bun:test";
import { writeDjLine } from "@/lib/music/djLines";
import { model, reset, station, tracks } from "./aistationSupport";

afterEach(reset);

test("the DJ choice is kept per station and decides whether lines are prepared", async () => {
  model();
  const made = await station(() => ({ items: tracks() }));
  const prepare = () => made.owner.post("/api/music/dj/prepare", { after: "ytm:fixsonga000", next: [], station_id: made.id });
  for (const [choice, status] of [["off", 204], ["full", 202], ["minimal", 202]] as const) {
    expect((await made.owner.post("/api/plugins/audio/youtube-music/save", { aiManage: true, action: "dj", id: made.id, value: choice })).status).toBe(200);
    expect(made.saved().dj).toBe(choice);
    expect((await prepare()).status).toBe(status);
  }
});

test("the DJ writer is given the station's name and mode", async () => {
  let asked = "";
  await writeDjLine({ position: "intro", prev: null, next: { title: "First song", artist: "Fixture Artist" }, factPrev: null, factNext: null, bio: null, stationName: "Quiet Morning", personName: "Sage", angle: "a relaxed introduction", mode: "minimal" }, async (_role, messages) => {
    asked = String(messages[1]?.content ?? "");
    return { ok: true, value: { text: "First song by Fixture Artist", finish_reason: "stop", model: "fixture" } } as never;
  });
  expect(asked).toContain("Quiet Morning");
  expect(asked).toContain("Mode: minimal");
});
