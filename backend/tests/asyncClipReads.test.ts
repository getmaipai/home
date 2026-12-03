import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runStackSwap, __setSwapFetchForTests, __setStackSwapTimingForTests } from "../src/lib/videos/stackSwap";
import { animaticRequest, runRoughCutJob, type RoughCutJobDeps } from "../src/lib/films/roughCut";

const sourceRoot = process.cwd().endsWith("/backend") ? join(process.cwd(), "src") : join(process.cwd(), "backend", "src");
const ownedSources = [
  "src/lib/videos/stackSwap.ts",
  "src/lib/videos/stackEdit.ts",
  "src/lib/films/roughCut.ts",
];
const tempDirs: string[] = [];
afterEach(() => {
  __setSwapFetchForTests(null);
  __setStackSwapTimingForTests(null);
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("async clip reads", () => {
  test("the clip paths no longer use readFileSync", () => {
    const offenders = ownedSources.filter((path) => /readFileSync\s*\(/.test(readFileSync(join(sourceRoot, path.replace(/^src\//, "")), "utf8")));
    expect(offenders, `Whole-file sync reads must be removed from ${ownedSources.join(", ")}`).toEqual([]);
  });

  test("stackSwap sends the file intact", async () => {
    const dir = mkdtempSync(join(tmpdir(), "async-swap-test-")); tempDirs.push(dir);
    const path = join(dir, "source.mp4"); const source = new Uint8Array([0, 0, 0, 8, 102, 116, 121, 112]);
    writeFileSync(path, source);
    let uploadedBytes: number[] = [];
    let uploadedType: string | undefined;
    let polls = 0;
    __setSwapFetchForTests((async (_input: unknown, init?: RequestInit) => {
      if ((init?.method ?? "GET") === "POST") {
        const uploaded = (init!.body as FormData).get("source_video") as File;
        uploadedBytes = [...new Uint8Array(await uploaded.arrayBuffer())];
        uploadedType = uploaded.type;
        return new Response(JSON.stringify({ created: 1, job: "job-1", state: "running" }));
      }
      if (String(_input).endsWith("/video.mp4")) return new Response(new Uint8Array([1]));
      if (++polls === 1) return new Response(JSON.stringify({ job: "job-1", state: "done", progress: 100, result: { video: "/v1/videos/swap/job-1/video.mp4" } }));
      return new Response(JSON.stringify({ job: "job-1", state: "done", progress: 100, result: { video: "/v1/videos/swap/job-1/video.mp4" } }));
    }) as typeof fetch);
    const result = await runStackSwap({ sourcePath: path, references: [], description: "x", size: "512x384", startSeconds: 0, seconds: 1 });
    expect(result.ok).toBe(true);
    expect(uploadedBytes).toEqual([...source]);
    expect(uploadedType).toBe("video/mp4");
  });

  test("roughCut readFile accepts a sync double and an async one", async () => {
    const request = animaticRequest({ cast: [], shots: [{ id: "s1", still: "Still", line: "A line.", seconds: 5 }] } as never, ["/picture.png"]);
    const base: RoughCutJobDeps = {
      submit: async () => ({ id: "j1", state: "queued" }), job: async () => ({ id: "j1", state: "done", result: { file: "/clip.mp4", total_s: 5 } }),
      cancel: async () => undefined, sleep: async () => undefined, now: () => 0,
      readFile: () => new Uint8Array([3, 4]),
    };
    for (const readFile of [() => new Uint8Array([3, 4]), async () => new Uint8Array([3, 4])]) {
      const result = await runRoughCutJob(request, undefined, { ...base, readFile });
      expect(result).toMatchObject({ ok: true, bytes: new Uint8Array([3, 4]) });
    }
  });
});
