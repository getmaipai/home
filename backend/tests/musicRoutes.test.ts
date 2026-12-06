import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db, sqlite } from "@/db";
import { attachments, musicJobs, people } from "@/db/schema";
import { createHash } from "node:crypto";
import { nextHlc } from "@/lib/hlc";
import { resetDb } from "./reset-db";
import { TestClient } from "./client";
import { installFakeMusicStack, musicState, waitForMusic, LYRICS, testM4a } from "./musicFixture";
import { runGenerateMusic, runEditMusic, prepareMusicEdit } from "@/lib/music/tool";
import { musicForOutcomes } from "@/lib/composer";
import { __setMusicPollMsForTests, cancelMusicJob, getMusicJobFor, musicVersions, plainMusicFailure, resolveSongSource, resumeMusicJobs, startMusicJob, type MusicJob } from "@/lib/music/jobs";
import { sourceMusicJob } from "@/lib/music/jobs";
import { listConversationTurns } from "@/lib/conversationHistory";
import { commercialUseOf } from "@/lib/music/commercial";
import { MUSIC_NOTE, generationOf } from "@/lib/music/types";
import { COMMERCIAL_REFUSAL_LINE } from "@/lib/music/commercial";
import { invalidateSessionCacheForPerson } from "@/middleware/auth";
import { setHouseholdSettingValue } from "@/lib/settings";
import { __setMinorSongLanesForTests } from "@/lib/music/policy";
import { __setMusicStatusForTests, __setSoundStatusForTests, readyMusicStatusForTests, readySoundStatusForTests } from "@/lib/music/ready";
import { attachmentFilePath } from "@/lib/attachments";
import { existsSync, readFileSync, truncateSync, unlinkSync, writeFileSync } from "node:fs";
import { __setMusicFetchForTests, stemsAvailable } from "@/lib/music/stack";
import { liveJobs } from "@/lib/music/store";
import { __setMusicMixToolsForTests, __setMusicMixRunnerForTests } from "@/lib/music/mixParts";
import { __resetThrottleForTests } from "@/lib/secretThrottle";
import { saveClonedVoice } from "@/lib/clonedVoices";
import type { PersonRow } from "@/types";
function pcmFixture(samples: number[]): Uint8Array { const output = new Uint8Array(44 + samples.length * 2); const view = new DataView(output.buffer); const text = (at: number, value: string) => { for (let i = 0; i < value.length; i++) output[at + i] = value.charCodeAt(i); }; text(0, "RIFF"); view.setUint32(4, output.length - 8, true); text(8, "WAVE"); text(12, "fmt "); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 2, true); view.setUint32(24, 44100, true); view.setUint32(28, 176400, true); view.setUint16(32, 4, true); view.setUint16(34, 16, true); text(36, "data"); view.setUint32(40, samples.length * 2, true); samples.forEach((sample, i) => view.setInt16(44 + i * 2, sample, true)); return output; }
let fake: ReturnType<typeof installFakeMusicStack>;
beforeEach(() => { resetDb(); __resetThrottleForTests(); fake = installFakeMusicStack(); __setMusicMixToolsForTests({ afconvert: "/usr/bin/afconvert", ffmpeg: null }); __setMusicMixRunnerForTests(async (command) => { const output = command.at(-1)!; if (command.includes("WAVE")) writeFileSync(output, pcmFixture([12000, -12000])); else writeFileSync(output, new Uint8Array([0, 0, 0, 28, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20])); return true; }); });
afterEach(() => { __setMinorSongLanesForTests(null); fake.restore(); __setMusicMixRunnerForTests(null); __setMusicMixToolsForTests(null); });
async function owner() {
  const client = new TestClient(); expect((await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  return { client, actor: db.select().from(people).where(eq(people.displayName, "Sage")).get()! };
}
async function song(actor: PersonRow, temporary = false) {
  const state = musicState(actor, temporary);
  const outcome = await runGenerateMusic({ state, args: { description: "an original folk song", lyrics: LYRICS, title: "Pancakes" }, callId: "g", spoken: false });
  const id = musicForOutcomes([outcome])!.id;
  await waitForMusic(() => getMusicJobFor(actor, id)?.state === "done");
  return { state, job: getMusicJobFor(actor, id)! };
}
function entrances(job: MusicJob) {
  return [
    { path: "/api/music/status", method: "GET" }, { path: `/api/music/jobs/${job.id}`, method: "GET" },
    { path: `/api/music/jobs/${job.id}`, method: "DELETE" },
    { path: `/api/music/jobs/${job.id}/files/${job.fileId}`, method: "GET" },
    { path: `/api/music/jobs/${job.id}/use`, method: "POST", body: { file_id: job.fileId } },
    { path: `/api/music/files/${job.fileId}?purpose=commercial`, method: "GET" },
  ];
}
async function makeStems(client: TestClient, source: MusicJob) {
  const response = await client.post(`/api/music/jobs/${source.id}/stems`, { file_id: source.fileId });
  return { response, client };
}
describe("music routes", () => {
  test("a ready sound-effects model makes a sound through the sound route and the status says so (MP-07)", async () => {
    const { actor, client } = await owner();
    expect((await (await client.get("/api/music/status")).json() as { sound_model: boolean }).sound_model).toBe(false);
    __setSoundStatusForTests(readySoundStatusForTests());
    expect(await (await client.get("/api/music/status")).json()).toMatchObject({ sound_model: true, can_make_sound: true });
    const made = await client.post("/api/music/sounds", { description: "a door knock", seconds: 3 });
    expect(made.status).toBe(201);
    const card = await made.json() as { id: string; sound: { engine?: string } | null };
    expect(card.sound).toMatchObject({ engine: "sfx", loop: false });
    await waitForMusic(() => getMusicJobFor(actor, card.id)?.state === "done");
    expect(fake.sound.submitted).toHaveLength(1); expect(fake.submitted).toHaveLength(0);
    __setMusicStatusForTests(null);
    expect((await client.post("/api/music/sounds", { description: "a door knock" })).status).toBe(201);
    __setSoundStatusForTests(null);
    expect(await (await client.get("/api/music/status")).json()).toMatchObject({ sound_model: false, can_make_sound: false });
  });
  test("a thin sound request's card carries the person's own words in sound.asked, a detailed one does not (SOUND-PROMPT-01)", async () => {
    const { client } = await owner();
    __setSoundStatusForTests(readySoundStatusForTests());
    try {
      const thin = await (await client.post("/api/music/sounds", { description: "dog barking", seconds: 3 })).json() as { sound: { asked?: string } | null };
      expect(thin.sound?.asked).toBe("dog barking");
      const detailed = await (await client.post("/api/music/sounds", { description: "a large dog barking twice in a quiet kitchen at night, close to the microphone", seconds: 3 })).json() as { sound: { asked?: string } | null };
      expect(detailed.sound).not.toBeNull();
      expect(detailed.sound).not.toHaveProperty("asked");
    } finally { __setSoundStatusForTests(null); }
  });
  test("the music status names the engine state: ready, starting, not_installed or unreachable (UI-U6)", async () => {
    const { client } = await owner();
    const read = async () => await (await client.get("/api/music/status")).json() as { engine_state: string; can_make: boolean };
    __setMusicStatusForTests(readyMusicStatusForTests()); expect((await read()).engine_state).toBe("ready");
    __setMusicStatusForTests(null); expect((await read()).engine_state).toBe("unreachable");
    for (const state of ["not-installed", "off", "unsupported"]) { __setMusicStatusForTests(readyMusicStatusForTests({ state, available: false })); expect((await read()).engine_state).toBe("not_installed"); }
    __setMusicStatusForTests(readyMusicStatusForTests({ state: "loading", available: false }));
    expect(await read()).toMatchObject({ engine_state: "starting", can_make: false });
    __setMusicStatusForTests(undefined);
  });
  test("creates, saves idempotently, lists sounds, and keeps them out of song cards", async () => {
    const { actor, client } = await owner();
    const made = await client.post("/api/music/sounds", { description: "rain on a tin roof", seconds: 8, loop: true });
    expect(made.status).toBe(201);
    const card = await made.json() as { id: string; sound: { loop: boolean; surprise: boolean } | null };
    expect(card.sound).toMatchObject({ loop: true, surprise: false, trimTo: 8 });
    await waitForMusic(() => getMusicJobFor(actor, card.id)?.state === "done");
    const first = await client.post(`/api/music/sounds/${card.id}/save`, {});
    const second = await client.post(`/api/music/sounds/${card.id}/save`, {});
    expect(first.status).toBe(200); expect(second.status).toBe(200);
    const firstItem = (await first.json() as { item_id: string }).item_id;
    expect(firstItem).toBe((await second.json() as { item_id: string }).item_id);
    const sounds = await client.get("/api/music/sounds");
    expect(await sounds.json()).toMatchObject([{ id: firstItem, loop: true, file_id: getMusicJobFor(actor, card.id)!.fileId }]);
    expect(await (await client.get("/api/music/jobs")).json()).toEqual([]);
  });
  test("three takes: listed together, one kept and saved, the others deleted", async () => {
    const { actor, client } = await owner();
    const made = await client.post("/api/music/sounds", { description: "a door knock", seconds: 10, takes: 3 });
    expect(made.status).toBe(201);
    const card = await made.json() as { id: string; sound: { takes?: { group: string; index: number; total: number } | null } | null };
    const group = card.sound!.takes!.group;
    expect(card.sound!.takes).toMatchObject({ index: 0, total: 3 });
    await waitForMusic(() => getMusicJobFor(actor, card.id)?.state === "done" && fake.submitted.length === 3);
    let takes = await (await client.get(`/api/music/sounds/takes/${group}`)).json() as Array<{ job_id: string; state: string; saved: boolean }>;
    await waitForMusic(() => (takes.length === 3 && takes.every((take) => take.state === "done")) || (void client.get(`/api/music/sounds/takes/${group}`).then(async (r) => { takes = await r.json() as typeof takes; }), false));
    expect(takes).toHaveLength(3);
    const [keep, ...others] = takes;
    expect((await client.post(`/api/music/sounds/${keep!.job_id}/save`, {})).status).toBe(200);
    for (const other of others) expect((await client.post(`/api/music/jobs/${other.job_id}/delete`, {})).status).toBe(200);
    const after = await (await client.get(`/api/music/sounds/takes/${group}`)).json() as Array<{ job_id: string; saved: boolean }>;
    expect(after).toMatchObject([{ job_id: keep!.job_id, saved: true }]);
    expect((await client.get("/api/music/sounds/takes/not-a-group")).status).toBe(400);
  });
  test("adds a made sound to a song as a new version at a start time", async () => {
    const { actor, client } = await owner(); const { job: songJob } = await song(actor);
    const made = await (await client.post("/api/music/sounds", { description: "a door knock" })).json() as { id: string };
    await waitForMusic(() => getMusicJobFor(actor, made.id)?.state === "done");
    // The decoded song is three seconds of audio, so a start of one second is inside it.
    __setMusicMixRunnerForTests(async (command) => { const output = command.at(-1)!; if (command.includes("WAVE")) writeFileSync(output, pcmFixture(new Array(44100 * 2 * 3).fill(500))); else writeFileSync(output, new Uint8Array([0, 0, 0, 28, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20])); return true; });
    const added = await client.post(`/api/music/sounds/${made.id}/add-to-song`, { song_id: songJob.id, start_s: 1 });
    expect(added.status).toBe(200);
    expect(((await added.json()) as { versions: unknown[] }).versions).toHaveLength(2);
    expect((await client.post(`/api/music/sounds/${made.id}/add-to-song`, { song_id: songJob.id, start_s: -1 })).status).toBe(400);
    expect((await client.post(`/api/music/sounds/${made.id}/add-to-song`, { song_id: "mus-nope", start_s: 1 })).status).toBe(404);
  });
  test("music sound creation uses safety refusal and unavailable engine responses", async () => {
    const { actor, client } = await owner();
    db.update(people).set({ role: "child" }).where(eq(people.id, actor.id)); invalidateSessionCacheForPerson(actor.id);
    setHouseholdSettingValue("generation.music.enabled", false);
    expect((await client.post("/api/music/sounds", { description: "rain on a roof" })).status).toBe(403);
    setHouseholdSettingValue("generation.music.enabled", true);
    __setMusicStatusForTests(null);
    expect((await client.post("/api/music/sounds", { description: "rain on a roof" })).status).toBe(503);
  });
  test("lists the owner's songs newest first, and nobody else's", async () => {
    const { actor, client } = await owner(); const { job } = await song(actor);
    const mine = await (await client.get("/api/music/jobs")).json() as { id: string; title: string | null }[];
    expect(mine.map((card) => card.id)).toEqual([job.id]);
    expect(mine[0]!.title).toBe("Pancakes");
    const other = new TestClient();
    expect((await other.get("/api/music/jobs")).status).toBe(401);
  });
  test("a generated music file uses its gated media item for likes, Library rows, and history", async () => {
    const { actor, client } = await owner(); const { job } = await song(actor);
    const card = await (await client.get(`/api/music/jobs/${job.id}`)).json() as { versions: Array<{ id: string; media_id: string | null }> };
    const mediaId = card.versions[0]!.media_id;
    expect(mediaId).toMatch(/^media-/);
    if (!mediaId) throw new Error("The readable song version should have a media item id.");
    expect((await client.post("/api/plugins/audio/like", { media_id: mediaId, on: true })).status).toBe(200);
    const liked = await (await client.get("/api/media/collections?kind=liked")).json() as Array<{ items: Array<{ media_id: string }> }>;
    expect(liked[0]!.items.map((item) => item.media_id)).toContain(mediaId);
    const likedRows = await (await client.post("/api/plugins/audio/data/liked", {})).json() as Array<{ id: string }>;
    expect(likedRows.map((row) => row.id)).toContain(mediaId);
    expect((await client.put(`/api/media/progress/${mediaId}`, { position: { seconds: 30 }, duration_s: 120, event: "play", immediate: true })).status).toBe(200);
    const historyRows = await (await client.post("/api/plugins/audio/data/history", {})).json() as Array<{ id: string }>;
    expect(historyRows.map((row) => row.id)).toContain(mediaId);
  });
  test("deleting a song moves it to Trash, drops it from the list, and another person cannot", async () => {
    const { actor, client } = await owner(); const { job } = await song(actor);
    const stranger = new TestClient();
    expect((await stranger.post(`/api/music/jobs/${job.id}/delete`, {})).status).toBe(401);
    const response = await client.post(`/api/music/jobs/${job.id}/delete`, {});
    expect(response.status).toBe(200);
    expect((await response.json() as { deleted: number }).deleted).toBeGreaterThan(0);
    expect(await (await client.get("/api/music/jobs")).json()).toEqual([]);
    const row = db.select().from(attachments).where(eq(attachments.id, job.fileId!)).get()!;
    expect(row.deletedAt).not.toBeNull();
  });
  test("deleting a failed or stopped song, which has no file, removes it from the list", async () => {
    const { actor, client } = await owner();
    const now = new Date().toISOString();
    for (const [id, state] of [["failed-song", "failed"], ["stopped-song", "cancelled"]] as const) {
      db.insert(musicJobs).values({ id, personId: actor.id, conversationId: null, turnId: null, task: "text2music", request: JSON.stringify({ title: "Never made" }), state, progress: 0, createdAt: now, updatedAt: now, hlc: nextHlc() }).run();
    }
    expect((await (await client.get("/api/music/jobs")).json() as { id: string }[]).map((card) => card.id).sort()).toEqual(["failed-song", "stopped-song"]);
    for (const id of ["failed-song", "stopped-song"]) expect((await client.post(`/api/music/jobs/${id}/delete`, {})).status).toBe(200);
    expect(await (await client.get("/api/music/jobs")).json()).toEqual([]);
    expect((await client.get("/api/music/jobs/failed-song")).status).toBe(404);
  });
  test("splits the shown song and shows its stems as one card that steps through them in order", async () => {
    const { actor, client } = await owner(); const { job } = await song(actor);
    fake.stems = true;
    const { response } = await makeStems(client, job);
    expect(response.status).toBe(200);
    const card = await response.json() as { id: string; task: string };
    expect(card.task).toBe("stems");
    await waitForMusic(() => getMusicJobFor(actor, card.id)?.state === "done");
    const stemsCard = await (await client.get(`/api/music/jobs/${card.id}`)).json() as { versions: { id: string; label: string }[]; title: string };
    expect(stemsCard.versions.map((version) => version.label)).toEqual(["Vocals", "Drums"]);
    // The card opens on the first track, and the split is its own message: the chat lists one music card per turn, so it must not share the song's turn.
    expect((stemsCard as unknown as { current_id: string }).current_id).toBe((stemsCard.versions[0] as unknown as { file_id?: string; id: string }).file_id ?? stemsCard.versions[0]!.id);
    const stemJob = getMusicJobFor(actor, card.id)!;
    expect(stemJob.turnId).not.toBe(job.turnId);
    const history = listConversationTurns(actor, job.conversationId!);
    expect(history.ok && history.value.filter((turn) => turn.music?.id).map((turn) => turn.music!.id)).toEqual([job.id, card.id]);
  });
  test("splitting a song made here asks the Stack's generic stems job, names no model and reads availability from the jobs catalog", async () => {
    const { actor, client } = await owner(); const { job } = await song(actor);
    fake.stems = true;
    const { response } = await makeStems(client, job);
    expect(response.status).toBe(200);
    const card = await response.json() as { id: string };
    await waitForMusic(() => getMusicJobFor(actor, card.id)?.state === "done");
    expect(fake.catalogAudiences).toContain("adult");
    expect(fake.made).toHaveLength(1);
    const sent = fake.made[0]!;
    expect(sent).toMatchObject({ job: "stems", audience: "adult", stems: ["vocals", "drums", "bass", "other"] });
    expect(String(sent.song)).toStartWith("data:audio/mp4;base64,");
    expect(Object.keys(sent).sort()).toEqual(["audience", "job", "song", "stems"]);
    expect(fake.stemsRouteBodies).toEqual([]);
    expect(getMusicJobFor(actor, card.id)?.stackJob).toBe("stems-job");
    expect(readFileSync(new URL("../src/lib/music/stack.ts", import.meta.url), "utf8")).not.toContain("htdemucs");
  });
  test("a generic stems job that no part can run fails the split with the plain stems line", async () => {
    const { actor, client } = await owner(); const { job } = await song(actor);
    fake.stems = true; fake.makeRefusal = { status: 409, body: { code: "not_available", line: "No model that can split songs into parts is turned on and ready." } };
    const { response } = await makeStems(client, job);
    expect(response.status).toBe(200);
    const card = await response.json() as { id: string };
    await waitForMusic(() => getMusicJobFor(actor, card.id)?.state === "failed");
    expect(getMusicJobFor(actor, card.id)?.errorLine).toBe(plainMusicFailure("stems_unavailable"));
    expect(fake.made).toHaveLength(1);
  });
  test("splitting a file the person owns uses the stems route with no model named, never the generic job", async () => {
    const { actor, client } = await owner(); fake.stems = true;
    const file = await uploadAudio(client, "Garage Take.m4a");
    const response = await client.post("/api/music/stems/from-file", { file_id: file.id });
    expect(response.status).toBe(200);
    const card = await response.json() as { id: string };
    await waitForMusic(() => getMusicJobFor(actor, card.id)?.state === "done");
    expect(fake.made).toEqual([]);
    expect(fake.stemsRouteBodies).toHaveLength(1);
    expect(fake.stemsRouteBodies[0]).toMatchObject({ origin: "owned_file" });
    expect(Object.keys(fake.stemsRouteBodies[0]!).sort()).toEqual(["origin", "source", "source_sha256"]);
  });
  test("splitting a file the person owns forwards a chosen split model id untouched and rejects a malformed one", async () => {
    const { actor, client } = await owner(); fake.stems = true;
    const file = await uploadAudio(client, "Garage Take 2.m4a");
    const bad = await client.post("/api/music/stems/from-file", { file_id: file.id, model: "not a token!" });
    expect(bad.status).toBe(400);
    const response = await client.post("/api/music/stems/from-file", { file_id: file.id, model: "stack-given-id" });
    expect(response.status).toBe(200);
    const card = await response.json() as { id: string };
    await waitForMusic(() => getMusicJobFor(actor, card.id)?.state === "done");
    expect(fake.stemsRouteBodies).toHaveLength(1);
    expect(fake.stemsRouteBodies[0]).toMatchObject({ origin: "owned_file", model: "stack-given-id" });
  });
  test("stems availability follows the catalog's stems entry for each audience, and an unreadable catalog reads as not available", async () => {
    fake.stems = true;
    expect(await stemsAvailable("adult")).toBe(true);
    expect(await stemsAvailable("minor")).toBe(true);
    expect(fake.catalogAudiences).toEqual(["adult", "minor"]);
    fake.stems = false;
    expect(await stemsAvailable("adult")).toBe(false);
    __setMusicFetchForTests((async () => new Response("nope", { status: 500 })) as unknown as typeof fetch);
    expect(await stemsAvailable("adult")).toBe(false);
  });
  async function uploadAudio(client: TestClient, name: string, bytes: Uint8Array = new Uint8Array([...testM4a(), ...new TextEncoder().encode(`own-${name}`)]), type = "audio/mp4") {
    const form = new FormData(); form.set("file", new File([bytes], name, { type }));
    return (await (await client.postForm("/api/library/upload", form)).json()) as { id: string; kind: string };
  }
  const storedRequest = (id: string) => JSON.parse(db.select().from(musicJobs).where(eq(musicJobs.id, id)).get()!.request) as { stackBody?: { source?: string; source_ref?: { fileId: string; jobId?: string } } };
  test("stems job row holds no source bytes", async () => {
    const { actor, client } = await owner(); const { job } = await song(actor);
    fake.stems = true; fake.pollsToFinish = 1000;
    const { response } = await makeStems(client, job);
    const card = await response.json() as { id: string };
    const row = db.select().from(musicJobs).where(eq(musicJobs.id, card.id)).get()!;
    expect(row.request.length).toBeLessThan(5000);
    const body = JSON.parse(row.request).stackBody;
    expect(body.source).toBeUndefined();
    expect(body.source_ref).toEqual({ jobId: job.id, fileId: job.fileId });
    expect(body.source_sha256).toMatch(/^[0-9a-f]{64}$/);
    await waitForMusic(() => fake.made.length === 1);
    expect(String(fake.made[0]!.song)).toStartWith("data:audio/mp4;base64,");
  });
  test("owned file stems row is stripped and the Stack still gets the source", async () => {
    const { actor, client } = await owner(); fake.stems = true;
    const file = await uploadAudio(client, "Strip Take.m4a");
    const card = await (await client.post("/api/music/stems/from-file", { file_id: file.id })).json() as { id: string };
    await waitForMusic(() => getMusicJobFor(actor, card.id)?.state === "done");
    expect(Buffer.from(String(fake.stemsRouteBodies[0]!.source), "base64").subarray(0, testM4a().length)).toEqual(Buffer.from(testM4a()));
    const rows = db.select().from(musicJobs).all();
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(row.request.includes(String(fake.stemsRouteBodies[0]!.source).slice(0, 64))).toBe(false);
  });
  test("stems copies carry no stackBody", async () => {
    const { actor, client } = await owner(); const { job } = await song(actor);
    fake.stems = true; fake.allStems = true;
    const { response } = await makeStems(client, job);
    const card = await response.json() as { id: string };
    await waitForMusic(() => getMusicJobFor(actor, card.id)?.state === "done");
    const rows = db.select().from(musicJobs).all().filter((row) => row.task === "stems");
    expect(rows).toHaveLength(4);
    for (const row of rows) expect(JSON.parse(row.request).stackBody).toBeUndefined();
  });
  function queuedStemsRow(actor: PersonRow, source: MusicJob, sha256: string) {
    const now = new Date().toISOString(); const id = "mus-resume-stems";
    const stackBody = { task: "edit", caption: "", duration_s: 45, source_sha256: sha256, source_ref: { jobId: source.id, fileId: source.fileId! } };
    db.insert(musicJobs).values({ id, personId: actor.id, conversationId: source.conversationId, turnId: source.turnId, task: "stems", request: JSON.stringify({ description: "", title: "Pancakes", instrumental: false, seconds: 45, stackBody }), stackJob: null, state: "queued", stage: "queued", progress: 0, parentFileId: source.fileId, createdAt: now, updatedAt: now, hlc: nextHlc() }).run();
    return id;
  }
  test("resume after restart re-reads the source", async () => {
    const { actor } = await owner(); const { job } = await song(actor);
    fake.stems = true;
    const id = queuedStemsRow(actor, job, createHash("sha256").update(testM4a()).digest("hex"));
    resumeMusicJobs();
    await waitForMusic(() => fake.made.length === 1);
    expect(String(fake.made[0]!.song)).toStartWith("data:audio/mp4;base64,");
    expect(Buffer.from(String(fake.made[0]!.song).split(",")[1]!, "base64")).toEqual(Buffer.from(testM4a()));
    await waitForMusic(() => getMusicJobFor(actor, id)?.stackJob === "stems-job" || getMusicJobFor(actor, id)?.state !== "queued");
    expect(storedRequest(id).stackBody?.source).toBeUndefined();
  });
  test("missing source fails with source_not_made_here", async () => {
    const { actor } = await owner(); const { job } = await song(actor);
    fake.stems = true;
    const id = queuedStemsRow(actor, job, createHash("sha256").update(testM4a()).digest("hex"));
    unlinkSync(attachmentFilePath(db.select().from(attachments).where(eq(attachments.id, job.fileId!)).get()!.storagePath));
    resumeMusicJobs();
    await waitForMusic(() => getMusicJobFor(actor, id)?.state === "failed");
    expect(getMusicJobFor(actor, id)?.errorCode).toBe("source_not_made_here");
    expect(fake.made).toEqual([]);
  });
  test("a changed source fails with source_not_made_here", async () => {
    const { actor } = await owner(); const { job } = await song(actor);
    fake.stems = true;
    const id = queuedStemsRow(actor, job, "0".repeat(64));
    resumeMusicJobs();
    await waitForMusic(() => getMusicJobFor(actor, id)?.state === "failed");
    expect(getMusicJobFor(actor, id)?.errorCode).toBe("source_not_made_here");
    expect(fake.made).toEqual([]);
  });
  test("startMusicJob rejects a body with source", async () => {
    const { actor } = await owner();
    await expect(startMusicJob({ actor, conversationId: "c", turnId: "t", temporary: false, task: "trim", request: { description: "", title: "x", instrumental: false, seconds: 10 }, body: { task: "edit", caption: "", duration_s: 10, source: "AAAA" } as never })).rejects.toMatchObject({ code: "bad_source" });
  });
  test("splits an audio file the person owns: its own chat, stems marked as from an upload, never an edit source", async () => {
    const { actor, client } = await owner(); fake.stems = true;
    const file = await uploadAudio(client, "Garage Take.m4a");
    expect(file.kind).toBe("audio");
    const response = await client.post("/api/music/stems/from-file", { file_id: file.id });
    expect(response.status).toBe(200);
    const card = await response.json() as { id: string };
    await waitForMusic(() => getMusicJobFor(actor, card.id)?.state === "done");
    const stemsCard = await (await client.get(`/api/music/jobs/${card.id}`)).json() as { versions: { label: string }[]; title: string };
    expect(stemsCard.versions.map((version) => version.label)).toEqual(["Vocals", "Drums"]);
    expect(stemsCard.title).toBe("Garage Take (vocals)");
    const stemJob = getMusicJobFor(actor, card.id)!;
    const provenance = generationOf(db.select({ provenance: attachments.provenance }).from(attachments).where(eq(attachments.id, stemJob.fileId!)).get()!.provenance)!;
    expect(provenance).toMatchObject({ source_kind: "upload", parent_file_id: file.id, commercial_use: "unknown" });
    expect(commercialUseOf(stemJob.fileId!)).toBe("unknown");
    const edit = prepareMusicEdit(stemJob, { track: stemJob.fileId!, change: "trim", from_s: 0, to_s: 5 });
    expect(edit.ok).toBe(false);
    const history = listConversationTurns(actor, stemJob.conversationId!);
    expect(history.ok && history.value.map((turn) => (turn as unknown as { userText?: string }).userText)).toContain("Split: Garage Take");
    const stemOfStem = await client.post(`/api/music/jobs/${card.id}/stems`, { file_id: stemJob.fileId });
    expect(stemOfStem.status).toBe(404);
  });
  describe("a stems job that ends early leaves no half-saved stems", () => {
    const stemRows = () => db.select().from(musicJobs).all().filter((row) => row.request.includes("\"stemsOf\""));
    async function startSplit() {
      const { actor, client } = await owner(); fake.stems = true; fake.allStems = true; fake.pollsToFinish = 1000;
      const file = await uploadAudio(client, "Garage Take.m4a");
      const filesBefore = db.select().from(attachments).all().length;
      const card = await (await client.post("/api/music/stems/from-file", { file_id: file.id })).json() as { id: string };
      return { actor, card, filesBefore };
    }
    const expectNoStems = (actor: PersonRow, id: string, filesBefore: number) => {
      const job = getMusicJobFor(actor, id)!;
      expect(job.fileId).toBeNull();
      expect(job.request.stemsOf).toBeUndefined();
      expect(job.request.title).toBe("Garage Take");
      expect(db.select().from(attachments).all()).toHaveLength(filesBefore);
      expect(stemRows()).toEqual([]);
    };
    test("a failed second stem leaves no stem files or rows", async () => {
      const { actor, card, filesBefore } = await startSplit();
      fake.stemFiles.set("drums.m4a", new Uint8Array(40));
      fake.pollsToFinish = 1;
      await waitForMusic(() => getMusicJobFor(actor, card.id)?.state === "failed");
      expect(getMusicJobFor(actor, card.id)?.errorCode).toBe("bad_file");
      expectNoStems(actor, card.id, filesBefore);
    });
    test("a stem that cannot be fetched leaves no stem files or rows", async () => {
      const { actor, card, filesBefore } = await startSplit();
      const original = fake.stemFiles.get.bind(fake.stemFiles);
      fake.stemFiles.get = (key: string) => { if (key === "bass.m4a") throw new Error("connection lost"); return original(key); };
      fake.pollsToFinish = 1;
      await waitForMusic(() => getMusicJobFor(actor, card.id)?.state === "failed");
      expectNoStems(actor, card.id, filesBefore);
    });
    test("a stem cancelled midway leaves none", async () => {
      const { actor, card, filesBefore } = await startSplit();
      const original = fake.stemFiles.get.bind(fake.stemFiles);
      fake.stemFiles.get = (key: string) => { if (key === "drums.m4a") void cancelMusicJob(actor, card.id); return original(key); };
      fake.pollsToFinish = 1;
      await waitForMusic(() => getMusicJobFor(actor, card.id)?.state === "cancelled");
      await new Promise((resolve) => setTimeout(resolve, 100));
      expectNoStems(actor, card.id, filesBefore);
    });
  });
  test("revises an owned uploaded audio file through the normal edit job path", async () => {
    const { actor, client } = await owner();
    const file = await uploadAudio(client, "Garage Take.m4a");
    const response = await client.post(`/api/music/jobs/upload-${file.id}/revise`, { change: "make it reggae" });
    expect(response.status).toBe(404);
    const source = await resolveSongSource(actor, file.id, "conversation-unused");
    expect(source?.id).toBe(`upload-${file.id}`);
    expect(prepareMusicEdit(source!, { track: file.id, change: "remake", description: "make it reggae" }).ok).toBe(false);
  });
  test("uploaded-source revision requires audio ownership and remains adult only", async () => {
    const { actor, client } = await owner();
    const file = await uploadAudio(client, "Garage Take.m4a");
    const other = new TestClient();
    expect((await other.post(`/api/music/jobs/upload-${file.id}/revise`, { change: "make it reggae" })).status).toBe(401);
    expect((await client.post("/api/music/jobs/upload-file-missing/revise", { change: "make it reggae" })).status).toBe(404);
    db.update(people).set({ role: "teen" }).where(eq(people.id, actor.id)).run(); invalidateSessionCacheForPerson(actor.id);
    expect((await client.post(`/api/music/jobs/upload-${file.id}/revise`, { change: "make it reggae" })).status).toBe(403);
  });
  test("from-file edits start owned-file jobs and refuse unsafe sources", async () => {
    const { actor, client } = await owner();
    const file = await uploadAudio(client, "Garage Take.m4a");
    const missingStyle = await client.post("/api/music/from-file/edit", { file_id: file.id, change: "restyle" });
    expect(missingStyle.status).toBe(400);
    const unknown = await client.post("/api/music/from-file/edit", { file_id: file.id, change: "remake" });
    expect(unknown.status).toBe(400);
    fake.stems = true;
    for (const request of [
      { change: "restyle", style: "soft jazz" },
      { change: "restyle", style: "soft jazz", strength: 0.7 },
      { change: "instrumental" },
    ]) {
      const response = await client.post("/api/music/from-file/edit", { file_id: file.id, ...request });
      expect(response.status).toBe(200);
      const card = await response.json() as { id: string; task: string };
      expect(card.id).toBeTruthy();
      if (request.change !== "parts") await waitForMusic(() => getMusicJobFor(actor, card.id)?.state === "done");
      const created = getMusicJobFor(actor, card.id)!;
      expect(created.request.parts).toBeUndefined();
      expect(created.request.ownedFile).toBe(true);
      if (request.change === "restyle") expect(created.request.strength).toBe("strength" in request ? 0.7 : 0.6);
      const row = db.select().from(attachments).where(eq(attachments.id, created.fileId!)).get()!;
      expect(generationOf(row.provenance)?.source_kind).toBe("upload");
      expect(commercialUseOf(created.fileId!)).toBe("unknown");
      expect(fake.submitted.at(-1)?.origin).toBe("owned_file");
    }
    const stranger = new TestClient();
    const created = await client.post("/api/people", { displayName: "Riff", role: "adult", secret: "0000" });
    const otherPerson = await created.json() as { id: string };
    expect((await stranger.post("/api/auth/verify-secret", { personId: otherPerson.id, secret: "0000" })).status).toBe(200);
    expect((await stranger.post("/api/music/from-file/edit", { file_id: file.id, change: "restyle", style: "soft jazz" })).status).toBe(404);
    for (const role of ["teen", "child"] as const) {
      db.update(people).set({ role }).where(eq(people.id, actor.id)).run(); invalidateSessionCacheForPerson(actor.id);
      expect((await client.post("/api/music/from-file/edit", { file_id: file.id, change: "restyle", style: "soft jazz" })).status).toBe(403);
    }
  });
  test("from-file parts drop vocals starts a job for an owned upload", async () => {
    const { actor, client } = await owner(); const file = await uploadAudio(client, "Parts.m4a"); fake.stems = true; fake.allStems = true;
    const response = await client.post("/api/music/from-file/edit", { file_id: file.id, change: "parts", parts: { drop: ["vocals"] } });
    expect(response.status).toBe(200);
    const card = await response.json() as { id: string };
    expect(getMusicJobFor(actor, card.id)?.request).toMatchObject({ ownedFile: true, parts: { keep: ["drums", "bass", "other"], drop: ["vocals"] } });
    await waitForMusic(() => getMusicJobFor(actor, card.id)?.state === "done" || getMusicJobFor(actor, card.id)?.state === "failed");
    expect(getMusicJobFor(actor, card.id)?.state).toBe("done");
  });
  test("from-file stems starts a stems job for an owned upload", async () => {
    const { actor, client } = await owner(); const file = await uploadAudio(client, "Stems.m4a"); fake.stems = true;
    const response = await client.post("/api/music/from-file/edit", { file_id: file.id, change: "stems" });
    expect(response.status).toBe(200);
    const card = await response.json() as { id: string };
    expect(getMusicJobFor(actor, card.id)?.task).toBe("stems");
    await waitForMusic(() => getMusicJobFor(actor, card.id)?.state === "done");
  });
  test("from-file voice_swap starts one owned-file conversion job with the chosen voice", async () => {
    const { actor, client } = await owner(); const file = await uploadAudio(client, "Voice swap.m4a"); fake.stems = true; fake.allStems = true;
    const voice = saveClonedVoice(actor, "Nova", new Uint8Array([1, 2]), "audio/wav"); if (!voice.ok) throw new Error("voice setup failed");
    const response = await client.post("/api/music/from-file/edit", { file_id: file.id, change: "voice_swap", voice: voice.value.id });
    expect(response.status).toBe(200);
    const card = await response.json() as { id: string };
    expect(getMusicJobFor(actor, card.id)?.request).toMatchObject({ ownedFile: true, voiceSwap: { voiceId: voice.value.id } });
    await waitForMusic(() => getMusicJobFor(actor, card.id)?.state === "done");
    expect(generationOf(db.select().from(attachments).where(eq(attachments.id, getMusicJobFor(actor, card.id)!.fileId!)).get()!.provenance)?.source_kind).toBe("upload");
  });
  test("refuses to split a file that is not the person's own audio", async () => {
    const { actor, client } = await owner(); fake.stems = true;
    const picture = await uploadAudio(client, "Not music.txt", new TextEncoder().encode("hello"), "text/plain");
    expect((await client.post("/api/music/stems/from-file", { file_id: picture.id })).status).toBe(404);
    expect((await client.post("/api/music/stems/from-file", { file_id: "file-doesnotexist" })).status).toBe(404);
    const made = await song(actor);
    expect((await client.post("/api/music/stems/from-file", { file_id: made.job.fileId })).status).toBe(422);
    fake.stems = false;
    const file = await uploadAudio(client, "Garage Take.m4a");
    expect((await client.post("/api/music/stems/from-file", { file_id: file.id })).status).toBe(503);
  });
  test("refuses splitting a stem and reports an unavailable stem engine", async () => {
    const { actor, client } = await owner(); const { job } = await song(actor); fake.stems = true; const { response } = await makeStems(client, job);
    expect(response.status).toBe(200); const stemsCard = await response.json() as { id: string };
    await waitForMusic(() => getMusicJobFor(actor, stemsCard.id)?.state === "done");
    const stemJob = getMusicJobFor(actor, stemsCard.id)!;
    expect((await client.post(`/api/music/jobs/${stemJob.id}/stems`, { file_id: stemJob.fileId })).status).toBe(404);
    fake.stems = false;
    const unavailable = await client.post(`/api/music/jobs/${job.id}/stems`, { file_id: job.fileId });
    expect(unavailable.status).toBe(503);
    expect((await unavailable.json() as { error: string }).error).toContain("Try again");
  });
  test("every route requires authentication, and refuses a child, teen or guest even when they own the song", async () => {
    const { client, actor } = await owner(); const { job } = await song(actor);
    for (const route of entrances(job)) expect((await new TestClient().request(route.path, route)).status).toBe(401);
    __setMinorSongLanesForTests(true);
    for (const role of ["child", "teen", "guest"] as const) {
      db.update(people).set({ role }).where(eq(people.id, actor.id)).run(); invalidateSessionCacheForPerson(actor.id);
      for (const route of entrances(job)) {
        // CONTENT-POLICY-04: with the lanes open a teen or child reaches only the doors that show their own songs, and not a song the lane did not make
        // (this one was made as an adult): that is a 404, never the audio. Every other door is still closed to them.
        const own = role !== "guest" && /^\/api\/music\/jobs\/[^/]+(\/files\/[^/]+)?$/.test(route.path.split("?")[0]!) && ["GET", "DELETE"].includes(route.method);
        const status = route.path === "/api/music/status" && role !== "guest";
        expect((await client.request(route.path, route)).status).toBe(status ? 200 : own ? 404 : 403);
      }
    }
    // With the lanes closed (the seam) a minor is refused at every door, as before.
    __setMinorSongLanesForTests(false);
    for (const role of ["child", "teen"] as const) {
      db.update(people).set({ role }).where(eq(people.id, actor.id)).run(); invalidateSessionCacheForPerson(actor.id);
      for (const route of entrances(job)) expect((await client.request(route.path, route)).status).toBe(403);
    }
  });
  test("another adult, including an admin, cannot read, stop, select or export the owner's song", async () => {
    const { client, actor } = await owner(); const { job } = await song(actor);
    const created = await client.post("/api/people", { displayName: "Riff", role: "adult", secret: "0000" });
    const person = await created.json() as { id: string }; const other = new TestClient();
    expect((await other.post("/api/auth/verify-secret", { personId: person.id, secret: "0000" })).status).toBe(200);
    for (const role of ["adult", "admin"] as const) {
      db.update(people).set({ role }).where(eq(people.id, person.id)).run(); invalidateSessionCacheForPerson(person.id);
      for (const route of entrances(job).filter((r) => r.path !== "/api/music/status")) expect((await other.request(route.path, route)).status).toBe(404);
    }
  });
  test("the household switch closes making a song, not the owner's own existing songs", async () => {
    const { client, actor } = await owner(); const { job } = await song(actor);
    expect(setHouseholdSettingValue("generation.music.enabled", false).ok).toBe(true);
    expect((await client.get("/api/music/status")).status).toBe(403);
    for (const route of entrances(job).filter((r) => r.path !== "/api/music/status")) expect((await client.request(route.path, route)).status).toBe(200);
    const out = await runGenerateMusic({ state: musicState(actor), args: { description: "an original folk song" }, callId: "g", spoken: false });
    expect(JSON.stringify(out.result)).toContain("household_off");
  });
  test("the owner gets private title and lyrics, versions and Use this version; original files remain seekable", async () => {
    const { client, actor } = await owner(); const { state, job } = await song(actor);
    const outcome = await runEditMusic({ state, args: { track: "latest", change: "remake", bpm: 84 }, callId: "e", spoken: false });
    const id = musicForOutcomes([outcome])!.id; await waitForMusic(() => getMusicJobFor(actor, id)?.state === "done");
    const second = getMusicJobFor(actor, id)!;
    const card = await (await client.get(`/api/music/jobs/${job.id}`)).json() as { description: string; started_at: number; versions: { id: string; label: string; url: string }[]; current_id: string; lyrics: string; title: string; duration_s: number };
    expect(card).toMatchObject({ current_id: second.fileId, title: "Pancakes", description: "an original folk song", lyrics: LYRICS, duration_s: 52, started_at: Date.parse(job.createdAt) });
    expect(card.versions.map((v) => v.label)).toEqual(["Version 1", "Version 2"]);
    const use = await client.post(`/api/music/jobs/${id}/use`, { file_id: job.fileId });
    expect(use.status).toBe(200); expect((await use.json() as { current_id: string }).current_id).toBe(job.fileId!);
    expect(sourceMusicJob(actor, state.conversationId, "latest", false)?.fileId).toBe(job.fileId);
    const file = await client.get(`/api/music/jobs/${id}/files/${job.fileId}`, { Range: "bytes=4-11" });
    expect(file.status).toBe(206); expect(file.headers.get("content-range")).toBe("bytes 4-11/4096");
    expect(Array.from(new Uint8Array(await file.arrayBuffer()))).toEqual(Array.from(testM4a().subarray(4, 12)));
    expect((await client.get(card.versions[1]!.url)).status).toBe(200);
    expect((await client.get(card.versions[0]!.url, { Range: "bytes=5000-" })).status).toBe(416);
    expect((await client.get(card.versions[0]!.url, { Range: "bytes=-8" })).status).toBe(206);
    const unrelated = await song(actor);
    expect((await client.post(`/api/music/jobs/${id}/use`, { file_id: unrelated.job.fileId })).status).toBe(404);
  });
  test("commercial export checks the whole chain while personal download remains available", async () => {
    const { client, actor } = await owner(); const { job } = await song(actor);
    expect((await client.get(`/api/music/files/${job.fileId}?purpose=commercial`)).status).toBe(200);
    const row = db.select().from(attachments).where(eq(attachments.id, job.fileId!)).get()!;
    const note = JSON.parse(row.provenance.slice(MUSIC_NOTE.length)) as Record<string, unknown>;
    for (const commercial_use of ["personal_only", "unknown"]) {
      db.update(attachments).set({ provenance: MUSIC_NOTE + JSON.stringify({ ...note, commercial_use }) }).where(eq(attachments.id, job.fileId!)).run();
      const response = await client.get(`/api/music/files/${job.fileId}?purpose=commercial`);
      expect(response.status).toBe(409); expect(await response.json()).toEqual({ error: COMMERCIAL_REFUSAL_LINE });
      expect((await client.get(`/api/music/files/${job.fileId}`)).status).toBe(200);
    }
  });
  test("a running card carries the stage, progress, ETA and queue position", async () => {
    const { client, actor } = await owner(); fake.pollsToFinish = 1000; fake.queued = true;
    const out = await runGenerateMusic({ state: musicState(actor, true), args: { description: "a folk tune", lyrics: LYRICS }, callId: "g", spoken: false });
    const id = musicForOutcomes([out])!.id;
    const queued = await (await client.get(`/api/music/jobs/${id}`)).json() as { stage_label: string; stages: Array<{ id: string; label: string }> };
    expect(queued.stage_label).toBe("You are next.");
    expect(queued.stages).toEqual([
      { id: "queued", label: "Queued" }, { id: "model", label: "Loading" }, { id: "planning", label: "Planning" },
      { id: "making", label: "Making" }, { id: "mixing", label: "Mixing" }, { id: "finishing", label: "Finishing" },
    ]);
    fake.queued = false;
    await waitForMusic(() => getMusicJobFor(actor, id)?.state === "running");
    expect(await (await client.get(`/api/music/jobs/${id}`)).json()).toMatchObject({ state: "running", stage_label: "Planning", progress: 0.25, eta_seconds: 15, position: null });
    await client.request(`/api/music/jobs/${id}`, { method: "DELETE" });
  });
  test("Stop cancels the job and the Stack copy, while a finished job stays done", async () => {
    const { client, actor } = await owner(); const { job } = await song(actor, true);
    expect((await client.request(`/api/music/jobs/${job.id}`, { method: "DELETE" })).status).toBe(200);
    expect(getMusicJobFor(actor, job.id)?.state).toBe("done");
    fake.pollsToFinish = 1000;
    const out = await runGenerateMusic({ state: musicState(actor, true), args: { description: "a jazz tune", lyrics: LYRICS }, callId: "g", spoken: false });
    const id = musicForOutcomes([out])!.id;
    const res = await client.request(`/api/music/jobs/${id}`, { method: "DELETE" });
    expect(res.status).toBe(200); expect(getMusicJobFor(actor, id)?.state).toBe("cancelled");
  });
  test("the owner can still stop, read, play and download when the switch is off and the Stack is not ready", async () => {
    const { client, actor } = await owner(); const { job } = await song(actor);
    fake.pollsToFinish = 1000;
    const running = await runGenerateMusic({ state: musicState(actor), args: { description: "a second tune", lyrics: LYRICS }, callId: "g", spoken: false });
    const runningId = musicForOutcomes([running])!.id;
    setHouseholdSettingValue("generation.music.enabled", false); __setMusicStatusForTests(null);
    expect((await client.get(`/api/music/jobs/${job.id}`)).status).toBe(200);
    expect((await client.get(`/api/music/jobs/${job.id}/files/${job.fileId}`)).status).toBe(200);
    expect((await client.get(`/api/music/files/${job.fileId}`)).status).toBe(200);
    expect((await client.request(`/api/music/jobs/${runningId}`, { method: "DELETE" })).status).toBe(200);
    expect(getMusicJobFor(actor, runningId)?.state).toBe("cancelled");
    expect((await client.get("/api/music/status")).status).toBe(403);
  });
  test("Range slices come from the file after one integrity check, and a changed file is refused", async () => {
    const { client, actor } = await owner(); const { job } = await song(actor);
    const url = `/api/music/jobs/${job.id}/files/${job.fileId}`;
    const full = new Uint8Array(await (await client.get(url)).arrayBuffer()); expect(full.length).toBe(4096);
    const slice = await client.get(url, { Range: "bytes=100-199" });
    expect(slice.status).toBe(206); expect(new Uint8Array(await slice.arrayBuffer())).toEqual(full.subarray(100, 200));
    const row = db.select().from(attachments).where(eq(attachments.id, job.fileId!)).get()!;
    expect(existsSync(attachmentFilePath(row.storagePath))).toBe(true);
    truncateSync(attachmentFilePath(row.storagePath), 100);
    expect((await client.get(url, { Range: "bytes=0-9" })).status).toBe(404);
  });
});

describe("Make a song page routes", () => {
  test("makes a song in a chat of its own, then a changed title and words become a new version beside the old one", async () => {
    const { actor, client } = await owner();
    const made = await client.post("/api/music/songs", { idea: "a gentle folk song about pancakes", lyrics: LYRICS, title: "Pancakes", instrumental: false });
    expect(made.status).toBe(201);
    const card = await made.json() as { id: string; title: string | null };
    expect(card.title).toBe("Pancakes");
    await waitForMusic(() => getMusicJobFor(actor, card.id)?.state === "done");
    const job = getMusicJobFor(actor, card.id)!;
    const history = listConversationTurns(actor, job.conversationId!);
    expect(history.ok && history.value.filter((turn) => turn.music?.id).map((turn) => turn.music!.id)).toEqual([card.id]);
    const changed = await client.post(`/api/music/jobs/${card.id}/details`, { title: "Waffles", lyrics: `${LYRICS}\n[Outro]\nWaffles too` });
    expect(changed.status).toBe(200);
    await waitForMusic(() => musicVersions(actor, getMusicJobFor(actor, card.id)!).filter((v) => v.state === "done").length === 2);
    const after = await (await client.get(`/api/music/jobs/${card.id}`)).json() as { versions: unknown[]; title: string; lyrics: string };
    expect(after.versions.length).toBe(2);
    expect(after.title).toBe("Waffles");
    expect(after.lyrics).toContain("Waffles too");
    expect((await client.post(`/api/music/jobs/${card.id}/details`, {})).status).toBe(422);
  });
  test("the status lists the levels this person may ask for, and the page accepts tier, takes and seed", async () => {
    const { actor, client } = await owner();
    const status = await (await client.get("/api/music/status")).json() as { tiers: string[] };
    expect(status.tiers[0]).toBe("standard");
    const made = await client.post("/api/music/songs", { idea: "a gentle folk song about pancakes", lyrics: LYRICS, title: "Pancakes", takes: 2, seed: 4242, tier: "standard" });
    expect(made.status).toBe(201);
    const card = await made.json() as { id: string; takes: { total: number } | null };
    expect(card.takes?.total).toBe(2);
    expect(getMusicJobFor(actor, card.id)?.request.seed).toBe(4242);
    expect((await client.post("/api/music/songs", { idea: "a song about rain", tier: "gold" })).status).toBe(400);
  });
  test("says plainly what to do when no music model is installed", async () => {
    const { client } = await owner();
    __setMusicStatusForTests(null);
    const response = await client.post("/api/music/songs", { idea: "a song about rain" });
    expect(response.status).toBe(503);
    expect((await response.json() as { error: string }).error).toContain("No music model is installed");
    __setMusicStatusForTests(undefined);
  });
  test("a teen cannot make one from the page with the lanes closed; with them open the page makes one song through the lane's chokepoint", async () => {
    const { client, actor } = await owner();
    db.update(people).set({ role: "teen" }).where(eq(people.id, actor.id)).run(); invalidateSessionCacheForPerson(actor.id);
    __setMinorSongLanesForTests(false);
    expect((await client.post("/api/music/songs", { idea: "a song about rain" })).status).toBe(403);
    __setMinorSongLanesForTests(true);
    const refused = await client.post("/api/music/songs", { idea: "a song about rain", instrumental: true, takes: 2 });
    expect(refused.status).toBe(422);
  });
  test("the edit_music chat tool renames a song too (the same change the page's Edit tab makes)", async () => {
    const { actor } = await owner(); const { job } = await song(actor);
    const plan = prepareMusicEdit(job, { track: job.fileId!, change: "remake", title: "Waffles" });
    expect(plan.ok && plan.request.title).toBe("Waffles");
  });
  test("song list reads music_jobs and ownership in constant queries", async () => {
    const { client, actor } = await owner();
    type Card = { id: string };
    // The per-version lookups by file_id (the card's play and Library handles, in appHost) are outside this change and are not counted.
    const listCounting = async () => {
      const seen: string[] = [];
      const realQuery = sqlite.query.bind(sqlite); const realPrepare = sqlite.prepare.bind(sqlite);
      (sqlite as unknown as { query: unknown }).query = (sql: string) => { seen.push(sql); return realQuery(sql); };
      (sqlite as unknown as { prepare: unknown }).prepare = (sql: string) => { seen.push(sql); return realPrepare(sql); };
      try {
        const cards = await (await client.get("/api/music/jobs")).json() as Card[];
        return { cards, jobs: seen.filter((sql) => /from\s+"music_jobs"/i.test(sql) && !/"file_id" = \?/.test(sql)).length, own: seen.filter((sql) => /select\s+"id",\s*"provenance"/i.test(sql)).length };
      } finally {
        (sqlite as unknown as { query: unknown }).query = realQuery;
        (sqlite as unknown as { prepare: unknown }).prepare = realPrepare;
      }
    };
    for (let i = 0; i < 3; i++) await song(actor);
    const three = await listCounting();
    expect(three.cards).toHaveLength(3);
    for (let i = 0; i < 12; i++) await song(actor);
    const fifteen = await listCounting();
    expect(fifteen.cards).toHaveLength(15);
    expect(fifteen.jobs).toBeLessThanOrEqual(three.jobs); expect(fifteen.own).toBe(three.own);
    expect(fifteen.jobs).toBeLessThanOrEqual(3); expect(fifteen.own).toBe(1);
    const first = fifteen.cards[0]!;
    const baseline = await (await client.get(`/api/music/jobs/${first.id}`)).json() as Record<string, unknown>;
    expect(Object.keys(first)).toEqual(Object.keys(baseline));
  }, 60_000);
  test("an unchanged poll does not save or refresh the queue", async () => {
    const { actor } = await owner();
    __setMusicPollMsForTests(10);
    fake.pollsToFinish = 100_000;
    const out = await runGenerateMusic({ state: musicState(actor), args: { description: "a slow tune", lyrics: LYRICS }, callId: "g", spoken: false });
    const id = musicForOutcomes([out])!.id;
    await waitForMusic(() => getMusicJobFor(actor, id)?.state === "running");
    const stackId = getMusicJobFor(actor, id)!.stackJob!;
    const upserts: string[] = [];
    const realPrepare = sqlite.prepare.bind(sqlite); const realQuery = sqlite.query.bind(sqlite);
    const spy = (sql: string) => { if (/insert\s+into\s+"music_jobs"/i.test(sql)) upserts.push(sql); };
    (sqlite as unknown as { prepare: unknown }).prepare = (sql: string) => { spy(sql); return realPrepare(sql); };
    (sqlite as unknown as { query: unknown }).query = (sql: string) => { spy(sql); return realQuery(sql); };
    try {
      const start = fake.polls.get(stackId)!;
      await waitForMusic(() => fake.polls.get(stackId)! >= start + 5);
      expect(upserts.length).toBeLessThanOrEqual(2);
      // A stop written to the database elsewhere is adopted on the next unchanged poll, without a save.
      const before = upserts.length;
      const live = liveJobs.get(id)!;
      db.update(musicJobs).set({ state: "cancelled" }).where(eq(musicJobs.id, id)).run();
      await waitForMusic(() => live.state === "cancelled");
      expect(upserts.length).toBe(before);
    } finally {
      (sqlite as unknown as { prepare: unknown }).prepare = realPrepare;
      (sqlite as unknown as { query: unknown }).query = realQuery;
    }
  });
});
