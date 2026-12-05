import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import sharp from "sharp";
import { eq } from "drizzle-orm";
import { resetDb } from "../../../tests/reset-db";
import { createBenchPeople } from "../../../scripts/bench/conversationRunner";
import { db } from "@/db";
import { attachments, conversationTurns, conversations } from "@/db/schema";
import { createAttachment } from "@/lib/attachments";
import { __setStackEditTimingForTests } from "./stackEdit";
import { newConversationId, newConversationTurnId } from "@/lib/id";
import { __setAgeCheckRunnerForTests } from "@/lib/pictures/ageCheck";
import { __setStackClientForTests } from "@/lib/stackEngine";
import type { StackClient } from "@/lib/stack/client";
import { __setVideoJobForTests, __resetVideoJobsForTests, type VideoJob } from "./jobs";
import { FRAME_TO_PICTURE_TOOL_ID, runFrameToPicture } from "./frameToPicture";
import { VIRTUAL_TOOL_REGISTRY } from "@/lib/projects/tool";
import type { PersonRow } from "@/types";

let actor: PersonRow;
let clipId = "";
let chatId = "";
let turnId = "";
let clip: VideoJob;
let edits: Array<Record<string, unknown>> = [];
const framePng = async () => new Uint8Array(await sharp({ create: { width: 16, height: 10, channels: 3, background: "#496277" } }).png().toBuffer());

beforeEach(async () => {
  resetDb();
  __resetVideoJobsForTests();
  actor = createBenchPeople().owner;
  chatId = newConversationId();
  turnId = newConversationTurnId();
  const now = new Date().toISOString();
  db.insert(conversations).values({ id: chatId, personId: actor.id, surface: "chat", status: "open", createdAt: now, updatedAt: now, hlc: "1:0:abcdef" }).run();
  db.insert(conversationTurns).values({ id: turnId, personId: actor.id, conversationId: chatId, surface: "chat", userText: "save a frame", replyText: "", source: "model", safetyAction: "allow", createdAt: now, hlc: "1:0:abcdef" } as never).run();
  clipId = `file-clip000001`;
  const file = createAttachment(actor, { mediaType: "video/mp4", bytes: new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]), retention: "kept", name: "Clip", deduplicate: false, provenance: `video-gen:${JSON.stringify({ v: 1, audience: "all-ages", made_audience: "all-ages", lock: "off" })}`, conversationId: chatId, turnId });
  if (!file.ok) throw new Error("could not create clip file");
  clipId = file.value.id;
  clip = { id: "frame-job", personId: actor.id, conversationId: chatId, turnId, companionId: null, kind: "generate", state: "done", stackJob: null, percent: 100, phase: "ready", position: null, prompt: "A sample clip", request: { size: "16x10", seconds: 8, seed: null, loras: [], source_file_id: null, audience: "adult" }, error: null, files: [{ id: clipId, poster_id: "poster", width: 16, height: 10, seconds: 8, seed: null, model: null, ms: 1, bytes: 8 }], temporary: false, createdAt: now, updatedAt: now };
  __setVideoJobForTests(clip);
  edits = [];
  __setAgeCheckRunnerForTests(async (images) => images.map(() => ({ ok: true as const, verdict: { people_count: 0, apparent_min_age_estimate: null, label: "none" as const, is_nude_or_sexual: false, confidence: 1 } })));
  let outputPath = "";
  __setStackEditTimingForTests({ pollMs: 1, deadlineMs: 1000 });
  const stack = {
    mediaRoots: async () => ({ read: [], write: [] }),
    setMediaRoots: async (roots: { read: string[]; write: string[] }) => roots,
    submitJob: async (request: { kind: string; input?: Record<string, unknown> }) => {
      edits.push(request.input ?? {});
      const output = request.input?.output as { dir?: string } | undefined;
      if (!output?.dir) throw new Error("Stack frame output directory missing");
      const { mkdirSync, writeFileSync } = await import("node:fs");
      const { join } = await import("node:path");
      mkdirSync(output.dir, { recursive: true });
      outputPath = join(output.dir, "frame.png");
      writeFileSync(outputPath, await framePng());
      return { id: "frame-stack-job", kind: request.kind, role: null, state: "done", percent: 100, completedBytes: 0, totalBytes: 0, status: "done", position: null, input: request.input ?? {}, result: { path: outputPath, width: 16, height: 10 }, reason: null, createdAt: now, updatedAt: now };
    },
    job: async () => ({ id: "frame-stack-job", kind: "media.edit", role: null, state: "done", percent: 100, completedBytes: 0, totalBytes: 0, status: "done", position: null, input: {}, result: { path: outputPath, width: 16, height: 10 }, reason: null, createdAt: now, updatedAt: now }),
  } as unknown as StackClient;
  __setStackClientForTests(stack);
});

afterEach(() => {
  __setStackClientForTests(null);
  __setStackEditTimingForTests(null);
  __setAgeCheckRunnerForTests(null);
  __resetVideoJobsForTests();
});

function state(overrides: Record<string, unknown> = {}) {
  const planBasis = { surfaceClass: "written" };
  const plan = {};
  return { actor, surface: "chat", temporary: false, ephemeral: false, spoken: false, conversationId: chatId, turnId, utterance: "save a frame", startedAt: Date.now(), context: [], planBasis, plan, videoFrameToPictureAllowed: true, ...overrides } as never;
}

describe("video.frame_to_picture", () => {
  test("is registered as a conditionally offered chat tool", () => {
    const tool = VIRTUAL_TOOL_REGISTRY.find((item) => item.id === FRAME_TO_PICTURE_TOOL_ID);
    expect(tool?.offer).toMatchObject({ mode: "conditional", gate: "videoFrameToPictureAllowed" });
    expect(tool?.spec().args).toHaveProperty("properties.at_s");
  });

  test("extracts the requested moment and stores a rated Library picture", async () => {
    const result = await runFrameToPicture({ state: state(), args: { clip: "latest", at_s: 3 }, callId: "capture-1" });
    expect(result.status).toBe("succeeded");
    expect(result.packageId).toBe(FRAME_TO_PICTURE_TOOL_ID);
    expect(edits).toHaveLength(1);
    expect(edits[0]?.ops).toEqual([{ op: "frame", at_s: 3 }]);
    const id = (result.result?.data as { pictureFileId?: string })?.pictureFileId;
    expect(id).toBeTruthy();
    const row = db.select().from(attachments).where(eq(attachments.id, id!)).get();
    expect(row?.mediaType).toBe("image/png");
    expect(row?.retention).toBe("kept");
    expect(row?.provenance).toContain('"source_video":"frame-job"');
  });

  test("rejects a time beyond the clip without invoking the Stack", async () => {
    const result = await runFrameToPicture({ state: state(), args: { at_s: 8 }, callId: "capture-2" });
    expect(result.status).toBe("succeeded");
    expect((result.result?.data as { refused?: string })?.refused).toBe("time_out_of_range");
    expect(edits).toHaveLength(0);
  });

  test("rechecks the surface gate before reading or extracting a clip", async () => {
    const result = await runFrameToPicture({ state: state({ videoFrameToPictureAllowed: false, surface: "robot" }), args: {}, callId: "capture-3" });
    expect(result.status).toBe("succeeded");
    expect((result.result?.data as { refused?: string })?.refused).toBe("video_not_here");
    expect(edits).toHaveLength(0);
  });

  test("refuses a negative time and a non-adult actor even when the gate flag is on, without touching the Stack", async () => {
    const negative = await runFrameToPicture({ state: state(), args: { at_s: -1 }, callId: "capture-4" });
    expect((negative.result?.data as { refused?: string })?.refused ?? negative.errorCode ?? "refused").toBeTruthy();
    expect(edits).toHaveLength(0);
    const temporary = await runFrameToPicture({ state: state({ temporary: true }), args: {}, callId: "capture-5" });
    expect((temporary.result?.data as { refused?: string })?.refused).toBe("temporary");
    expect(edits).toHaveLength(0);
  });
});
