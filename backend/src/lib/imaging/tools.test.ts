import { afterEach, describe, expect, test } from "bun:test";
import { StackError } from "@/lib/stack/errors";
import { __resetStackEngineForTests, __setStackClientForTests } from "@/lib/stackEngine";
import { fetchImageToolResult, ImageToolStillWaiting, runImageTool, submitImageTool } from "./tools";
const png = new Uint8Array([1, 2, 3]);
afterEach(() => __resetStackEngineForTests());
function install(client: Record<string, unknown>) { __setStackClientForTests(client as never); }
describe("runImageTool", () => {
  test("shared submission returns done bytes and forwards every parameter", async () => {
    let sent: FormData | undefined;
    install({ imageEdit: async (form: FormData) => { sent = form; return { kind: "done", job: "j", item: { b64_json: Buffer.from(png).toString("base64"), width: 2, height: 3 } }; } });
    const result = await submitImageTool("erase", png, { factor: 4, scale: 2, width: 30, height: 40, mask: png }, { mediaType: "image/png", timeoutMs: 2500 });
    expect(result.kind).toBe("done");
    if (result.kind === "done") { expect([...result.png]).toEqual([...png]); expect(result.item.width).toBe(2); }
    expect(sent?.get("factor")).toBe("4"); expect(sent?.get("scale")).toBe("2"); expect(sent?.get("width")).toBe("30"); expect(sent?.get("height")).toBe("40");
    expect((sent?.get("mask") as File)?.name).toBe("mask.png"); expect(sent?.get("timeout_ms")).toBe("2500");
  });
  test("shared submission returns a job and result primitive fetches its PNG", async () => {
    let fetched = "";
    install({ imageEdit: async () => ({ kind: "running", job: "job-1" }), imageEditResult: async (job: string) => { fetched = job; return png; } });
    expect(await submitImageTool("upscale", png, { scale: 2 })).toEqual({ kind: "job", job: "job-1" });
    expect([...await fetchImageToolResult("job-1")]).toEqual([...png]); expect(fetched).toBe("job-1");
  });
  test("returns a done reply", async () => {
    install({ imageEdit: async () => ({ kind: "done", job: "j", item: { b64_json: Buffer.from(png).toString("base64"), width: 2, height: 3 } }) });
    const result = await runImageTool("upscale", png, { mediaType: "image/png" });
    expect([...result.png]).toEqual([...png]); expect(result.width).toBe(2); expect(result.height).toBe(3);
  });
  test("polls a running reply and fetches its result", async () => {
    const calls: string[] = [];
    install({ imageEdit: async () => ({ kind: "running", job: "j" }), job: async () => { calls.push("job"); return { state: "done" }; }, imageEditResult: async () => png });
    const result = await runImageTool("remove_background", png, { mediaType: "image/png", pollEveryMs: 0 });
    expect(calls).toEqual(["job"]); expect([...result.png]).toEqual([...png]);
  });
  test("reports failed and cancelled jobs", async () => {
    install({ imageEdit: async () => ({ kind: "running", job: "j" }), job: async () => ({ state: "failed", reason: "No subject." }) });
    await expect(runImageTool("remove_background", png, { mediaType: "image/png", pollEveryMs: 0 })).rejects.toThrow("No subject.");
    install({ imageEdit: async () => ({ kind: "running", job: "j" }), job: async () => ({ state: "cancelled" }) });
    await expect(runImageTool("remove_background", png, { mediaType: "image/png", pollEveryMs: 0 })).rejects.toThrow("The background removal was cancelled.");
  });
  test("tells the caller when the Stack holds the job in its queue and when it runs, and splits the time", async () => {
    const states = ["queued", "queued", "running", "done"], phases: string[] = [];
    install({ imageEdit: async () => ({ kind: "running", job: "j" }), job: async () => ({ state: states.shift() }), imageEditResult: async () => png });
    const result = await runImageTool("remove_background", png, { mediaType: "image/png", pollEveryMs: 5, onPhase: (phase) => phases.push(phase) });
    expect(phases).toEqual(["waiting", "waiting", "working", "working"]);
    expect(result.timing?.queuedMs).toBeGreaterThan(0); expect(result.timing?.runningMs).toBeGreaterThan(0);
    expect(result.timing!.totalMs).toBeGreaterThanOrEqual(result.timing!.queuedMs + result.timing!.runningMs);
  });
  test("a job the Stack froze for chat, vision or voice counts as waiting, and its frozen time is queue time, not running time", async () => {
    const states = [{ state: "running", paused_for: "vision" }, { state: "running", paused_for: "vision" }, { state: "running" }, { state: "done" }], phases: string[] = [];
    install({ imageEdit: async () => ({ kind: "running", job: "j" }), job: async () => states.shift(), imageEditResult: async () => png });
    const result = await runImageTool("remove_background", png, { mediaType: "image/png", pollEveryMs: 5, onPhase: (phase) => phases.push(phase) });
    expect(phases).toEqual(["waiting", "waiting", "working", "working"]);
    expect(result.timing?.queuedMs).toBeGreaterThan(0);
  });
  test("a job without paused_for is not waiting", async () => {
    const phases: string[] = [];
    install({ imageEdit: async () => ({ kind: "running", job: "j" }), job: async () => ({ state: phases.length ? "done" : "running" }), imageEditResult: async () => png });
    await runImageTool("remove_background", png, { mediaType: "image/png", pollEveryMs: 0, onPhase: (phase) => phases.push(phase) });
    expect(phases).toEqual(["working", "working"]);
  });
  test("a quick answer from the Stack has no queue time", async () => {
    install({ imageEdit: async () => ({ kind: "done", job: "j", item: { b64_json: Buffer.from(png).toString("base64"), width: 2, height: 3, ms: 900 } }) });
    const result = await runImageTool("remove_background", png, { mediaType: "image/png" });
    expect(result.ms).toBe(900); expect(result.timing?.queuedMs).toBe(0);
  });
  test("a job still queued when the budget runs out gets one more budget on the same job, then reads as still in line, never as a failure", async () => {
    let submitted = 0, polls = 0; const phases: string[] = [];
    install({ imageEdit: async () => { submitted += 1; return { kind: "running", job: "line-1" }; }, job: async () => { polls += 1; return { state: "queued" }; } });
    const started = Date.now();
    const error = await runImageTool("remove_background", png, { mediaType: "image/png", pollEveryMs: 5, pollTimeoutMs: 60, onPhase: (phase) => phases.push(phase) }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ImageToolStillWaiting); expect((error as ImageToolStillWaiting).job).toBe("line-1");
    expect((error as Error).message).toBe("The computer is busy. Your picture is still in line, it will finish on its own.");
    expect(Date.now() - started).toBeGreaterThanOrEqual(115); expect(submitted).toBe(1); expect(polls).toBeGreaterThan(10);
    expect(new Set(phases)).toEqual(new Set(["waiting"]));
  });
  test("a job frozen for another job (paused_for) counts as waiting too", async () => {
    install({ imageEdit: async () => ({ kind: "running", job: "frozen-1" }), job: async () => ({ state: "running", paused_for: "chat" }) });
    const error = await runImageTool("remove_background", png, { mediaType: "image/png", pollEveryMs: 5, pollTimeoutMs: 30 }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ImageToolStillWaiting);
  });
  test("a queued job that starts during the extra budget finishes normally", async () => {
    const t0 = Date.now();
    // Starts after one budget (40 ms) has passed, inside the second one (to 80 ms): without the extension this would read as too slow.
    install({ imageEdit: async () => ({ kind: "running", job: "late-1" }), job: async () => ({ state: Date.now() - t0 < 55 ? "queued" : "done" }), imageEditResult: async () => png });
    const result = await runImageTool("remove_background", png, { mediaType: "image/png", pollEveryMs: 5, pollTimeoutMs: 40 });
    expect([...result.png]).toEqual([...png]);
  });
  test("a job that is running (not waiting) past the budget still reads as too slow, and a failed job still fails with its own reason", async () => {
    install({ imageEdit: async () => ({ kind: "running", job: "slow-1" }), job: async () => ({ state: "running" }) });
    await expect(runImageTool("remove_background", png, { mediaType: "image/png", pollEveryMs: 5, pollTimeoutMs: 30 })).rejects.toThrow("The background remover took too long.");
    install({ imageEdit: async () => ({ kind: "running", job: "bad-1" }), job: async () => ({ state: "failed", reason: "No subject." }) });
    await expect(runImageTool("remove_background", png, { mediaType: "image/png", pollEveryMs: 0 })).rejects.toThrow("No subject.");
  });
  test("a running job (cold worker) at the budget extends on the same job and finishes, one submission", async () => {
    let submitted = 0; const t0 = Date.now();
    install({ imageEdit: async () => { submitted += 1; return { kind: "running", job: "cold-1" }; }, job: async () => ({ state: Date.now() - t0 < 90 ? "running" : "done" }), imageEditResult: async () => png });
    const result = await runImageTool("remove_background", png, { mediaType: "image/png", pollEveryMs: 5, pollTimeoutMs: 50, runningCeilingMs: 130 });
    expect([...result.png]).toEqual([...png]); expect(submitted).toBe(1);
  });
  test("a job running past the ceiling reads as still waiting with its job id, not as too slow", async () => {
    install({ imageEdit: async () => ({ kind: "running", job: "cold-2" }), job: async () => ({ state: "running" }) });
    const started = Date.now();
    const error = await runImageTool("remove_background", png, { mediaType: "image/png", pollEveryMs: 5, pollTimeoutMs: 50, runningCeilingMs: 130 }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ImageToolStillWaiting); expect((error as ImageToolStillWaiting).job).toBe("cold-2");
    expect(Date.now() - started).toBeGreaterThanOrEqual(125);
  });
  test("a Stack-failed job past the budget keeps its own failure", async () => {
    const t0 = Date.now();
    install({ imageEdit: async () => ({ kind: "running", job: "bad-2" }), job: async () => (Date.now() - t0 < 70 ? { state: "running" } : { state: "failed", reason: "No subject." }) });
    await expect(runImageTool("remove_background", png, { mediaType: "image/png", pollEveryMs: 5, pollTimeoutMs: 50, runningCeilingMs: 130 })).rejects.toThrow("No subject.");
  });
  test("resumeJob polls that job and submits nothing", async () => {
    let submitted = 0; const asked: string[] = [];
    install({ imageEdit: async () => { submitted += 1; return { kind: "running", job: "new" }; }, job: async (id: string) => { asked.push(id); return { state: "done" }; }, imageEditResult: async () => png });
    const result = await runImageTool("remove_background", png, { mediaType: "image/png", pollEveryMs: 0, resumeJob: "line-1" });
    expect(submitted).toBe(0); expect(asked).toEqual(["line-1"]); expect([...result.png]).toEqual([...png]);
  });
  test("an unreachable Stack keeps the unreachable line", async () => {
    install({ imageEdit: async () => { throw new StackError("unreachable", "down"); } });
    await expect(runImageTool("remove_background", png, { mediaType: "image/png" })).rejects.toThrow("The editing tools aren't ready right now.");
  });
});
