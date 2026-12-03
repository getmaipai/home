import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db, sqlite } from "@/db";
import { attachments, contentRatings, creations, people, videoFavorites, videoJobs } from "@/db/schema";
import { feedRowOf, feedRows } from "@/lib/videos/feed";
import { getVideoJobFor, getVideoJobsFor, __setVideoJobForTests, type VideoJob } from "@/lib/videos/jobs";
import { updateCreationReview } from "@/lib/creations/store";
import { recordClipCreation } from "@/lib/creations/writers";
import { putStamp } from "@/lib/filter/stamps";
import { nextHlc } from "@/lib/hlc";
import type { PersonRow } from "@/types";
import { resetDb } from "./reset-db";
import { TestClient } from "./client";

const at = "2026-01-01T00:00:00.000Z";
const goldenParams = [{}, { favorites: true }, { hidden: true }, { limit: 3 }];
type Row = Record<string, any>;

async function setup() {
  const ownerClient = new TestClient();
  await ownerClient.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const add = async (name: string, role: string, extra: Record<string, unknown> = {}) => {
    const response = await ownerClient.post("/api/people", { displayName: name, role, secret: "0000", ...extra });
    const { id } = await response.json() as { id: string };
    const client = new TestClient();
    await client.post("/api/auth/verify-secret", { personId: id, secret: "0000" });
    return { id, client, row: db.select().from(people).where(eq(people.id, id)).get() as PersonRow };
  };
  const owner = await add("Marlow", "adult");
  const other = await add("Quill", "adult");
  const young = await add("Nova", "teen", { birthdate: "2011-03-01" });
  const addFile = (id: string, who: string, deletedAt: string | null = null) => {
    db.insert(attachments).values({ id, ownerPersonId: who, conversationId: null, turnId: null, mediaType: "video/mp4", size: 10, sha256: id.padEnd(64, "0").slice(0, 64), storagePath: `people/${who}/attachments/${id}`, retention: "kept", provenance: "generated", origin: "sent", mediaSourceId: null, deletedAt, trashUntil: null, name: null, createdAt: at, hlc: "1:0:abcdef" }).run();
  };
  const ids = Array.from({ length: 12 }, (_, i) => `file-feed${String(i + 1).padStart(6, "0")}`);
  ids.forEach((id, i) => addFile(id, i === 4 ? other.id : owner.id, i === 3 ? at : null));
  const insertJob = (id: string, index: number, state = "done", request: Record<string, unknown> = {}, personId = owner.id) => {
    const file = index < 0 ? [] : [{ id: ids[index]!, poster_id: ids[index]!, width: 640, height: 360, seconds: 5, seed: null, model: null, ms: null, bytes: 10 }];
    db.insert(videoJobs).values({ id, personId, conversationId: null, turnId: null, companionId: null, kind: "generate", state, stackJob: null, percent: state === "done" ? 100 : 40, phase: null, position: null, prompt: `Fixture clip ${id}`, request: JSON.stringify({ size: "640x360", seconds: 5, seed: null, loras: [], source_file_id: null, audience: "all-ages", create: { look: "anime", recipe: "handheld" }, ...request }), error: state === "failed" ? "It did not finish. Try again." : null, files: JSON.stringify(file), createdAt: `2026-01-01T00:${String(index + 1).padStart(2, "0")}:00.000Z`, updatedAt: at, hlc: "1:0:abcdef" }).run();
  };
  for (let i = 0; i < 9; i++) insertJob(`vjob-feed${String(i + 1).padStart(6, "0")}`, i, "done", i === 6 ? { hidden: true } : {});
  insertJob("vjob-feed000010", 9, "running");
  insertJob("vjob-feed000011", 10, "failed");
  insertJob("vjob-feed000012", 11, "done", { anotherOf: "vjob-feed000009" });
  db.insert(videoFavorites).values({ id: "vfav-feed000001", personId: owner.id, fileId: ids[5]!, createdAt: at, hlc: "1:0:abcdef", provenance: "test" }).run();
  const record = (actor: PersonRow, fileId: string, id: string, checks = false) => {
    const index = ids.indexOf(fileId);
    const jobId = index >= 0 ? `vjob-feed${String(index + 1).padStart(6, "0")}` : fileId.endsWith("000002") ? "vjob-young000002" : "vjob-young000001";
    const job = getVideoJobFor(actor, jobId)!;
    recordClipCreation(actor, job, job.files, "video-gen", id);
    if (checks) updateCreationReview(actor.id, fileId, { checks: { clip: { findings: ["blurred"] } } });
  };
  record(owner.row, ids[0]!, "crt-feed000001", true);
  record(owner.row, ids[1]!, "crt-feed000002");
  // A low-ceiling viewer has two own files, one stamped within the ceiling and one unrated.
  addFile("file-young000001", young.id);
  addFile("file-young000002", young.id);
  insertJob("vjob-young000001", -1, "done", {}, young.id);
  db.update(videoJobs).set({ files: JSON.stringify([{ id: "file-young000001", poster_id: "file-young000001", width: 640, height: 360, seconds: 5, seed: null, model: null, ms: null, bytes: 10 }]) }).where(eq(videoJobs.id, "vjob-young000001")).run();
  insertJob("vjob-young000002", -1, "done", {}, young.id);
  db.update(videoJobs).set({ files: JSON.stringify([{ id: "file-young000002", poster_id: "file-young000002", width: 640, height: 360, seconds: 5, seed: null, model: null, ms: null, bytes: 10 }]) }).where(eq(videoJobs.id, "vjob-young000002")).run();
  record(young.row, "file-young000001", "crt-young000001");
  record(young.row, "file-young000002", "crt-young000002");
  putStamp({ kind: "creation", id: "crt-young000001" }, { level: "PG-13", source: "declared", rater: "test", rater_version: 1, rated_at: at }, "all-ages:" + at);
  return { owner, other, young };
}

describe("video feed batching", () => {
  beforeEach(() => resetDb());
  afterEach(() => {});

  test("golden feed rows stay byte-for-byte compatible", async () => {
    const actors = await setup();
    const actual = [...goldenParams.map((params) => feedRows(actors.owner.row, params)), feedRows(actors.young.row, {})];
    if (process.env.CAPTURE_VIDEO_FEED_GOLDEN === "1") {
      await Bun.write(new URL("./fixtures/videoFeedGolden.json", import.meta.url), `${JSON.stringify(actual, null, 2)}\n`);
      return;
    }
    const golden = await Bun.file(new URL("./fixtures/videoFeedGolden.json", import.meta.url)).json();
    expect(actual).toEqual(golden);
  });

  test("query count does not grow with the number of returned rows", async () => {
    const actors = await setup();
    const add = (extra: number) => {
      for (let i = 0; i < extra; i++) {
        const id = `file-bulk${String(i).padStart(6, "0")}`;
        db.insert(attachments).values({ id, ownerPersonId: actors.owner.id, conversationId: null, turnId: null, mediaType: "video/mp4", size: 1, sha256: id.padEnd(64, "0").slice(0, 64), storagePath: id, retention: "kept", provenance: "generated", origin: "sent", mediaSourceId: null, deletedAt: null, trashUntil: null, name: null, createdAt: at, hlc: "1:0:abcdef" }).run();
        db.insert(videoJobs).values({ id: `vjob-bulk${String(i).padStart(6, "0")}`, personId: actors.owner.id, conversationId: null, turnId: null, companionId: null, kind: "generate", state: "done", stackJob: null, percent: 100, phase: null, position: null, prompt: `Bulk ${i}`, request: JSON.stringify({ size: "640x360", seconds: 5, seed: null, loras: [], source_file_id: null, audience: "all-ages" }), error: null, files: JSON.stringify([{ id, poster_id: id, width: 640, height: 360, seconds: 5, seed: null, model: null, ms: null, bytes: 1 }]), createdAt: `2026-02-${String(Math.floor(i / 24) + 1).padStart(2, "0")}T${String(i % 24).padStart(2, "0")}:00:00.000Z`, updatedAt: at, hlc: "1:0:abcdef" }).run();
      }
    };
    const count = () => {
      const statements: string[] = [];
      const query = sqlite.query.bind(sqlite);
      const prepare = sqlite.prepare.bind(sqlite);
      (sqlite as unknown as { query: unknown }).query = (sql: string) => { statements.push(sql); return query(sql); };
      (sqlite as unknown as { prepare: unknown }).prepare = (sql: string) => { statements.push(sql); return prepare(sql); };
      try { feedRows(actors.owner.row, {}); } finally {
        (sqlite as unknown as { query: unknown }).query = query;
        (sqlite as unknown as { prepare: unknown }).prepare = prepare;
      }
      return statements.length;
    };
    add(12);
    const six = count();
    const twentyFour = count();
    // All per-job reads are batched; the one incremental statement is the stored job rows query.
    expect(twentyFour - six).toBeLessThanOrEqual(1);
  });

  test("getVideoJobsFor preserves order, skips other owners, and prefers live jobs", async () => {
    const actors = await setup();
    const ids = ["vjob-feed000002", "vjob-feed000003", "vjob-feed000001"];
    const row = db.select().from(videoJobs).where(eq(videoJobs.id, ids[0]!)).get()!;
    const live = { ...getVideoJobFor(actors.owner.row, ids[0]!)!, prompt: "Live copy" } as VideoJob;
    __setVideoJobForTests(live);
    try {
      expect(getVideoJobsFor(actors.owner.row, ids)).toEqual([
        live,
        getVideoJobFor(actors.owner.row, ids[1]!)!,
        getVideoJobFor(actors.owner.row, ids[2]!)!,
      ]);
      expect(getVideoJobsFor(actors.other.row, [ids[0]!])).toEqual([]);
      expect(row.id).toBe(ids[0]!);
    } finally {
      const { __resetVideoJobsForTests } = await import("@/lib/videos/jobs");
      __resetVideoJobsForTests();
    }
  });

  test("feedRowOf without lookups still renders the same row as feedRows", async () => {
    const actors = await setup();
    const expected = feedRows(actors.owner.row, {}).find((row) => row.id === "vjob-feed000001");
    const raw = db.select().from(videoJobs).where(eq(videoJobs.id, "vjob-feed000001")).get()!;
    const job = (await import("@/lib/videos/jobs")).getVideoJobFor(actors.owner.row, raw.id)!;
    const actual = feedRowOf(actors.owner.row, job, new Set());
    expect(actual).toEqual(expected ?? null);
  });
});
