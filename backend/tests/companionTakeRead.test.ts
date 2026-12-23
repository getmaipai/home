// A clip job that finishes must be readable at once or fail in plain words within one poll; it never polls or retries silently for minutes.
// The Stack answers a generic-door clip job as done with no files unless the request carries the full view (adult owners only).
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { __setVideosFetchForTests } from "@/lib/videos/stack";
import { __setHomeViewTokenForTests } from "@/lib/stack/homeViewToken";
import { DEFAULT_TEST_VIEW_TOKEN } from "./fixtures/viewToken";
import { TAKE_BUDGET_MS, TAKE_RUN_TIMEOUT_LINE, TAKE_UNREADABLE_LINE, TakeStopError, pollTakeJob, readTakeClip, takeJobView } from "@/lib/companionTakes";
import type { PersonRow } from "@/types";

const adult = { id: "p-adult", role: "adult", controls: null } as unknown as PersonRow;
const teen = { id: "p-teen", role: "teen", controls: null } as unknown as PersonRow;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
let seen: Array<{ path: string; full: boolean }> = [];
let hasFiles = true;
const stack = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
  const path = new URL(String(input), "http://stack.test").pathname;
  const full = new Headers(init?.headers).get("x-maipai-view") === "full";
  if (path === "/stack/v1/health") return json({ ok: true });
  seen.push({ path, full });
  const visible = full || hasFiles;
  if (path.endsWith("/video.mp4")) return visible ? new Response(new Uint8Array([1, 2, 3])) : json({ error: "No such clip", code: "not_found" }, 404);
  return json({ job: "j1", state: "done", progress: 100, data: visible ? [{ url: "x", quality: "ltx25" }] : [] });
};
beforeEach(() => { seen = []; hasFiles = false; __setHomeViewTokenForTests("t".repeat(32)); __setVideosFetchForTests(stack as unknown as typeof fetch); });
afterEach(() => { __setVideosFetchForTests(null); __setHomeViewTokenForTests(DEFAULT_TEST_VIEW_TOKEN); });

const clock = () => { let t = 0; const slept: number[] = []; return { slept, now: () => t, sleep: async (ms: number) => { slept.push(ms); t += ms; } }; };

describe("reading a finished take", () => {
  test("an adult's door-made take is read with the full view and yields its clips", async () => {
    const view = takeJobView(true, adult);
    expect(view).toBeDefined();
    const data = await pollTakeJob("j1", view, { clock: clock(), cancelled: () => false });
    expect(data).toHaveLength(1);
    expect((await readTakeClip("j1", view)).byteLength).toBe(3);
    expect(seen.every((call) => call.full)).toBe(true);
  });
  test("a teen or a take made on the old door never gets the full view", async () => {
    expect(takeJobView(true, teen)).toBeUndefined();
    expect(takeJobView(false, adult)).toBeUndefined();
    await expect(pollTakeJob("j1", takeJobView(true, teen), { clock: clock(), cancelled: () => false })).rejects.toThrow(TAKE_UNREADABLE_LINE);
    expect(seen.some((call) => call.full)).toBe(false);
  });
  test("a job that is done with no clips fails in one poll with a plain line that stops the run", async () => {
    const c = clock();
    const error = await pollTakeJob("j1", undefined, { clock: c, cancelled: () => false }).catch((e) => e);
    expect(error).toBeInstanceOf(TakeStopError);
    expect(error.message).toBe(TAKE_UNREADABLE_LINE);
    expect(seen).toHaveLength(1);
    expect(c.slept).toEqual([]);
  });
  test("a clip that cannot be fetched fails with the same plain line, not the Stack's words", async () => {
    const error = await readTakeClip("j1", undefined).catch((e) => e);
    expect(error).toBeInstanceOf(TakeStopError);
    expect(error.message).toBe(TAKE_UNREADABLE_LINE);
  });
  test("a job still running after the budget stops within one poll and does not poll again", async () => {
    let polls = 0;
    __setVideosFetchForTests((async (input: string | URL | Request) => { polls++; void input; return json({ job: "j1", state: "running", progress: 10, data: [] }); }) as unknown as typeof fetch);
    const c = clock();
    const error = await pollTakeJob("j1", undefined, { clock: c, cancelled: () => false }).catch((e) => e);
    expect(error).toBeInstanceOf(TakeStopError);
    expect(error.message).toBe(TAKE_RUN_TIMEOUT_LINE);
    expect(TAKE_RUN_TIMEOUT_LINE).toBe("This is taking too long and was stopped. Try again.");
    expect(TAKE_BUDGET_MS).toBe(8 * 60_000);
    expect(c.now()).toBeGreaterThanOrEqual(TAKE_BUDGET_MS);
    const pollsAtStop = polls;
    expect(c.now()).toBeLessThan(TAKE_BUDGET_MS + 2_000);
    expect(polls).toBe(pollsAtStop);
  });
});
