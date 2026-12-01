// VF-DOOR-01: a plain clip goes through the Stack's generic make door; everything else stays on the old one, and the old one is the way back.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { __setVideosFetchForTests, fetchClipReceipt, type VideoBody } from "@/lib/videos/stack";
import { OLD_CLIP_FIELDS, clipRequestFor, doorWanted, submitEditViaDoor, submitRestyleViaDoor, submitVideoViaDoor } from "@/lib/videos/doorClip";

const base = (over: Partial<VideoBody> = {}): VideoBody => ({ prompt: "a dog barks", audience: "adult", size: "864x480", seconds: 5, seed: 7, timeout_ms: 1, ...over });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

let calls: Array<{ path: string; body: Record<string, unknown> | null }> = [];
let clipAvailable = true;
const ALL_FIELDS = ["job","audience","part","description","shape","level","seconds","start_picture","end_picture","styles","seed","inputs","dialogue","intent","quiet_seconds","quiet_max_wait_seconds","wait","operation","at_seconds","take_of","style_strength","conditioning","loop"];
let catalogFields: string[] | "none" = ALL_FIELDS;
let makeAnswer: () => Response = () => json({ id: "job-1", job: "clip", state: "running", percent: 0, status: "Making your clip", files: [], poster: null, made_with: { part: "part-a", label: "A", pack_version: "1", shape: "landscape", seconds: 5, sound: true, notes: [] } }, 202);
const answer = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
  const path = new URL(String(input), "http://stack.test").pathname;
  calls.push({ path, body: typeof init?.body === "string" ? JSON.parse(init.body) as Record<string, unknown> : null });
  if (path === "/stack/v1/jobs/catalog") return json({ audience: "adult", jobs: [{ job: "clip", available: clipAvailable, ...(catalogFields === "none" ? {} : { request_fields: catalogFields }), part: { id: "part-a", label: "A" } }] });
  if (path === "/stack/v1/jobs/make") return makeAnswer();
  if (path.endsWith("/receipt.json")) return json({ version: 1, job_id: "job-1" });
  return json({ error: "no", code: "not_found" }, 404);
};
beforeEach(() => { calls = []; clipAvailable = true; catalogFields = ALL_FIELDS; delete process.env.MAIPAI_VIDEO_LEGACY_DOOR; __setVideosFetchForTests(answer as unknown as typeof fetch); });
afterEach(() => { __setVideosFetchForTests(null); delete process.env.MAIPAI_VIDEO_LEGACY_DOOR; });

test("a plain adult clip becomes a generic clip request with the level, the shape, the seconds, the seed and no wait", () => {
  expect(clipRequestFor(base())).toEqual({ job: "clip", audience: "adult", description: "a dog barks", shape: "landscape", level: "standard", seconds: 5, seed: 7, wait: 0 });
  expect(clipRequestFor(base({ size: "480x864", tier: "boost" }))).toMatchObject({ shape: "portrait", level: "boost" });
  expect(clipRequestFor(base({ size: "512x512", tier: "boost" }))).toMatchObject({ shape: "square", level: "boost" });
  expect(clipRequestFor(base({ quiet_seconds: 60, quiet_max_wait_seconds: null }))).toMatchObject({ quiet_seconds: 60, quiet_max_wait_seconds: null });
});

test("a start picture and an end picture travel as the clip's start and end pictures, and no model, size in pixels or step count is sent", () => {
  const request = clipRequestFor(base({ image: "QUJD", end_image: "REVG", model: "some-model", tier: "boost" }))!;
  expect(request).toMatchObject({ start_picture: "data:image/png;base64,QUJD", end_picture: "data:image/png;base64,REVG" });
  expect(Object.keys(request)).not.toContain("model"); expect(Object.keys(request)).not.toContain("size"); expect(Object.keys(request)).not.toContain("part");
});

test("what is not a plain clip stays on the old door: a young person's, negative words, a LoRA, an edit, a clip with no size or seconds", () => {
  expect(clipRequestFor(base({ audience: "all-ages" }))).toBeNull();
  expect(clipRequestFor(base({ negative_prompt: "no cats" }))).toBeNull();
  expect(clipRequestFor(base({ loras: [{ id: "style-1", strength: 1 }] }))).toBeNull();
  expect(clipRequestFor(base({ source_video: "/clips/a.mp4", extend_seconds: 2 }))).toBeNull();
  expect(clipRequestFor(base({ retake_from_seconds: 2 }))).toBeNull();
  expect(clipRequestFor(base({ size: undefined }))).toBeNull(); expect(clipRequestFor(base({ seconds: undefined }))).toBeNull();
  expect(clipRequestFor(base({ loras: [] }))).not.toBeNull();   // an empty list is no LoRA
});

test("the door starts the clip and answers the job id the old status route polls", async () => {
  const started = await submitVideoViaDoor(base({ tier: "boost" }));
  expect(started).toEqual({ job: "job-1", done: null, warnings: [] });
  const sent = calls.find((c) => c.path === "/stack/v1/jobs/make")!.body!;
  expect(sent).toMatchObject({ job: "clip", level: "boost", wait: 0 });
});

test("when the catalog says no part serves a clip, nothing is asked of the door and the old one takes it", async () => {
  clipAvailable = false;
  expect(await submitVideoViaDoor(base())).toBeNull();
  expect(calls.some((c) => c.path === "/stack/v1/jobs/make")).toBe(false);
});

test("a planner refusal (shape not served and the like) sends the clip back to the old door", async () => {
  makeAnswer = () => json({ code: "shape_not_served", line: "That shape is not served." }, 409);
  expect(await submitVideoViaDoor(base())).toBeNull();
  makeAnswer = () => json({ code: "too_long", line: "Too long.", limit: 5 }, 409);
  expect(await submitVideoViaDoor(base())).toBeNull();
});

test("a Stack older than the door (no such route) sends the clip back to the old door; a real Stack failure is thrown as the old door throws it", async () => {
  makeAnswer = () => json({ error: "not found", code: "not_found" }, 404);
  expect(await submitVideoViaDoor(base())).toBeNull();
  makeAnswer = () => json({ error: "The video queue is full. Try again in a few minutes.", code: "queue_full" }, 429);
  await expect(submitVideoViaDoor(base())).rejects.toMatchObject({ code: "queue_full", status: 429 });
});

test("a Stack that validates strictly and does not know a key we send (the live build: 400, { error: 'Unrecognized key: \"wait\"' }) sends the clip back to the old door, never to the person", async () => {
  makeAnswer = () => json({ error: 'Unrecognized key: "wait"' }, 400);
  expect(await submitVideoViaDoor(base())).toBeNull();
  makeAnswer = () => json({ error: "Invalid input" }, 422);
  expect(await submitVideoViaDoor(base())).toBeNull();
  makeAnswer = () => json({ error: "Try again", code: "no_memory" }, 503);
  await expect(submitVideoViaDoor(base())).rejects.toMatchObject({ code: "no_memory" });
});

test("MAIPAI_VIDEO_LEGACY_DOOR=1 keeps every clip on the old door without a call", async () => {
  process.env.MAIPAI_VIDEO_LEGACY_DOOR = "1";
  expect(await submitVideoViaDoor(base())).toBeNull();
  expect(calls).toHaveLength(0);
});

test("a clip's receipt is read from the Stack's owner route, and a missing one is null", async () => {
  expect(await fetchClipReceipt("job-1")).toEqual({ version: 1, job_id: "job-1" });
  expect(await fetchClipReceipt("job-gone-404")).toEqual({ version: 1, job_id: "job-1" });   // the stub answers any receipt path
  __setVideosFetchForTests((async () => json({ error: "no", code: "no_receipt" }, 404)) as unknown as typeof fetch);
  expect(await fetchClipReceipt("job-1")).toBeNull();
});

test("a clip that stays on the old door is decided without waiting (no extra step before the old door runs)", () => {
  expect(doorWanted(base())).toBe(true);
  expect(doorWanted(base({ audience: "all-ages" }))).toBe(false);
  process.env.MAIPAI_VIDEO_LEGACY_DOOR = "1";
  expect(doorWanted(base())).toBe(false);
});

test("the engine's raw validation words never reach a person's toast on any video path", async () => {
  const { plainVideoFailure } = await import("@/lib/videos/jobs");
  const { StackVideoError } = await import("@/lib/videos/stack");
  const line = plainVideoFailure(new StackVideoError(400, "http_400", 'Unrecognized key: "wait"'));
  expect(line).not.toContain("Unrecognized");
  expect(line).toContain("Try again");
});

test("the Stack's own list of request keys decides what is sent: a Stack that lists none keeps its old contract and gets no wait or quiet window; a list that lacks a key the clip needs sends it to the old door", async () => {
  catalogFields = "none";
  makeAnswer = () => json({ id: "job-1", job: "clip", state: "running", percent: 0, status: "Making", files: [], poster: null, made_with: { part: "part-a", label: "A", pack_version: "1", shape: "landscape", seconds: 5, sound: true, notes: [] } }, 202);
  expect(await submitVideoViaDoor(base())).toMatchObject({ job: "job-1" });
  const sent = calls.find((c) => c.path === "/stack/v1/jobs/make")!.body!;
  expect(sent).not.toHaveProperty("wait");
  expect(Object.keys(sent).every((key) => OLD_CLIP_FIELDS.has(key))).toBe(true);
  // A quiet window the Stack does not list would be lost: the old door takes the clip.
  calls = [];
  expect(await submitVideoViaDoor(base({ quiet_seconds: 60 }))).toBeNull();
  expect(calls.filter((c) => c.path === "/stack/v1/jobs/make")).toHaveLength(0);
  // A list with `wait` missing but everything else: the clip is sent without it.
  catalogFields = ALL_FIELDS.filter((key) => key !== "wait");
  calls = [];
  expect(await submitVideoViaDoor(base({ quiet_seconds: 60 }))).toMatchObject({ job: "job-1" });
  expect(calls.find((c) => c.path === "/stack/v1/jobs/make")!.body).not.toHaveProperty("wait");
  // A list with `inputs` missing: an identity clip goes to the old door, nothing is derived.
  catalogFields = ALL_FIELDS.filter((key) => key !== "inputs");
  calls = [];
  expect(await submitVideoViaDoor(base({ identity_image: "aWRlbnRpdHk=" }))).toBeNull();
  expect(calls.filter((c) => c.path === "/stack/v1/jobs/make")).toHaveLength(0);
});

test("a Max clip is a clip request at level max with the shape and seconds, and the planner's level_not_served sends it to the old door", async () => {
  expect(clipRequestFor(base({ tier: "max", model: "ltx25-max", size: "1024x576" }))).toMatchObject({ job: "clip", level: "max", shape: "landscape", seconds: 5 });
  expect(doorWanted(base({ tier: "max" }))).toBe(true);
  makeAnswer = () => json({ code: "level_not_served", line: "This model does not make max quality." }, 409);
  expect(await submitVideoViaDoor(base({ tier: "max" }))).toBeNull();
});

test("an extend or retake goes to the old door unless the Stack lists every key it needs, and a planner refusal sends it back too", async () => {
  const edit = { mode: "extend" as const, prompt: "a boat", sourcePath: "/tmp/video-edit/x.mp4", seconds: 4 };
  catalogFields = "none";
  expect(await submitEditViaDoor(edit)).toBeNull();
  catalogFields = ALL_FIELDS.filter((key) => key !== "operation");
  expect(await submitEditViaDoor(edit)).toBeNull();
  expect(calls.filter((c) => c.path === "/stack/v1/jobs/make")).toHaveLength(0);
  catalogFields = ALL_FIELDS;
  makeAnswer = () => json({ code: "input_not_supported", line: "This model has no extend." }, 422);
  expect(await submitEditViaDoor(edit)).toBeNull();
  makeAnswer = () => json({ id: "job-9", job: "clip", state: "running", percent: 0, status: "Making", files: [], poster: null, made_with: { part: "part-a", label: "A", pack_version: "1", shape: "landscape", seconds: 4, sound: true, notes: [] } }, 202);
  expect(await submitEditViaDoor({ ...edit, mode: "retake", seconds: 5, atSeconds: 3 })).toEqual({ job: "job-9" });
  const sent = calls.filter((c) => c.path === "/stack/v1/jobs/make").at(-1)!.body!;
  expect(sent).toMatchObject({ operation: "retake_from", at_seconds: 3, level: "max", inputs: [{ role: "edit_source", file: "/tmp/video-edit/x.mp4" }] });
});

// ---- VF-ROUTE-01 follow-up: a film shot is a generic clip marked `clip_film_shot` (the Stack picks the recipe; there is no size field) ----
const shotBody = (over: Partial<VideoBody> = {}): VideoBody => base({ size: "1280x720", seconds: 5, tier: "max", image: "AAAA", film_shot: { look: "Warm kitchen light, a woman in a blue coat.", dialogue: [{ speaker: "Willow", text: "Please put the blue mug back." }] }, ...over });

test("a film shot is sent as operation clip_film_shot with its look, its line, the start picture and the household's level, and never a size", () => {
  const request = clipRequestFor(shotBody()) as Record<string, unknown>;
  expect(request).toMatchObject({ job: "clip", operation: "clip_film_shot", level: "max", seconds: 5, look: "Warm kitchen light, a woman in a blue coat.", dialogue: [{ speaker: "Willow", text: "Please put the blue mug back." }], start_picture: "data:image/png;base64,AAAA" });
  expect("size" in request).toBe(false);
  // The level is the household's, never forced to max.
  expect(clipRequestFor(shotBody({ tier: undefined }))).toMatchObject({ operation: "clip_film_shot", level: "standard" });
  expect(clipRequestFor(shotBody({ tier: "boost" }))).toMatchObject({ level: "boost" });
});

test("a retry of a film shot carries take_of; a body that is not a film shot never carries the film keys", () => {
  expect(clipRequestFor(shotBody({ film_shot: { look: "x", take_of: "stack-job-1" } }))).toMatchObject({ operation: "clip_film_shot", take_of: "stack-job-1" });
  const plain = clipRequestFor(base()) as Record<string, unknown>;
  for (const key of ["operation", "look", "dialogue", "take_of","style_strength","conditioning","loop"]) expect(key in plain).toBe(false);
});

test("a Stack whose catalog does not list the film-shot keys gets the old door: the clip is not sent at all as a film shot", () => {
  expect(clipRequestFor(shotBody(), new Set(OLD_CLIP_FIELDS))).toBeNull();
  expect(clipRequestFor(shotBody(), new Set([...ALL_FIELDS, "operation", "look", "take_of","style_strength","conditioning","loop"]))).not.toBeNull();
});

test("a typed refusal of the film shot answers null, so the old door makes the shot exactly as before", async () => {
  catalogFields = [...ALL_FIELDS, "operation", "look", "take_of","style_strength","conditioning","loop"];
  makeAnswer = () => json({ error: "A film shot is not served at this level.", code: "level_not_served" }, 422);
  expect(await submitVideoViaDoor(shotBody())).toBeNull();
  expect(calls.some((c) => c.path === "/stack/v1/jobs/make" && c.body?.operation === "clip_film_shot")).toBe(true);
});

test("the Stack's route line for a film shot comes back with the job, so the film that asked can say when a shot is not full HD", async () => {
  catalogFields = [...ALL_FIELDS, "operation", "look", "take_of","style_strength","conditioning","loop"];
  makeAnswer = () => json({ id: "job-9", job: "clip", state: "running", percent: 0, status: "Making your clip", files: [], poster: null, made_with: { part: "part-a", label: "A", pack_version: "1", shape: "landscape", seconds: 8, sound: true, notes: [], route_reason: "A film shot, made at the standard Max size because the shot is longer than 5 seconds." } }, 202);
  const made = await submitVideoViaDoor(shotBody({ seconds: 8 }));
  expect(made).toMatchObject({ job: "job-9", routeReason: "A film shot, made at the standard Max size because the shot is longer than 5 seconds." });
  makeAnswer = () => json({ id: "job-10", job: "clip", state: "running", percent: 0, status: "x", files: [], poster: null, made_with: { part: "part-a", label: "A", pack_version: "1", shape: "landscape", seconds: 5, sound: true, notes: [] } }, 202);
  expect((await submitVideoViaDoor(shotBody()))?.routeReason ?? null).toBeNull();
});

test("a restyle goes to the old route unless the Stack lists every key it needs; a planner refusal sends it back; the request names no model or add-on file", async () => {
  const restyle = { sourcePath: "/tmp/video-edit/x.mp4", styleId: "lora-aaaaaaaaaaaaaaaa", strength: 1, conditioning: "source" as const, description: "warm leaves", seconds: 5 };
  catalogFields = "none";
  expect(await submitRestyleViaDoor(restyle)).toBeNull();
  catalogFields = ALL_FIELDS.filter((key) => key !== "style_strength");
  expect(await submitRestyleViaDoor(restyle)).toBeNull();
  expect(calls.filter((c) => c.path === "/stack/v1/jobs/make")).toHaveLength(0);
  catalogFields = ALL_FIELDS;
  makeAnswer = () => json({ code: "not_available", line: "That style is not available. Choose an installed LTX-2.5 style." }, 409);
  expect(await submitRestyleViaDoor(restyle)).toBeNull();
  makeAnswer = () => json({ id: "job-r", job: "clip", state: "running", percent: 0, status: "Restyling", files: [], poster: null, made_with: { part: "part-a", label: "A", pack_version: "1", shape: "landscape", seconds: 5, sound: true, notes: [] } }, 202);
  expect(await submitRestyleViaDoor(restyle)).toEqual({ job: "job-r" });
  const sent = calls.filter((c) => c.path === "/stack/v1/jobs/make").at(-1)!.body!;
  expect(sent).toMatchObject({ operation: "restyle", level: "max", styles: ["lora-aaaaaaaaaaaaaaaa"], style_strength: 1, conditioning: "source", inputs: [{ role: "edit_source", file: "/tmp/video-edit/x.mp4" }] });
  expect(sent).not.toHaveProperty("model");
  expect(sent).not.toHaveProperty("lora");
});

test("a film shot's sound sentence rides along; a Stack that does not list `sound` still gets the shot, without it", () => {
  const body = shotBody({ film_shot: { look: "x", sound: "Steady surf and gulls." } });
  expect(clipRequestFor(body)).toMatchObject({ operation: "clip_film_shot", sound: "Steady surf and gulls." });
  const older = new Set([...ALL_FIELDS, "operation", "look", "take_of", "style_strength", "conditioning", "loop"].filter((key) => key !== "sound"));
  const sent = clipRequestFor(body, older) as Record<string, unknown> | null;
  expect(sent).not.toBeNull();
  expect(sent!.look).toBe("x");
  expect("sound" in sent!).toBe(false);
});
