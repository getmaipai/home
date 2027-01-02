// YTM-03: an online song plays as an audio-only session; the next queued song can be prepared, and its session is reused.
import { expect, test } from "bun:test";
import { setHouseholdSettingValue } from "@/lib/settings";
import { API } from "./musicSupport";
import { A, B, searched } from "./onlineSupport";

test("one session per song: the prepared next song is not opened again when it plays", async () => {
  const { owner, sessions } = await searched();
  const playing = await owner.request(`${API}/stream/${A}`);
  expect(playing.status).toBe(307);
  expect(playing.headers.get("location")).toContain(`/api/youtube/video/${A}/signed/`);
  expect((await owner.post(`${API}/prepare/${B}`, {})).status).toBe(204);
  expect(sessions()).toBe(2);
  expect((await owner.request(`${API}/stream/${B}`)).status).toBe(307);
  expect(sessions()).toBe(2);
});

test("nothing is prepared with YouTube off, and a child cannot prepare a song", async () => {
  const { owner, child, sessions } = await searched();
  expect((await child.post(`${API}/prepare/${A}`, {})).status).toBe(404);
  setHouseholdSettingValue("youtube.enabled", false);
  expect((await owner.post(`${API}/prepare/${A}`, {})).status).toBe(204);
  expect(sessions()).toBe(0);
});

test("a video's signed address needs the Video grant even when the same id is a known song", async () => {
  const { owner } = await searched();
  const me = await (await owner.request("/api/auth/me")).json() as { person?: { id: string }; id?: string };
  const person = me.person?.id ?? me.id!;
  const played = await (await owner.post(`/api/youtube/video/${A}/play`, {})).json() as { tracks: Array<{ url: string }> };
  const song = (await owner.request(`${API}/stream/${A}`)).headers.get("location")!;
  expect((await owner.post("/api/grants", { person, action: "use:video", effect: "deny" })).status).toBe(201);
  expect((await owner.request(played.tracks[0]!.url)).status).toBe(404);
  expect((await owner.request(song)).status).not.toBe(404);
});
