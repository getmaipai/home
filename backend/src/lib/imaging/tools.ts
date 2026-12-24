import { fileTypeFromBuffer } from "file-type";
import type { PersonRow } from "@/types";
import { editToolsStatus } from "@/lib/imageEdit";
import { getStackClient } from "@/lib/stackEngine";
import { StackError } from "@/lib/stack/errors";
import { forgetCutoutJob, rememberCutoutJob, waitingCutoutJob } from "./cutoutCache";

/** How one cutout waits for the Stack: each budget stays under the server's 120 s idle limit even with the automatic second budget (2 x 50 s). Tests shrink it. */
/** The Stack gives a cold remove_background job up to 120 s (imageTools.ts DEADLINE_MS in the stack repo: worker start and model load after idle), so a running cutout is waited on for that plus margin. */
export const CUTOUT_RUNNING_CEILING_MS = 130_000;
export const cutoutWait = { pollEveryMs: 500, budgetMs: 50_000, ceilingMs: CUTOUT_RUNNING_CEILING_MS };
export function __setCutoutWaitForTests(next: { pollEveryMs: number; budgetMs: number; ceilingMs?: number } | null): void { cutoutWait.pollEveryMs = next?.pollEveryMs ?? 500; cutoutWait.budgetMs = next?.budgetMs ?? 50_000; cutoutWait.ceilingMs = next?.ceilingMs ?? CUTOUT_RUNNING_CEILING_MS; }

export const STILL_WAITING_LINE = "The computer is busy. Your picture is still in line, it will finish on its own.";
const BUSY = "The picture tools are busy with another request. Try again in a moment.";
/** Where one Stack picture call spent its time: the submit (the Stack answers a quick one itself), waiting in its queue, running, and fetching the result. */
export interface ImageToolTiming { submitMs: number; queuedMs: number; runningMs: number; fetchMs: number; totalMs: number }
export interface ImageToolResult { png: Uint8Array; width: number; height: number; engine: string; model: string; ms: number; timing?: ImageToolTiming }
export interface ImageToolOptions { mediaType?: string; extra?: Record<string, string>; signal?: AbortSignal; timeoutMs?: number; pollEveryMs?: number; pollTimeoutMs?: number; /** Total wait (ms) a job the Stack reports as running may take before it reads as still in line; left out, a running job past pollTimeoutMs reads as too slow. */ runningCeilingMs?: number; onPhase?: (phase: "waiting" | "working") => void;
  /** Poll this Stack job instead of submitting a new one (a retry after the wait ran out while the job was still in line). */
  resumeJob?: string;
  /** Called once with the Stack job id as soon as it is known, so a wait that runs out can be picked up again. */
  onJob?: (job: string) => void }
/** The wait budget ran out while the Stack still held the job in its queue (or frozen for another job). The job has not failed: it carries the job id so the caller can keep waiting on it instead of starting over. */
export class ImageToolStillWaiting extends Error {
  constructor(public readonly job: string) { super(STILL_WAITING_LINE); this.name = "ImageToolStillWaiting"; }
}
export type ImageToolParams = { scale?: number | string; width?: number | string; height?: number | string; factor?: number | string; mask?: Uint8Array };
export type ImageToolSubmission = { kind: "done"; png: Uint8Array; item: { width: number; height: number; engine?: string; model?: string; ms?: number } } | { kind: "job"; job: string };
export async function submitImageTool(operation: string, bytes: Uint8Array, params: ImageToolParams = {}, options: { signal?: AbortSignal; timeoutMs?: number; mediaType?: string } = {}): Promise<ImageToolSubmission> {
  const mediaType = options.mediaType ?? (await fileTypeFromBuffer(bytes))?.mime ?? "image/png";
  const form = new FormData();
  form.append("image", new File([new Uint8Array(bytes)], "picture", { type: mediaType }));
  form.append("operation", operation);
  if (params.mask) form.append("mask", new File([new Uint8Array(params.mask)], "mask.png", { type: "image/png" }));
  for (const key of ["scale", "width", "height", "factor"] as const) if (params[key] !== undefined) form.append(key, String(params[key]));
  form.append("timeout_ms", String(options.timeoutMs ?? 150000));
  const reply = await getStackClient().imageEdit(form, { signal: options.signal });
  if (reply.kind === "done") return { kind: "done", png: new Uint8Array(Buffer.from(reply.item.b64_json, "base64")), item: reply.item };
  return { kind: "job", job: reply.job };
}
export async function fetchImageToolResult(job: string, options: { signal?: AbortSignal } = {}): Promise<Uint8Array> {
  return getStackClient().imageEditResult(job, { signal: options.signal });
}
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
function toolMissing(operation: string): string {
  const name = operation === "remove_background" ? "background remover" : operation === "upscale" ? "upscaler" : "image tool";
  return `The ${name} isn't installed. Ask an admin to install it, then try again.`;
}

export async function runImageTool(operation: string, bytes: Uint8Array, options: ImageToolOptions = {}): Promise<ImageToolResult> {
  try {
    const params = options.extra as ImageToolParams | undefined, started = Date.now();
    const reply: ImageToolSubmission = options.resumeJob ? { kind: "job", job: options.resumeJob } : await submitImageTool(operation, bytes, params, { mediaType: options.mediaType, signal: options.signal, timeoutMs: options.timeoutMs });
    const submitMs = Date.now() - started;
    if (reply.kind === "job") options.onJob?.(reply.job);
    if (reply.kind === "done") return { png: reply.png, width: reply.item.width, height: reply.item.height, engine: reply.item.engine ?? operation, model: reply.item.model ?? operation, ms: reply.item.ms ?? 0, timing: { submitMs, queuedMs: 0, runningMs: 0, fetchMs: 0, totalMs: submitMs } };
    const budget = options.pollTimeoutMs ?? 60_000;
    const begun = Date.now(); let deadline = begun + budget, extended = false, waitingNow = false, ceilingSet = false;
    let queuedMs = 0, runningMs = 0, last = Date.now();
    // A job the Stack is still holding (queued, or frozen for another job) is waiting, not failing: when the budget runs out on one, wait one more budget on the same job, then report it as still in line.
    for (;;) {
      if (Date.now() >= deadline) {
        if (!waitingNow) {
          // A running job (a cold worker loading its model) is waited on up to the ceiling on the same job, then reads as still in line.
          if (!options.runningCeilingMs) break;
          if (ceilingSet) throw new ImageToolStillWaiting(reply.job);
          ceilingSet = true; deadline = begun + options.runningCeilingMs;
          if (Date.now() >= deadline) throw new ImageToolStillWaiting(reply.job);
          continue;
        }
        if (extended) throw new ImageToolStillWaiting(reply.job);
        extended = true; deadline = Date.now() + budget;
      }
      await pause(options.pollEveryMs ?? 500);
      const job = await getStackClient().job(reply.job, { signal: options.signal });
      const now = Date.now(), waited = now - last; last = now;
      // A running job the Stack froze for chat, vision or voice (`paused_for`) is waiting like a queued one; an older Stack never sends the field, so absent means not paused.
      waitingNow = job.state === "queued" || job.state === "paused" || job.state === "stalled" || Boolean(job.paused_for);
      if (waitingNow) { queuedMs += waited; options.onPhase?.("waiting"); } else { runningMs += waited; options.onPhase?.("working"); }
      if (job.state === "failed") throw new Error(job.reason ?? (operation === "remove_background" ? "The background remover could not finish. Try another picture." : BUSY));
      if (job.state === "cancelled") throw new Error(operation === "remove_background" ? "The background removal was cancelled. Add the picture again to retry." : "The picture edit was cancelled.");
      if (job.state === "done") {
        const fetchStart = Date.now(), png = await fetchImageToolResult(reply.job, { signal: options.signal }), fetchMs = Date.now() - fetchStart;
        return { png, width: 0, height: 0, engine: operation, model: operation, ms: 0, timing: { submitMs, queuedMs, runningMs, fetchMs, totalMs: Date.now() - started } };
      }
    }
    throw new Error(operation === "remove_background" ? "The background remover took too long. Try a smaller picture." : BUSY);
  } catch (error) {
    if (error instanceof Error && !(error instanceof StackError)) throw error; // includes ImageToolStillWaiting
    if (error instanceof StackError && (error.kind === "unreachable" || error.kind === "offline")) throw new Error("The editing tools aren't ready right now. Try again in a few minutes.");
    if (error instanceof StackError && error.kind === "timeout") throw new Error(operation === "remove_background" ? "The background remover took too long. Try a smaller picture." : BUSY);
    throw new Error(operation === "remove_background" ? "The background remover could not finish. Check the editing tools and try again." : BUSY);
  }
}

export async function removeBackground(actor: PersonRow, bytes: Uint8Array, onPhase?: (phase: "waiting" | "working") => void): Promise<Uint8Array> {
  const status = await editToolsStatus(actor);
  if (!status.tools.remove_background.enabled) {
    const reason = status.tools.remove_background.reason ?? status.note ?? toolMissing("remove_background");
    throw new Error(/background remover.*isn't installed/i.test(reason) ? toolMissing("remove_background") : reason);
  }
  // A cutout that ran out of wait while still in line is picked up again on the next try (same job, no second submission).
  const resumeJob = waitingCutoutJob(actor.id, bytes);
  let result: ImageToolResult;
  try {
    result = await runImageTool("remove_background", bytes, { timeoutMs: 2500, onPhase, resumeJob, pollEveryMs: cutoutWait.pollEveryMs, pollTimeoutMs: cutoutWait.budgetMs, runningCeilingMs: cutoutWait.ceilingMs, onJob: (job) => rememberCutoutJob(actor.id, bytes, job) });
  } catch (error) {
    if (!(error instanceof ImageToolStillWaiting)) forgetCutoutJob(actor.id, bytes);
    throw error;
  }
  forgetCutoutJob(actor.id, bytes);
  if (result.timing) console.info(`[perf] cutout ${bytes.length} bytes: submit ${result.timing.submitMs} ms, queued ${result.timing.queuedMs} ms, running ${result.timing.runningMs} ms, fetch ${result.timing.fetchMs} ms, stack compute ${result.ms} ms, total ${result.timing.totalMs} ms`);
  return result.png;
}
export async function upscale(actor: PersonRow, bytes: Uint8Array, extra: Record<string, string> = {}): Promise<Uint8Array> {
  const status = await editToolsStatus(actor);
  if (!status.tools.resize.enabled) throw new Error(status.tools.resize.reason ?? toolMissing("upscale"));
  const result = await runImageTool("upscale", bytes, { extra: { scale: "2", ...extra } });
  if (result.timing) console.info(`[perf] upscale ${bytes.length} bytes: submit ${result.timing.submitMs} ms, queued ${result.timing.queuedMs} ms, running ${result.timing.runningMs} ms, fetch ${result.timing.fetchMs} ms, stack compute ${result.ms} ms, total ${result.timing.totalMs} ms`);
  return result.png;
}
