// COMP-23 talking stage: the adapter that makes the Stack's talking-head role a `LipSyncProvider`. Home holds no model code here: it sends one
// picture and one spoken line to the role and reads one video back, then lays that video over the pack's own cutout (`talkingClip.ts`).
//
// The Stack's contract (TALKINGHEAD-01): multipart `POST /v1/videos/talking-head` with `audience` (adult|minor), `photo_consent` ("true"),
// `image` (PNG, at least 128 px), `audio` (WAV PCM 16 kHz mono 16-bit, 0.5 to 30 s), `head_motion`, `with_audio`, `timeout_ms`. 200 means the clip is
// ready; 202 means poll `GET /stack/v1/jobs/{job}` (state, status text, percent 10/30/85/100; a refusal arrives as `result.rejected`), then read
// `/v1/videos/talking-head/{job}/clip.mp4` (the picture's own size, 25 fps, RGB). Cancel is `DELETE /stack/v1/jobs/{job}`.
import { makeDir } from "@/lib/classFolders";
import { getStackClient } from "@/lib/stackEngine";
import { StackError } from "@/lib/stack/errors";
import { LipSyncError, lipSyncCodeOf, type LipSyncClip, type LipSyncInput, type LipSyncProvider } from "@/lib/companionRig/lipSync";
import { composeTalkingClip } from "@/lib/companionRig/talkingClip";
import { toTalkingWav } from "@/lib/companionRig/talkingSample";

export const TALKING_HEAD_FPS = 24;
/** How far the head may move (0 still to 2 wide; the model's own default is large). Low, so the talking head stays as calm as the idle loop. */
export const TALKING_HEAD_MOTION = 0.3;
/** How long the first request waits for a finished clip before the Stack answers "still running" and Home polls. */
export const TALKING_HEAD_WAIT_MS = 20_000;
export const TALKING_HEAD_POLL_MS = 700;
/** Home stops waiting after this long (the first request installs the pack, about a minute, then the clip itself). */
export const TALKING_HEAD_GIVE_UP_MS = 15 * 60_000;
/** Where the progress bar is while the Stack works (0 to this) and while the pack's cutout is laid over the video (this to 100). */
const STACK_SHARE = 92;
/** After the Stack says the role does not exist or cannot run here, it is not asked again for this long. */
const MISSING_MS = 10 * 60_000;

export interface TalkingHeadJob { state: string; status?: string; percent?: number; /** The job's result when done: a typed refusal is `result.rejected`. */ result?: unknown; reason?: string | null }
/** The four calls the adapter makes on the Stack. The real one is `stackTalkingHeadApi`; tests pass a fake Stack. */
export interface TalkingHeadApi {
  start(input: { image: Uint8Array; audio: Uint8Array; audience: "adult" | "minor"; headMotion: number; timeoutMs: number; signal?: AbortSignal }): Promise<{ kind: "done" | "running"; job: string }>;
  job(id: string, signal?: AbortSignal): Promise<TalkingHeadJob>;
  clip(job: string, signal?: AbortSignal): Promise<Uint8Array>;
  cancel(job: string): Promise<void>;
}

/** The real calls, through the Stack client (which adds Home's token to the POST like every other Stack write). */
export function stackTalkingHeadApi(): TalkingHeadApi {
  const client = () => { const c = getStackClient(); if (!c.talkingHead || !c.talkingHeadClip) throw new StackError("unexpected", "The talking head is not available on this Stack.", { status: 404 }); return c as typeof c & Required<Pick<typeof c, "talkingHead" | "talkingHeadClip">>; };
  return {
    async start(input) {
      const form = new FormData();
      form.append("audience", input.audience); form.append("photo_consent", "true");
      form.append("image", new File([new Uint8Array(input.image)], "rest.png", { type: "image/png" }));
      form.append("audio", new File([new Uint8Array(input.audio)], "line.wav", { type: "audio/wav" }));
      form.append("head_motion", String(input.headMotion)); form.append("with_audio", "false"); form.append("timeout_ms", String(input.timeoutMs));
      return client().talkingHead(form, { timeoutMs: input.timeoutMs + 15_000, ...(input.signal ? { signal: input.signal } : {}) });
    },
    async job(id, signal) { const j = await getStackClient().job(id, signal ? { signal } : undefined) as unknown as TalkingHeadJob; return j; },
    clip: (job, signal) => client().talkingHeadClip(job, signal ? { signal } : undefined),
    async cancel(job) { try { await getStackClient().cancelJob(job); } catch { /* the Stack removes its own files */ } },
  };
}

export interface StackLipSyncDeps {
  api: TalkingHeadApi | undefined;
  compose?: typeof composeTalkingClip;
  /** Waits between polls; tests pass an instant one. Rejects when the signal aborts. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Converts the sample line to what the Stack takes; tests pass an identity. */
  toWav?: (wav: Buffer) => Promise<Buffer>;
  now?: () => number;
}

const abortableSleep = (ms: number, signal?: AbortSignal): Promise<void> => new Promise((resolve, reject) => {
  if (signal?.aborted) return reject(new DOMException("Aborted", "AbortError"));
  const timer = setTimeout(() => { signal?.removeEventListener("abort", onAbort); resolve(); }, ms);
  const onAbort = () => { clearTimeout(timer); reject(new DOMException("Aborted", "AbortError")); };
  signal?.addEventListener("abort", onAbort, { once: true });
});

/** The typed error for anything the Stack (or the network) answered; an abort passes through unchanged. */
export function lipSyncErrorOf(error: unknown, signal?: AbortSignal): unknown {
  if (error instanceof LipSyncError) return error;
  if (signal?.aborted || (error instanceof DOMException && error.name === "AbortError")) return error;
  if (error instanceof StackError) {
    let code: unknown, text = error.message;
    try { const body = JSON.parse(error.body ?? "") as { code?: unknown; error?: unknown }; code = body.code; if (typeof body.error === "string") text = body.error; } catch { /* no body */ }
    if (error.status === 404 && !code) return new LipSyncError("unsupported");
    if (code) return new LipSyncError(lipSyncCodeOf(code, text));
    if (error.status === 429) return new LipSyncError("busy");
    if (error.kind === "timeout") return new LipSyncError("timeout");
    return new LipSyncError("failed");
  }
  return new LipSyncError("failed");
}

let missingAt = 0;
export const __resetStackLipSyncForTests = (): void => { missingAt = 0; };

export function stackLipSyncProvider(deps: StackLipSyncDeps): LipSyncProvider {
  const compose = deps.compose ?? composeTalkingClip, sleep = deps.sleep ?? abortableSleep, toWav = deps.toWav ?? toTalkingWav, now = deps.now ?? Date.now;
  return {
    id: "stack-talking-head",
    // No capability list names the role yet, so the first request decides: a Stack without the route (or one that cannot run it) is remembered for a while.
    available: () => Boolean(deps.api) && now() - missingAt > MISSING_MS,
    async makeSpeakClip(input: LipSyncInput): Promise<LipSyncClip> {
      const api = deps.api; if (!api || !input.workDir) throw new LipSyncError("failed");
      const signal = input.signal;
      // Gate order: nothing is sent unless Home cleared this picture. No clearance means no request at all.
      if (!input.photoConsent) throw new LipSyncError("consent");
      signal?.throwIfAborted();
      input.onProgress(0); input.onStatus?.("working");
      const wav = await toWav(input.audio.wav);
      let job = "";
      try {
        const started = await api.start({ image: input.rest, audio: wav, audience: input.audience, headMotion: TALKING_HEAD_MOTION, timeoutMs: TALKING_HEAD_WAIT_MS, ...(signal ? { signal } : {}) });
        job = started.job; input.onJob?.(job);
        if (started.kind === "running") {
          const deadline = now() + TALKING_HEAD_GIVE_UP_MS;
          for (;;) {
            const state = await api.job(job, signal);
            const rejected = (state.result as { rejected?: { code?: string; message?: string } } | null | undefined)?.rejected;
            if (rejected) throw new LipSyncError(lipSyncCodeOf(rejected.code, rejected.message ?? ""));
            if (state.state === "done") break;
            if (state.state === "failed" || state.state === "cancelled") throw new LipSyncError(lipSyncCodeOf(undefined, state.reason ?? ""));
            input.onStatus?.(/loading|install|setting/i.test(state.status ?? "") ? "setting_up" : "working");
            if (typeof state.percent === "number") input.onProgress(Math.round((Math.max(0, Math.min(100, state.percent)) / 100) * STACK_SHARE));
            if (now() > deadline) throw new LipSyncError("timeout");
            await sleep(TALKING_HEAD_POLL_MS, signal);
          }
        }
        signal?.throwIfAborted();
        input.onStatus?.("working"); input.onProgress(STACK_SHARE);
        const bytes = await api.clip(job, signal);
        if (bytes.length === 0) throw new LipSyncError("failed");
        const { rmSync, writeFileSync } = await import("node:fs"), { join } = await import("node:path");
        makeDir(input.workDir, { recursive: true }); const video = join(input.workDir, "talking.mp4"); writeFileSync(video, bytes);
        try {
          const clip = await compose({ video, rest: input.rest, fps: TALKING_HEAD_FPS, ...(signal ? { signal } : {}) });
          input.onProgress(100);
          return { mp4: clip.mp4, transforms: clip.transforms, frames: clip.frames };
        } finally { rmSync(input.workDir, { recursive: true, force: true }); }
      } catch (error) {
        // A cancel stops the Stack's work too; a failure leaves nothing running there.
        if (job && signal?.aborted) await api.cancel(job);
        const typed = lipSyncErrorOf(error, signal);
        if (typed instanceof LipSyncError && typed.code === "unsupported") missingAt = now();
        throw typed;
      }
    },
  };
}
