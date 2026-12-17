// BROWSER-18: what the hosted browser page and Home's relay saw, kept so a choppy picture can be traced to the stage that loses time.
// Numbers and short words only: the page's report is cut down to a fixed list of fields (no address, title or page content can pass), the
// last 200 samples are kept in memory and in one small file on this computer (beside hub.log). Nothing leaves the computer.
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { makeDir } from "@/lib/classFolders";

const NUMBERS = ["fps", "arrived", "gapP95Ms", "gapMaxMs", "lateP95Ms", "lateMaxMs", "dropped", "lost", "keyAsks", "drawMeanMs", "decoderQueue", "devicePixelRatio", "canvasWidth", "canvasHeight", "paneWidth", "paneHeight", "downlinkMbps", "rttMs"] as const;
const BOOLEANS = ["hardwareHint", "visible"] as const;

export type TelemetrySample = { mode: "video" | "jpeg"; sound: "on" | "off"; codec: string; connection: string } & Record<(typeof NUMBERS)[number], number> & Record<(typeof BOOLEANS)[number], boolean>;

/** The page's report cut down to the known fields with the right kind of value, or null when it is not one. */
export function sanitizeTelemetry(raw: unknown): TelemetrySample | null {
  if (typeof raw !== "object" || raw === null) return null;
  const input = raw as Record<string, unknown>;
  if (input.mode !== "video" && input.mode !== "jpeg") return null;
  if (input.sound !== "on" && input.sound !== "off") return null;
  const out: Record<string, unknown> = { mode: input.mode, sound: input.sound };
  for (const key of NUMBERS) { const v = input[key]; if (typeof v !== "number" || !Number.isFinite(v)) return null; out[key] = Math.max(-600_000, Math.min(600_000, v)); }
  for (const key of BOOLEANS) { if (typeof input[key] !== "boolean") return null; out[key] = input[key]; }
  for (const key of ["codec", "connection"] as const) { const v = input[key]; if (typeof v !== "string") return null; out[key] = v.replace(/[^A-Za-z0-9._-]/g, "").slice(0, 24); }
  return out as TelemetrySample;
}

export interface TelemetryRow { kind: "page" | "relay"; at: number; data: Record<string, unknown> }

export class BrowserTelemetryLog {
  private rows: TelemetryRow[] = [];
  private written = 0;
  // The file may be a function: the logs folder can move while the hub runs (DATA-LOCATION-02d).
  constructor(private readonly where: string | (() => string), private readonly keep = 200) {}
  private get file(): string { return typeof this.where === "string" ? this.where : this.where(); }

  add(row: TelemetryRow): void {
    this.rows.push(row);
    if (this.rows.length > this.keep) this.rows.shift();
    try {
      makeDir(dirname(this.file), { recursive: true });
      appendFileSync(this.file, `${JSON.stringify(row)}\n`);
      this.written += 1;
      if (this.written >= this.keep) { // rewrite the file with the kept rows so it never grows past about twice the kept count
        writeFileSync(this.file, this.rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
        this.written = 0;
      }
    } catch { /* a file that cannot be written must not break the page's request */ }
  }

  recent(): TelemetryRow[] { return [...this.rows]; }

  /** Rows already in the file from before this start, so a restart does not hide what came before. */
  load(): void {
    try { this.rows = readFileSync(this.file, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as TelemetryRow).slice(-this.keep); } catch { this.rows = []; }
  }
}

type Kind = "video-key" | "video-delta" | "audio" | "jpeg";

/** Home relay counts for one open viewer socket: what it passed on and what it dropped, by kind, and the worst the page's socket was behind. */
export class RelayCounters {
  private passedCount = 0; private passedBytes = 0;
  private droppedBy: Record<string, number> = { video: 0, jpeg: 0, audio: 0 };
  private maxBehind = 0;
  passed(bytes: number, _kind: Kind): void { this.passedCount += 1; this.passedBytes += bytes; }
  dropped(kind: Kind): void { const k = kind.startsWith("video") ? "video" : kind; this.droppedBy[k] = (this.droppedBy[k] ?? 0) + 1; }
  behind(bytes: number): void { if (bytes > this.maxBehind) this.maxBehind = bytes; }
  report(elapsedMs: number): { passedFrames: number; passedKbps: number; droppedVideo: number; droppedJpeg: number; droppedAudio: number; maxBehindBytes: number } {
    const out = { passedFrames: this.passedCount, passedKbps: Math.round((this.passedBytes * 8) / elapsedMs * 10) / 10, droppedVideo: this.droppedBy.video!, droppedJpeg: this.droppedBy.jpeg!, droppedAudio: this.droppedBy.audio!, maxBehindBytes: this.maxBehind };
    this.passedCount = 0; this.passedBytes = 0; this.droppedBy = { video: 0, jpeg: 0, audio: 0 }; this.maxBehind = 0;
    return out;
  }
}

export const kindOfFrame = (head: Uint8Array): Kind => (head[0] === 0x41 ? "audio" : head[0] === 0x56 ? ((head[1]! & 1) === 1 ? "video-key" : "video-delta") : "jpeg");
