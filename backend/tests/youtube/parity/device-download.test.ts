import { beforeEach, expect, test } from "bun:test";
import { __drainBackgroundWorkForTests as drain } from "@/lib/backgroundWork";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { setHouseholdSettingValue } from "@/lib/settings";
import { db } from "@/db";
import { mediaSources } from "@/db/schema";
import { fakeStack, household, savedVideo, VIDEO } from "../fixture";
import { resetDb } from "../../reset-db";

beforeEach(() => { resetDb(); setHouseholdSettingValue("youtube.enabled", true); });

test("device export returns the chosen format through a guarded app route", async () => {
  const { owner, child } = await household();
  await savedVideo(owner);
  const asked = fakeStack();
  const path = `/api/plugins/video/video/${VIDEO}/export`;
  expect([403, 404]).toContain((await child.client.post(path, { quality: "720" })).status);
  const response = await owner.post(path, { quality: "720" });
  expect(response.status).toBe(200);
  expect(response.headers.get("content-disposition")).toContain("attachment");
  expect(asked.map((item) => item.quality)).toEqual(["720"]);
});

test("save route honors selected quality and audio only, and refuses a child", async () => {
  const { owner, child } = await household();
  const asked = fakeStack();
  const path = "/api/plugins/video/follows";
  expect(await child.client.post(path, { url: `https://youtu.be/${VIDEO}`, auto: { quality_max_height: 480, save: "audio" } }).then((r) => r.status)).toBe(403);
  expect((await owner.post(path, { url: `https://youtu.be/${VIDEO}`, auto: { quality_max_height: 480, save: "audio" } })).status).toBe(202);
  await drain();
  expect(asked[0]).toMatchObject({ quality: "480", audio_only: true });
});

test("active downloads expose Stack progress and cancel through guarded app routes", async () => {
  const { owner, child } = await household();
  let getJob!: () => void;
  let started!: () => void;
  const entered = new Promise<void>((resolve) => { started = resolve; });
  let polls = 0;
  const cancelled: string[] = [];
  __setStackClientForTests({
    privacy: async () => ({ rows: [{ id: "youtube-read" }] }),
    submitJob: async () => ({ id: "held-job", kind: "media.fetch", state: "running", reason: null }),
    job: async () => { polls++; started(); return { id: "held-job", kind: "media.fetch", state: "running", reason: null, percent: 37, bytes: 1234, total_bytes: 5000 }; },
    cancelJob: async (id: string) => { cancelled.push(id); getJob(); return { id, kind: "media.fetch", state: "cancelled", reason: "cancelled" }; },
    releaseMediaOutput: async () => ({ released: true }),
  } as never);
  const follow = await owner.post("/api/plugins/video/follows", { url: `https://youtu.be/${VIDEO}` });
  await entered;
  const { id } = await follow.json() as { id: string };
  const listPath = "/api/plugins/video/downloads";
  expect((await child.client.get(listPath)).status).toBe(403);
  expect((await owner.get(listPath).then(async (r) => ({ status: r.status, rows: await r.json() })))).toMatchObject({ status: 200, rows: [{ source_id: id, percent: 37, bytes: 1234, total_bytes: 5000 }] });
  expect((await child.client.post(`${listPath}/${id}/cancel`, {})).status).toBe(403);
  expect((await owner.post(`${listPath}/${id}/cancel`, {})).status).toBe(200);
  await drain();
  expect(cancelled).toEqual(["held-job"]);
  expect(polls).toBeGreaterThan(0);
  expect(db.select().from(mediaSources).get()?.id).toBe(id);
});
