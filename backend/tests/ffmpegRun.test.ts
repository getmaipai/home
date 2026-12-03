// Brief 13a: the music ffmpeg runner kills stalled children, runs at most 2 at once, and retries only a failed taskpolicy wrapper.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { estimateSeconds, ffmpegTimeoutMs, runFfmpeg } from "@/lib/music/ffmpegRun";
import { __setPeaksDecoderForTests, computePeaks } from "@/lib/music/peaks";
import { __setMusicMixToolsForTests } from "@/lib/music/mixParts";

const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "ffmpegrun-")); dirs.push(d); return d; };
const same = (c: string[]) => c;
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); __setPeaksDecoderForTests(null); __setMusicMixToolsForTests(null); });

describe("runFfmpeg", () => {
  test("kills a slow child at the timeout", async () => {
    const d = tmp(), pidFile = join(d, "pid");
    const started = Date.now();
    const result = await runFfmpeg(["sh", "-c", `echo $$ > ${pidFile}; exec sleep 30`], { timeoutMs: 200, wrap: same });
    expect(result.timedOut).toBe(true);
    expect(result.ok).toBe(false);
    expect(Date.now() - started).toBeLessThan(2000);
    const pid = Number(readFileSync(pidFile, "utf8").trim());
    expect(() => process.kill(pid, 0)).toThrow();
  });

  test("runs at most 2 at once", async () => {
    const d = tmp(), live = join(d, "live"), peak = join(d, "peak");
    writeFileSync(live, ""); writeFileSync(peak, "");
    // Each child appends to `live` on start and records the line count, then removes one line on exit.
    const script = `echo x >> ${live}; wc -l < ${live} >> ${peak}; sleep 0.3; echo y >> ${live}`;
    const started = Date.now();
    const results = await Promise.all([1, 2, 3, 4].map(() => runFfmpeg(["sh", "-c", script], { timeoutMs: 5000, wrap: same })));
    expect(results.every((r) => r.ok)).toBe(true);
    expect(Date.now() - started).toBeGreaterThanOrEqual(550);
    // Count concurrency from the log: x = start, y = end.
    let alive = 0, max = 0;
    for (const line of readFileSync(live, "utf8").trim().split("\n")) { alive += line === "x" ? 1 : -1; max = Math.max(max, alive); }
    expect(max).toBeLessThanOrEqual(2);
  });

  test("abort frees a queued run without spawning", async () => {
    const d = tmp(), marker = join(d, "third");
    const busy = [1, 2].map(() => runFfmpeg(["sleep", "0.3"], { timeoutMs: 5000, wrap: same }));
    const controller = new AbortController();
    const queued = runFfmpeg(["sh", "-c", `echo x > ${marker}`], { timeoutMs: 5000, wrap: same, signal: controller.signal });
    controller.abort();
    expect((await queued).ok).toBe(false);
    await Promise.all(busy);
    expect(existsSync(marker)).toBe(false);
  });

  test("retries only when the wrapper fails", async () => {
    const d = tmp(), marker = join(d, "M");
    const result = await runFfmpeg(["sh", "-c", `echo x >> ${marker}`], { timeoutMs: 5000, wrap: () => ["sh", "-c", "echo 'taskpolicy: denied' >&2; exit 1"] });
    expect(result.ok).toBe(true);
    expect(readFileSync(marker, "utf8").trim().split("\n")).toHaveLength(1);
  });

  test("a real failure is not rerun", async () => {
    const d = tmp(), marker = join(d, "M");
    const result = await runFfmpeg(["sh", "-c", `echo x >> ${marker}; exit 3`], { timeoutMs: 5000, wrap: (c) => ["env", ...c] });
    expect(result.ok).toBe(false);
    expect(result.code).toBe(3);
    expect(readFileSync(marker, "utf8").trim().split("\n")).toHaveLength(1);
  });

  test("captures stdout when asked", async () => {
    const result = await runFfmpeg(["sh", "-c", "printf abc"], { timeoutMs: 5000, wrap: same, captureStdout: true });
    expect(result.ok).toBe(true);
    expect(new TextDecoder().decode(result.stdout!)).toBe("abc");
  });
});

describe("timeouts", () => {
  test("ffmpegTimeoutMs clamps", () => {
    expect(ffmpegTimeoutMs(0)).toBe(60_000);
    expect(ffmpegTimeoutMs(100)).toBe(330_000);
    expect(ffmpegTimeoutMs(100_000)).toBe(900_000);
  });
  test("estimateSeconds falls back to bytes / 16000", () => {
    expect(estimateSeconds(new Uint8Array(32_000))).toBe(2);
  });
});

describe("computePeaks", () => {
  test("peaks_busy when 6 are pending", async () => {
    __setMusicMixToolsForTests({ afconvert: null, ffmpeg: "ffmpeg" });
    const release: Array<() => void> = [];
    __setPeaksDecoderForTests(() => new Promise((resolve) => { release.push(() => resolve(new Int16Array([1, 2, 3]))); }));
    const pending = Array.from({ length: 6 }, () => computePeaks(new Uint8Array(4)));
    await expect(computePeaks(new Uint8Array(4))).rejects.toThrow("peaks_busy");
    release.forEach((r) => r());
    await Promise.all(pending);
    // The counter is released: a new call works.
    __setPeaksDecoderForTests(async () => new Int16Array([1]));
    await expect(computePeaks(new Uint8Array(4))).resolves.toBeDefined();
  });
});
