import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BrowserTelemetryLog, sanitizeTelemetry, RelayCounters } from "@/lib/browserTelemetry";

const sample = { mode: "video", fps: 24.5, arrived: 120, gapP95Ms: 60, gapMaxMs: 210, lateP95Ms: 30, lateMaxMs: 90, dropped: 3, lost: 1, keyAsks: 1, drawMeanMs: 6.2, decoderQueue: 2, codec: "avc1.64001e", hardwareHint: true, visible: true, devicePixelRatio: 2, canvasWidth: 2000, canvasHeight: 1250, paneWidth: 1000, paneHeight: 625, sound: "on", connection: "4g", downlinkMbps: 10, rttMs: 50 };

describe("sanitizeTelemetry", () => {
  test("keeps the known numbers and words and nothing else, so no address or page content can ride along", () => {
    const clean = sanitizeTelemetry({ ...sample, url: "https://example.com/secret", title: "private", extra: { a: 1 } });
    expect(clean).not.toBeNull();
    expect(Object.keys(clean!).sort()).toEqual(Object.keys(sample).sort());
    expect(JSON.stringify(clean)).not.toContain("example.com");
  });
  test("refuses a sample with a wrong kind of value, and clamps absurd numbers", () => {
    expect(sanitizeTelemetry({ ...sample, mode: "evil" })).toBeNull();
    expect(sanitizeTelemetry({ ...sample, fps: "fast" })).toBeNull();
    expect(sanitizeTelemetry({ ...sample, codec: "x".repeat(200) })?.codec.length).toBeLessThanOrEqual(24);
    expect(sanitizeTelemetry({ ...sample, gapMaxMs: 1e12 })?.gapMaxMs).toBeLessThanOrEqual(600_000);
  });
});

describe("BrowserTelemetryLog", () => {
  test("keeps the last 200 samples and writes them to a file a person on the computer can read", () => {
    const dir = mkdtempSync(join(tmpdir(), "bt-"));
    const log = new BrowserTelemetryLog(join(dir, "browser-telemetry.jsonl"), 200);
    for (let i = 0; i < 450; i += 1) log.add({ kind: "page", at: 1000 + i, data: { n: i } });
    expect(log.recent().length).toBe(200);
    expect(log.recent()[199]!.at).toBe(1449);
    const lines = readFileSync(join(dir, "browser-telemetry.jsonl"), "utf8").trim().split("\n");
    expect(lines.length).toBeLessThanOrEqual(400);
    expect(JSON.parse(lines[lines.length - 1]!).at).toBe(1449);
  });
  test("a file that cannot be written does not break the route", () => {
    const log = new BrowserTelemetryLog("/nonexistent-dir/x/y.jsonl", 10);
    expect(() => log.add({ kind: "page", at: 1, data: {} })).not.toThrow();
    expect(log.recent().length).toBe(1);
    expect(existsSync("/nonexistent-dir")).toBe(false);
  });
});

describe("RelayCounters", () => {
  test("counts what was passed and what was dropped by kind, and resets each report", () => {
    const counters = new RelayCounters();
    counters.passed(1000, "video-key"); counters.passed(500, "video-delta"); counters.passed(80, "audio");
    counters.dropped("video-delta"); counters.dropped("video-delta"); counters.dropped("jpeg");
    counters.behind(900_000);
    const out = counters.report(5000);
    expect(out).toMatchObject({ passedFrames: 3, passedKbps: 2.5, droppedVideo: 2, droppedJpeg: 1, droppedAudio: 0, maxBehindBytes: 900_000 });
    expect(counters.report(5000)).toMatchObject({ passedFrames: 0, droppedVideo: 0, maxBehindBytes: 0 });
  });
});
