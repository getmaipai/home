// VIDEO-FRAME-TO-PICTURE-01: save one still from an owned finished clip as a rated picture.
import { z } from "zod";
import sharp from "sharp";
import type { PersonRow } from "@/types";
import type { ToolExecutionOutcome, TurnState } from "@/lib/turnMachine/contract";
import { outcomeOf } from "@/lib/turnContext";
import { createAttachment, storeFile } from "@/lib/attachments";
import { checkImages } from "@/lib/pictures/ageCheck";
import { gateFinished } from "@/lib/pictures/laneGate";
import { newItemMark, markFields } from "@/lib/adultLock";
import { newCreationId } from "@/lib/id";
import { logAutoMark } from "@/lib/adultMarks";
import { videoJobLockState, LOCKED_START_LINE } from "@/lib/videos/lock";
import { doneVideoJobsFor, getVideoJobFor, readVideoFile, type VideoJob } from "@/lib/videos/jobs";
import { clipMarkOf } from "@/lib/videos/editGate";
import { frameOps } from "@/lib/videos/editPlan";
import { runStackEdit } from "@/lib/videos/stackEdit";
import { videoAudienceOf } from "@/lib/videos/tool";
import { laneOf } from "@/lib/pictures/lane";
import { videoDenial, VIDEO_DENIAL_LINE } from "@/lib/videos/policy";

export const FRAME_TO_PICTURE_TOOL_ID = "video.frame_to_picture";
export const frameToPictureArgs = z.object({ clip: z.string().trim().min(1).max(80).optional(), at_s: z.number().finite().min(0).max(600).optional() }).strict();
export const frameToPictureToolSpec = () => ({
  id: FRAME_TO_PICTURE_TOOL_ID,
  description: "Save a frame from a finished video in this chat as a picture. Choose a time in seconds, or omit it to save the middle frame.",
  args: { type: "object", required: [], properties: { clip: { type: "string", maxLength: 80, description: "latest or a finished video id from this chat." }, at_s: { type: "number", minimum: 0, maximum: 600, description: "Frame time in seconds; defaults to the middle of the video." } }, additionalProperties: false },
});
const UNAVAILABLE = "I couldn't save a frame from that video. Choose a finished video in this chat and try again.";

function failed(callId: string, args: Record<string, unknown>, code: string): ToolExecutionOutcome {
  return outcomeOf({ callId, packageId: FRAME_TO_PICTURE_TOOL_ID, status: "failed", via: "tool_call", args, errorCode: code, failureKind: "errored", durationMs: 0 });
}
function refused(callId: string, args: Record<string, unknown>, line: string, why: string): ToolExecutionOutcome {
  return outcomeOf({ callId, packageId: FRAME_TO_PICTURE_TOOL_ID, status: "succeeded", via: "tool_call", args, durationMs: 0, result: { reply: { text: `No picture was saved. Say this in your own words and keep its meaning: ${line}` }, data: { refused: why }, actions: [] } });
}
function sourceFor(state: TurnState, clip?: string): VideoJob | null {
  const actor = state.actor as PersonRow;
  if (!state.conversationId) return null;
  const jobs = doneVideoJobsFor(actor, state.conversationId, state.temporary === true || state.ephemeral === true);
  if (!clip || /^(latest|last|this|that|the video)$/i.test(clip.trim())) return jobs[0] ?? null;
  const job = getVideoJobFor(actor, clip.trim());
  return job && job.conversationId === state.conversationId && jobs.some((item) => item.id === job.id) ? job : null;
}

/** What the turn reports when this tool throws: a failed outcome, never a failed answer. */
export function frameToPictureFailed(callId: string, args: Record<string, unknown>): ToolExecutionOutcome { return failed(callId, args, "errored"); }

export async function runFrameToPicture(input: { state: TurnState; args: Record<string, unknown>; callId: string }): Promise<ToolExecutionOutcome> {
  const { state, callId } = input;
  const args = input.args;
  const parsed = frameToPictureArgs.safeParse(args);
  if (!parsed.success) return failed(callId, args, "bad_arguments");
  const actor = state.actor as PersonRow;
  if (!state.videoFrameToPictureAllowed) return refused(callId, args, UNAVAILABLE, "video_not_here");
  const audience = videoAudienceOf({ actor, surface: state.surface, speakerEvidence: state.speakerEvidence, deviceId: state.deviceId, planBasis: state.planBasis, plan: state.plan }, false);
  const denied = videoDenial(audience);
  // The gate already limits this tool to an adult in written chat; this is the runtime backstop (a wrong flag in state must not let a teen or a child through).
  if (laneOf(audience) !== "adult") return refused(callId, args, UNAVAILABLE, "video_not_here");
  if (denied) return refused(callId, args, VIDEO_DENIAL_LINE[denied], denied);
  if (state.temporary || state.ephemeral) return refused(callId, args, "A temporary chat cannot save a picture to your Library.", "temporary");
  const source = sourceFor(state, parsed.data.clip);
  if (!source) return refused(callId, args, UNAVAILABLE, "no_clip");
  if (videoJobLockState(actor, source) !== "open") return refused(callId, args, LOCKED_START_LINE, "locked");
  const clipFile = source.files[0];
  const clip = clipFile && readVideoFile(actor, source, clipFile.id);
  if (!clip || !clip.mediaType.startsWith("video/")) return refused(callId, args, UNAVAILABLE, "no_clip_file");
  const duration = clipFile.seconds ?? source.request.seconds;
  if (!Number.isFinite(duration) || duration <= 0) return refused(callId, args, UNAVAILABLE, "no_clip_file");
  const at = parsed.data.at_s ?? Math.max(0, duration / 2);
  if (!Number.isFinite(at) || at < 0 || at >= duration) return refused(callId, args, "Choose a time inside the video.", "time_out_of_range");
  const extracted = await runStackEdit({ inputs: [{ bytes: clip.bytes, ext: clip.mediaType === "video/webm" ? "webm" : "mp4" }], ops: frameOps(at), name: "frame.png" });
  if (!extracted.ok) return failed(callId, args, extracted.code);
  let png: Uint8Array, width = extracted.width, height = extracted.height;
  try {
    const image = sharp(Buffer.from(extracted.bytes), { failOn: "error", limitInputPixels: 64_000_000 });
    const metadata = await image.metadata();
    width = metadata.width ?? width; height = metadata.height ?? height;
    if (metadata.format !== "png" || !width || !height) return refused(callId, args, UNAVAILABLE, "frame_unreadable");
    png = new Uint8Array(await image.png().toBuffer());
  } catch { return refused(callId, args, UNAVAILABLE, "frame_unreadable"); }
  const checks = await checkImages([png], "picture");
  const mark = newItemMark([await clipMarkOf(source)], false);
  const decision = await gateFinished({ actor, kind: "picture", jobId: `frame-to-picture:${callId}`, adultOnly: mark.madeAudience === "adult-only", checks, images: [png], prompt: "A frame saved from a finished video." });
  if (decision.action === "withhold") return refused(callId, args, decision.line, decision.reason);
  const provenance = `picture-gen:${JSON.stringify({ v: 1, ...markFields(mark), creation: newCreationId(), source_video: source.id, frame_at_s: at, width, height })}`;
  const saved = state.conversationId && state.turnId
    ? createAttachment(actor, { conversationId: state.conversationId, turnId: state.turnId, mediaType: "image/png", bytes: png, provenance, retention: "kept", deduplicate: false, name: `Frame from video at ${at.toFixed(2)}s` })
    : storeFile(actor, { conversationId: null, turnId: null, mediaType: "image/png", bytes: png, provenance, retention: "kept", deduplicate: false, name: `Frame from video at ${at.toFixed(2)}s` });
  if (!saved.ok) return refused(callId, args, "The frame was made, but it could not be saved. Free some Library space and try again.", "save_failed");
  if (mark.lock === "on") logAutoMark(saved.value.id, actor.id);
  return outcomeOf({ callId, packageId: FRAME_TO_PICTURE_TOOL_ID, status: "succeeded", via: "tool_call", args, durationMs: 0, result: { reply: { text: "The frame is saved as a picture in the Library and attached below." }, data: { pictureFileId: saved.value.id }, actions: [] } });
}
