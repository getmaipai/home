import { fileTypeFromBuffer } from "file-type";
import type { PersonRow } from "@/types";
import { editToolsStatus } from "@/lib/imageEdit";
import { getStackClient } from "@/lib/stackEngine";
import { StackError } from "@/lib/stack/errors";

const BUSY = "The picture tools are busy with another request. Try again in a moment.";
/** Where one Stack picture call spent its time: the submit (the Stack answers a quick one itself), waiting in its queue, running, and fetching the result. */
export interface ImageToolTiming { submitMs: number; queuedMs: number; runningMs: number; fetchMs: number; totalMs: number }
export interface ImageToolResult { png: Uint8Array; width: number; height: number; engine: string; model: string; ms: number; timing?: ImageToolTiming }
export interface ImageToolOptions { mediaType?: string; extra?: Record<string, string>; signal?: AbortSignal; timeoutMs?: number; pollEveryMs?: number; pollTimeoutMs?: number; onPhase?: (phase: "waiting" | "working") => void }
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
    const reply = await submitImageTool(operation, bytes, params, { mediaType: options.mediaType, signal: options.signal, timeoutMs: options.timeoutMs });
    const submitMs = Date.now() - started;
    if (reply.kind === "done") return { png: reply.png, width: reply.item.width, height: reply.item.height, engine: reply.item.engine ?? operation, model: reply.item.model ?? operation, ms: reply.item.ms ?? 0, timing: { submitMs, queuedMs: 0, runningMs: 0, fetchMs: 0, totalMs: submitMs } };
    const deadline = Date.now() + (options.pollTimeoutMs ?? 60_000);
    let queuedMs = 0, runningMs = 0, last = Date.now();
    while (Date.now() < deadline) {
      await pause(options.pollEveryMs ?? 500);
      const job = await getStackClient().job(reply.job, { signal: options.signal });
      const now = Date.now(), waited = now - last; last = now;
      // A running job the Stack froze for chat, vision or voice (`paused_for`) is waiting like a queued one; an older Stack never sends the field, so absent means not paused.
      if (job.state === "queued" || job.state === "paused" || job.state === "stalled" || job.paused_for) { queuedMs += waited; options.onPhase?.("waiting"); } else { runningMs += waited; options.onPhase?.("working"); }
      if (job.state === "failed") throw new Error(job.reason ?? (operation === "remove_background" ? "The background remover could not finish. Try another picture." : BUSY));
      if (job.state === "cancelled") throw new Error(operation === "remove_background" ? "The background removal was cancelled. Add the picture again to retry." : "The picture edit was cancelled.");
      if (job.state === "done") {
        const fetchStart = Date.now(), png = await fetchImageToolResult(reply.job, { signal: options.signal }), fetchMs = Date.now() - fetchStart;
        return { png, width: 0, height: 0, engine: operation, model: operation, ms: 0, timing: { submitMs, queuedMs, runningMs, fetchMs, totalMs: Date.now() - started } };
      }
    }
    throw new Error(operation === "remove_background" ? "The background remover took too long. Try a smaller picture." : BUSY);
  } catch (error) {
    if (error instanceof Error && !(error instanceof StackError)) throw error;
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
  const result = await runImageTool("remove_background", bytes, { timeoutMs: 2500, onPhase });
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
