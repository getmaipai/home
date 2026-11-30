// HOME-BROWSER-02 (docs/plans/hosted-browser-home-2026-11-29.md): the relay between a person's page and the Stack's viewer socket. These are its rules,
// kept apart from the socket glue so each is tested alone. Home keeps no copy of a frame, a key or an address and logs none of them.

export const MAX_FRAME_BYTES = 3_000_000;        // a picture frame larger than this is dropped
export const MAX_STATE_BYTES = 4_096;            // a state message larger than this is dropped
export const MAX_INPUT_BYTES = 2_048;            // one input message from the page
export const MAX_INPUT_PER_SECOND = 240;         // input messages per socket per second; the extra are dropped, not queued
export const BACKPRESSURE_BYTES = 6_000_000;     // the page's socket is this far behind: drop frames until it catches up
export const IDLE_MS = 5 * 60_000;               // no traffic either way for this long closes both sides

const INPUT_KINDS = new Set(["pointer", "key", "nav", "back", "forward", "reload", "stop", "resize", "audio", "video", "keyframe"]);

/** The page's own host only: a request from another origin never gets the relay (the page that holds the session cookie is Home's). */
export function sameHostOrigin(origin: string | undefined | null, host: string | undefined | null): boolean {
  if (!origin || !host) return false;
  try { return new URL(origin).host === host; } catch { return false; }
}

/** A message the Stack's input channel takes: small, JSON, one of its three kinds. The Stack parses it again and drops the rest. */
export function inputAllowed(text: string): boolean {
  if (text.length > MAX_INPUT_BYTES) return false;
  try {
    const parsed = JSON.parse(text) as { t?: unknown };
    return typeof parsed === "object" && parsed !== null && typeof parsed.t === "string" && INPUT_KINDS.has(parsed.t);
  } catch { return false; }
}

/** A token bucket: `perSecond` messages in any second, the extra refused (never queued). */
export class InputLimiter {
  private tokens: number;
  private last: number;
  constructor(private readonly perSecond: number = MAX_INPUT_PER_SECOND, private readonly now: () => number = Date.now) { this.tokens = perSecond; this.last = now(); }
  allow(): boolean {
    const t = this.now();
    this.tokens = Math.min(this.perSecond, this.tokens + ((t - this.last) / 1000) * this.perSecond);
    this.last = t;
    if (this.tokens < 1) return false;
    this.tokens -= 1;
    return true;
  }
}

/** Whether one frame from the Stack should go to the page: a JPEG within the size cap, and the page's socket not backed up. */
export function frameAllowed(size: number, pageBackedUpBytes: number): boolean {
  return size <= MAX_FRAME_BYTES && pageBackedUpBytes < BACKPRESSURE_BYTES;
}

export const MEDIA_BEHIND_BYTES = 750_000;       // a picture is dropped when the page's socket is this far behind (about a second of 6 Mbit/s video)

/**
 * One frame from the Stack, by kind (BROWSER-17). A link that cannot keep up must not build a queue of seconds: delta video and JPEG pictures are
 * dropped as soon as the socket is `MEDIA_BEHIND_BYTES` behind (the page sees the gap in the numbering and asks for a key frame); a key frame
 * is kept up to three times that; sound (marker 0x41, small) is kept until the socket is as far behind as the old limit, since a hole in sound is heard.
 */
export function frameKindAllowed(frame: Uint8Array | ArrayBuffer, pageBackedUpBytes: number): boolean {
  const bytes = frame instanceof Uint8Array ? frame : new Uint8Array(frame, 0, Math.min(2, frame.byteLength));
  const size = frame instanceof Uint8Array ? frame.length : frame.byteLength;
  if (size > MAX_FRAME_BYTES) return false;
  if (bytes[0] === 0x41) return pageBackedUpBytes < BACKPRESSURE_BYTES;
  if (bytes[0] === 0x56 && (bytes[1]! & 1) === 1) return pageBackedUpBytes < MEDIA_BEHIND_BYTES * 3;
  return pageBackedUpBytes < MEDIA_BEHIND_BYTES;
}

/**
 * `frameKindAllowed` plus memory: a delta frame refers to the one before it, so once any video frame is dropped the deltas after it are dropped
 * as well until a key frame gets through. The page, seeing the gap, has asked for that key frame; this saves it decoding a broken picture.
 */
export class MediaRelayGate {
  private waitingForKey = false;
  allow(frame: Uint8Array | ArrayBuffer, pageBackedUpBytes: number): boolean {
    const head = frame instanceof Uint8Array ? frame : new Uint8Array(frame, 0, Math.min(2, frame.byteLength));
    const video = head[0] === 0x56;
    const key = video && (head[1]! & 1) === 1;
    if (video && !key && this.waitingForKey) return false;
    const allowed = frameKindAllowed(frame, pageBackedUpBytes);
    if (video) { if (!allowed) this.waitingForKey = true; else if (key) this.waitingForKey = false; }
    return allowed;
  }
}

/** The Stack's viewer address for a session from its base address (`http` becomes `ws`). */
export function upstreamAddress(stackBase: string, id: string): string {
  return `${stackBase.replace(/\/$/, "").replace(/^http/, "ws")}/stack/v1/browser/sessions/${encodeURIComponent(id)}/stream`;
}

/** At most one viewer socket per person: a newer one replaces the older. */
export class OnePerPerson {
  private readonly open = new Map<string, () => void>();
  claim(personId: string, close: () => void): () => void {
    this.open.get(personId)?.();
    this.open.set(personId, close);
    return () => { if (this.open.get(personId) === close) this.open.delete(personId); };
  }
  has(personId: string): boolean { return this.open.has(personId); }
}
