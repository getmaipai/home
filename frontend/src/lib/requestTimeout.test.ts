import { afterEach, expect, jest, test } from "bun:test";
import { ApiError, request } from "@/lib/api";

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; jest.useRealTimers(); });

/** A fetch that never answers and rejects the way the browser does when its signal aborts. */
function hangingFetch(seen: { signal?: AbortSignal | null }) {
  globalThis.fetch = ((_path: string, init?: RequestInit) => new Promise((_resolve, reject) => {
    seen.signal = init?.signal;
    init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
  })) as unknown as typeof fetch;
}

test("an ordinary call that never answers fails after 30 seconds with a plain sentence", async () => {
  jest.useFakeTimers();
  hangingFetch({});
  const pending = request("/api/things").catch((e: unknown) => e);
  jest.advanceTimersByTime(29_999);
  let settled = false;
  void pending.then(() => { settled = true; });
  await Promise.resolve();
  expect(settled).toBe(false);
  jest.advanceTimersByTime(2);
  const error = await pending;
  expect(error).toBeInstanceOf(ApiError);
  expect(error).toMatchObject({ status: 0, code: "timeout", message: "Home did not answer in time. Try again in a moment." });
});

test("an offline failure stays a different error from a timeout", async () => {
  globalThis.fetch = (async () => { throw new TypeError("Failed to fetch"); }) as unknown as typeof fetch;
  const error = await request("/api/things").catch((e: unknown) => e);
  expect(error).toBeInstanceOf(TypeError);
  expect((error as { code?: string }).code).not.toBe("timeout");
});

test("timeoutMs 0 opts out and an upload gets no default timer", async () => {
  const seen: { signal?: AbortSignal | null } = {};
  hangingFetch(seen);
  void request("/api/long", { timeoutMs: 0 }).catch(() => undefined);
  expect(seen.signal).toBeFalsy();
  const seenUpload: { signal?: AbortSignal | null } = {};
  hangingFetch(seenUpload);
  void request("/api/upload", { method: "POST", body: new FormData() }).catch(() => undefined);
  expect(seenUpload.signal).toBeFalsy();
});

test("a caller's own timeout and own signal still win", async () => {
  jest.useFakeTimers();
  hangingFetch({});
  const pending = request("/api/health", { timeoutMs: 8_000 }).catch((e: unknown) => e);
  jest.advanceTimersByTime(8_001);
  expect(await pending).toMatchObject({ code: "timeout" });
  const own = new AbortController();
  const seen: { signal?: AbortSignal | null } = {};
  hangingFetch(seen);
  void request("/api/x", { signal: own.signal }).catch(() => undefined);
  expect(seen.signal).toBe(own.signal);
});

const LONG_CALLS = [
  "/api/companions/c1/look/generate", "/api/companions/c1/states/s1/keyframe/generate", "/api/companions/describe", "/api/music/songs", "/api/music/jobs/j1/stems",
  "/api/films/f1/render", "/api/videos/jobs/j1/another", "/api/image-edit/pictures/p1/edit", "/api/pictures/jobs/j1/variation", "/api/media-subjects/from-picture",
  "/api/voice/make/prepare", "/api/voice/make/train", "/api/voice/cloned", "/api/voice/cloned/v1/conversion", "/api/voice-prints/enroll", "/api/voiceover",
  "/api/install/start", "/api/setup/install", "/api/setup/engine-install", "/api/engines/models/pull", "/api/components/c1/install", "/api/coding/pieces/p1/install",
  "/api/store/installs/pack", "/api/updates/check", "/api/updates/stack/engines/e1/apply", "/api/stack/self-update/apply", "/api/host/models/m1/select",
  "/api/backups/run", "/api/backups/b1/restore", "/api/setup/restore/stage", "/api/storage/move", "/api/storage/cleanup", "/api/memory/export?personId=p1",
  "/api/reference/apply", "/api/reference/sets/s1/install", "/api/reference/search?q=x", "/api/transcripts/t1", "/api/transcript-translations/j1",
  "/api/plugins/podcasts/processing/e1/analyse", "/api/library/uploads", "/api/code/import/upload", "/api/search/web-results?q=x", "/api/setup/checks/run", "/api/fit-plan",
];

test("every long-running call gets no default timeout", async () => {
  for (const path of LONG_CALLS) {
    const seen: { signal?: AbortSignal | null } = { signal: new AbortController().signal };
    hangingFetch(seen);
    void request(path, { method: "POST" }).catch(() => undefined);
    expect([path, seen.signal]).toEqual([path, undefined]);
  }
});

test("an ordinary call still gets the default timer", () => {
  const seen: { signal?: AbortSignal | null } = {};
  hangingFetch(seen);
  void request("/api/lists", { method: "POST" }).catch(() => undefined);
  expect(seen.signal).toBeTruthy();
});
