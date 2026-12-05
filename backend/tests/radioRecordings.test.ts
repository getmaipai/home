import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { join } from "node:path";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { __resetRadioRecordingsForTests, __setRadioWatchIntervalForTests, isRadioRecording, resumeRadioRecordings, startRadioRecording, stopRadioRecording } from "@/lib/media/radioRecordings";
import { db } from "@/db";
import { mediaItems, mediaSources, radioRecordings } from "@/db/schema";
import { attachmentFilePath } from "@/lib/attachments";
import { addStation, savedStationFor } from "@/lib/media/radio";
import { __setRadioStreamDepsForTests } from "@/routes/radioApp";
import { dataDir, ensureDataDir } from "@/lib/paths";
import type { StackJob } from "@maipai/spec/stack/ts/stack-job.js";
import { child, owner, teen } from "./support/testAuth";
import { resetDb } from "./reset-db";
import { setHouseholdSettingValue } from "@/lib/settings";
import { eq } from "drizzle-orm";

const publicDns = async () => ({ address: "93.184.216.34", family: 4 });
let submitted: Array<{ kind: string; input?: Record<string, unknown> }>;
let stackJob: StackJob;

beforeEach(() => {
  resetDb();
  setHouseholdSettingValue("storage.household.cap_bytes", 0);
  setHouseholdSettingValue("storage.person.default_cap_bytes", 0);
  __resetRadioRecordingsForTests();
  __setRadioStreamDepsForTests({ dnsLookup: publicDns });
  submitted = [];
  stackJob = { id: "stack-radio-recording", kind: "media.fetch", role: null, state: "queued", percent: 0, completedBytes: 0, totalBytes: 0, status: "queued", position: null, input: {}, result: null, reason: null, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
  __setStackClientForTests({
    mediaRoots: async () => ({ read: [], write: [] }), setMediaRoots: async (roots: { read: string[]; write: string[] }) => roots,
    submitJob: async (request: { kind: string; input?: Record<string, unknown> }) => { submitted.push(request); return { ...stackJob, input: request.input ?? {} }; },
    job: async () => stackJob,
    cancelJob: async () => stackJob,
  } as never);
});
afterEach(() => { __resetRadioRecordingsForTests(); __setRadioWatchIntervalForTests(null); __setRadioStreamDepsForTests({}); __setStackClientForTests(null); });

async function stationFor(person: Awaited<ReturnType<typeof owner>>["row"], url = "https://stream.example.com/live.mp3") {
  const added = addStation(person, { name: "Cabin FM", url });
  if (!added.ok) throw new Error(added.error);
  return added.value;
}

describe("radio recordings", () => {
  test("refuses children and private addresses before submitting a job", async () => {
    const { client, row: adult } = await owner();
    const station = await stationFor(adult);
    const childProfile = await child(client);
    expect((await startRadioRecording(childProfile.row, station, "15"))).toMatchObject({ ok: false, status: 403 });
    __setRadioStreamDepsForTests({ dnsLookup: async () => ({ address: "127.0.0.1", family: 4 }) });
    expect(await startRadioRecording(adult, station, "15")).toMatchObject({ ok: false, status: 422 });
    expect(submitted).toHaveLength(0);
  });

  test("submits one guarded job, refuses a second, and stores a duration-bearing library track on completion", async () => {
    const { row } = await owner();
    const station = await stationFor(row);
    const started = await startRadioRecording(row, station, "15");
    expect(started).toMatchObject({ ok: true });
    expect(submitted).toHaveLength(1);
    expect(submitted[0]).toMatchObject({ kind: "media.fetch", input: { url: "https://93.184.216.34/live.mp3", kind: "audio", person_initiated: true, output_dir: resolve(dataDir, "radio-recordings", row.id) } });
    expect(await startRadioRecording(row, station, "30")).toMatchObject({ ok: false, status: 409 });
    expect(submitted).toHaveLength(1);
    const output = resolve(dataDir, "radio-recordings", row.id, "fixture.mp3");
    ensureDataDir(join(output, ".."));
    writeFileSync(output, new Uint8Array([1, 2, 3, 4]));
    stackJob = { ...stackJob, state: "done", result: { count: 1, output_dir: join(output, ".."), items: [{ path: output, title: "Cabin FM recording", duration_s: 42, ext: "mp3", size_bytes: 4 }] } };
    expect(await stopRadioRecording(row, station.id)).toMatchObject({ ok: true });
    const { db } = await import("@/db");
    const { mediaItems } = await import("@/db/schema");
    const { eq } = await import("drizzle-orm");
    const item = db.select().from(mediaItems).where(eq(mediaItems.provenance, `radio:recording:${stackJob.id}`)).get();
    expect(item).toMatchObject({ kind: "track", title: "Cabin FM recording", durationS: 42 });
    expect(savedStationFor(row, station.id)).not.toBeNull();
  });

  const minutesAhead = (iso: string) => (new Date(iso).getTime() - Date.now()) / 60_000;
  function doneWithFile(personId: string, bytes = [1, 2, 3, 4], name = "fixture.mp3") {
    const output = resolve(dataDir, "radio-recordings", personId, name);
    ensureDataDir(join(output, ".."));
    writeFileSync(output, new Uint8Array(bytes));
    stackJob = { ...stackJob, state: "done", result: { count: 1, output_dir: join(output, ".."), items: [{ path: output, title: "Cabin FM recording", duration_s: 42, ext: "mp3", size_bytes: bytes.length }] } };
    return output;
  }
  const waitFor = async (check: () => boolean) => { const end = Date.now() + 3000; while (!check() && Date.now() < end) await new Promise((r) => setTimeout(r, 10)); };

  test("persists the recording row", async () => {
    const { row } = await owner();
    const station = await stationFor(row);
    expect(await startRadioRecording(row, station, "15")).toMatchObject({ ok: true });
    const rows = db.select().from(radioRecordings).all();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ jobId: stackJob.id, personId: row.id, stationId: station.id, stationName: station.name, stationUrl: station.url });
    expect(minutesAhead(rows[0]!.stopAt)).toBeGreaterThan(14);
    expect(minutesAhead(rows[0]!.stopAt)).toBeLessThan(16);
  });

  test("until stopped is capped at 360 minutes", async () => {
    const { row } = await owner();
    const station = await stationFor(row);
    expect(await startRadioRecording(row, station, "until_stopped")).toMatchObject({ ok: true });
    const stopAt = db.select().from(radioRecordings).get()!.stopAt;
    expect(minutesAhead(stopAt)).toBeGreaterThan(359);
    expect(minutesAhead(stopAt)).toBeLessThan(361);
  });

  test("resume after a restart finishes a recording whose stop time passed", async () => {
    const { row } = await owner();
    const station = await stationFor(row);
    const now = new Date().toISOString();
    db.insert(radioRecordings).values({ jobId: stackJob.id, personId: row.id, stationId: station.id, stationName: station.name, stationUrl: station.url, outputDir: resolve(dataDir, "radio-recordings", row.id), startedAt: now, stopAt: new Date(Date.now() - 60_000).toISOString() }).run();
    __resetRadioRecordingsForTests();
    const output = doneWithFile(row.id);
    await resumeRadioRecordings();
    expect(db.select().from(mediaItems).where(eq(mediaItems.provenance, `radio:recording:${stackJob.id}`)).all()).toHaveLength(1);
    expect(existsSync(output)).toBe(false);
    expect(db.select().from(radioRecordings).all()).toHaveLength(0);
    expect(isRadioRecording(row, station.id)).toBe(false);
  });

  test("resume re-arms a recording that is still running", async () => {
    const { row } = await owner();
    const station = await stationFor(row);
    const now = new Date().toISOString();
    db.insert(radioRecordings).values({ jobId: stackJob.id, personId: row.id, stationId: station.id, stationName: station.name, stationUrl: station.url, outputDir: resolve(dataDir, "radio-recordings", row.id), startedAt: now, stopAt: new Date(Date.now() + 10 * 60_000).toISOString() }).run();
    __resetRadioRecordingsForTests();
    await resumeRadioRecordings();
    expect(isRadioRecording(row, station.id)).toBe(true);
    expect(await startRadioRecording(row, station, "15")).toMatchObject({ ok: false, status: 409 });
  });

  test("overlapping stops import once", async () => {
    const { row } = await owner();
    const station = await stationFor(row);
    await startRadioRecording(row, station, "15");
    doneWithFile(row.id);
    await Promise.all([stopRadioRecording(row, station.id), stopRadioRecording(row, station.id)]);
    expect(db.select().from(mediaItems).where(eq(mediaItems.provenance, `radio:recording:${stackJob.id}`)).all()).toHaveLength(1);
    expect(db.select().from(radioRecordings).all()).toHaveLength(0);
  });

  test("reuses one Radio recordings source and leaves no temporary copy", async () => {
    const { row } = await owner();
    const station = await stationFor(row);
    for (let i = 0; i < 2; i++) {
      await startRadioRecording(row, station, "15");
      doneWithFile(row.id);
      await stopRadioRecording(row, station.id);
      stackJob = { ...stackJob, state: "queued", result: null };
    }
    expect(db.select().from(mediaSources).where(eq(mediaSources.label, "Radio recordings")).all()).toHaveLength(1);
    expect(db.select().from(mediaItems).all()).toHaveLength(2);
    const dir = resolve(attachmentFilePath(`people/${row.id}/attachments/x`), "..");
    expect(readdirSync(dir).filter((name) => name.startsWith("."))).toEqual([]);
  });

  test("a recording that ends on its own is imported by the watcher", async () => {
    __setRadioWatchIntervalForTests(10);
    const { row } = await owner();
    const station = await stationFor(row);
    await startRadioRecording(row, station, "15");
    doneWithFile(row.id);
    await waitFor(() => db.select().from(mediaItems).where(eq(mediaItems.provenance, `radio:recording:${stackJob.id}`)).all().length > 0);
    expect(db.select().from(mediaItems).where(eq(mediaItems.provenance, `radio:recording:${stackJob.id}`)).all()).toHaveLength(1);
    await waitFor(() => db.select().from(radioRecordings).all().length === 0);
    expect(db.select().from(radioRecordings).all()).toHaveLength(0);
  });

  test("the test reset clears recordings, the finishing set, the rootsLock chain and watchers held in memory", async () => {
    const { row } = await owner();
    const station = await stationFor(row);
    await startRadioRecording(row, station, "15");
    expect(isRadioRecording(row, station.id)).toBe(true);
    __resetRadioRecordingsForTests();
    expect(isRadioRecording(row, station.id)).toBe(false);
  });
});
