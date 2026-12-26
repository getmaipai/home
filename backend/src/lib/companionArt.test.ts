import { __resetFeatureLevelsForTests } from "@/lib/featureLevels";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHouseholdCompanion } from "@/lib/householdCompanions";
import { loadManifestOnly } from "@/lib/plugins";
import { addTake, readStates, __parseStatesForTests, takePath } from "@/lib/companionStates";
import { addVersion, readLook, updateSheet, setRest, versionPath } from "@/lib/companionLook";
import { resolveCompanionStillFromCatalog, stackVideoModel, resolveCompanionClipFromStatus, resolveCompanionEdit, promptHash, COMPANION_MODEL_MISMATCH_LINE, COMPANION_CLIP_MODEL_MISSING_LINE, __setCompanionArtStatusReadersForTests } from "@/lib/companionArt";
import { startLookGeneration, startLookEdit, __clearCompanionLookJobsForTests } from "@/lib/companionLookJobs";
import { startStateTakes, __clearCompanionTakeRunsForTests } from "@/lib/companionTakes";
import { __setPicturesFetchForTests } from "@/lib/pictures/stack";
import { __setVideosFetchForTests } from "@/lib/videos/stack";
import { readyStatusForTests, __setPictureStatusForTests } from "@/lib/pictures/ready";
import { readyVideoStatusForTests, __setVideoStatusForTests } from "@/lib/videos/ready";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { db } from "@/db";
import { settingsValues } from "@/db/schema";
import { setHouseholdSettingValue } from "@/lib/settings";
import { writeChoiceSetting } from "@/lib/choiceSettings";
import sharp from "sharp";
import media from "@maipai/spec/vocab/companion-media.json";

const dataRoot = process.env.MAIPAI_DATA_DIR!;
const root = join(dataRoot, "companions");
const fixture = loadManifestOnly("rivet");
if (!fixture.ok || !fixture.value.companion) throw new Error("rivet fixture is unavailable");

beforeEach(() => { rmSync(root, { recursive: true, force: true }); db.delete(settingsValues).run(); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); db.delete(settingsValues).run(); __setPictureStatusForTests(undefined); __setVideoStatusForTests(undefined); __setCompanionArtStatusReadersForTests(null); __setStackClientForTests(null); __setPicturesFetchForTests(null); __setVideosFetchForTests(null); __clearCompanionLookJobsForTests(); __clearCompanionTakeRunsForTests(); });

describe("companion art model resolution", () => {
  test("a still is the part the jobs catalog serves, and is refused when none is on", () => {
    expect(resolveCompanionStillFromCatalog({ available: true, part: { id: "part-x" } })).toEqual({ model: "part-x", quality: "quick" });
    // A catalog that cannot be read leaves the part to the Stack.
    expect(resolveCompanionStillFromCatalog(null)).toEqual({ model: null, quality: "quick" });
    try { resolveCompanionStillFromCatalog({ available: false, part: null }); throw new Error("expected refusal"); }
    catch (error) { expect((error as Error).message).toContain("Settings, AI and models"); expect((error as { status?: number }).status).toBe(503); }
  });

  test("the video request value is the Stack's own, never a status id", () => {
    expect(stackVideoModel({ model: "ltx25-q8", quality: "detailed" })).toBe("ltx25-q8");
    expect(stackVideoModel({ model: "fastwan2-2-ti2v-5b-mlx-bf16", quality: "quick" })).toBe("wan2.2-ti2v-5b-fastwan-mlx");
  });

  test("clip selects only picture-capable models and edit stays on Klein", () => {
    __resetFeatureLevelsForTests();
    const refused = (fn: () => unknown) => { try { fn(); } catch (error) { expect((error as Error).message).toBe(COMPANION_CLIP_MODEL_MISSING_LINE); expect((error as { status?: number }).status).toBe(503); return; } throw new Error("expected refusal"); };
    // An adult is never sent to the silent Wan maker (policy: Wan is in no adult path): no LTX-2.5, or LTX-2.5 without a picture start, is a refusal with the plain line.
    refused(() => resolveCompanionClipFromStatus(readyVideoStatusForTests()));
    refused(() => resolveCompanionClipFromStatus(readyVideoStatusForTests({ ltx25: "ready" }), "detailed"));
    // The child-safe lane keeps the silent Quick model, whatever LTX-2.5 reports.
    expect(resolveCompanionClipFromStatus(readyVideoStatusForTests(), "quick", false, "child")).toEqual({ model: "wan2.2-ti2v-5b-fastwan-mlx", quality: "quick" });
    expect(resolveCompanionClipFromStatus(readyVideoStatusForTests({ ltx25: "ready", ltx25Picture: true }), "detailed", false, "teen")).toEqual({ model: "fastwan2-2-ti2v-5b-mlx-bf16", quality: "quick" });
    __resetFeatureLevelsForTests({ video: "boost" });
    expect(resolveCompanionClipFromStatus(readyVideoStatusForTests({ ltx25: "ready", ltx25Picture: true }), "detailed")).toEqual({ model: "ltx25-q8", quality: "detailed" });
    // The quick clip on a Boost household is LTX-2.5 at quick quality (c4491124f, the LTX-2.3 Detailed maker retired, Wan rejected for adults).
    expect(resolveCompanionClipFromStatus(readyVideoStatusForTests({ ltx25: "ready", ltx25Picture: true }))).toEqual({ model: "ltx25-q8", quality: "quick" });
    expect(resolveCompanionEdit().model).toBeNull();
  });

  test("records model and prompt hash and old take JSON still parses", () => {
    const result = createHouseholdCompanion({ ...fixture.value.companion!, display_name: "Art test" }, { display_name: "Author", person_id: "art-test" });
    if (!result.ok) throw new Error(result.error);
    const id = result.value.id, hash = promptHash("fox");
    const version = addVersion(id, new Uint8Array([1]), { source: "generated", label: "Fox", width: 1024, height: 1024, from: null, model: "ernie-image-turbo", quality: "quick", prompt_hash: hash });
    const take = addTake(id, "idle", { source: "generated", label: "Fox", model: "wan2.2-ti2v-5b", quality: "quick", prompt_hash: hash });
    expect(readLook(id).versions[0]).toMatchObject({ model: "ernie-image-turbo", prompt_hash: hash });
    expect(readStates(id).states.idle?.takes[0]).toMatchObject({ model: "wan2.2-ti2v-5b", prompt_hash: hash });
    const json = JSON.parse(readFileSync(join(root, id, "states", "states.json"), "utf8"));
    delete json.states.idle.takes[0].model; delete json.states.idle.takes[0].quality; delete json.states.idle.takes[0].prompt_hash;
    expect(__parseStatesForTests(json).states.idle?.takes[0]?.model).toBeUndefined();
    expect(version.id).toBe("v-1"); expect(take.id).toBe("take-1");
  });

  test("a look history that cannot be read stops the save, and a missing one starts at the first version", () => {
    const result = createHouseholdCompanion({ ...fixture.value.companion!, display_name: "Sequence test" }, { display_name: "Author", person_id: "art-test" });
    if (!result.ok) throw new Error(result.error);
    const id = result.value.id, meta = { source: "generated" as const, label: "Fox", width: 8, height: 8, from: null };
    expect(addVersion(id, new Uint8Array([1]), meta).id).toBe("v-1");
    const seq = join(root, id, "look", ".sequence");
    rmSync(seq, { force: true }); mkdirSync(seq);
    expect(() => addVersion(id, new Uint8Array([2]), meta)).toThrow("Home could not read this companion's look history. Check that the data folder is readable, then try again.");
    expect(readLook(id).versions.map((v) => v.id)).toEqual(["v-1"]);
    rmSync(seq, { recursive: true, force: true });
    expect(addVersion(id, new Uint8Array([3]), meta).id).toBe("v-2");
  });

  test("guards submission source from implicit defaults", () => {
    const lookJobs = readFileSync(new URL("./companionLookJobs.ts", import.meta.url), "utf8");
    const takes = readFileSync(new URL("./companionTakes.ts", import.meta.url), "utf8");
    expect(lookJobs).not.toContain("QUICK_MODEL");
    expect(takes).toMatch(/submitVideo\(\{[\s\S]{0,800}?model:\s*stackVideoModel\(art!?\)/);
    expect(COMPANION_MODEL_MISMATCH_LINE).toBe("The picture came out different from the one chosen. Try again.");
  });

  test("sends no picture model and an explicit video model through generation, edit and take submissions", async () => {
    const result = createHouseholdCompanion({ ...fixture.value.companion!, display_name: "Submit model test" }, { display_name: "Author", person_id: "art-test" });
    if (!result.ok) throw new Error(result.error);
    const id = result.value.id, image = new Uint8Array(await sharp({ create: { width: 16, height: 16, channels: 4, background: "red" } }).png().toBuffer());
    const v = addVersion(id, image, { source: "upload", label: "Source", width: 16, height: 16, from: null });
    __resetFeatureLevelsForTests(); writeChoiceSetting("engines.pictures.tier.standard", "ernie");
    const imageStatus = readyStatusForTests({ models: [{ id: "flux2-klein-4b", installed: true, available: true }, { id: "ernie-image-turbo", installed: true, available: true }] as never });
    __setPictureStatusForTests(imageStatus); __setCompanionArtStatusReadersForTests({ picture: async () => imageStatus, video: async () => readyVideoStatusForTests({ ltx25: "ready", ltx25Picture: true }) }); __setPictureStatusForTests(imageStatus);
    const calls: Array<{ kind: string; model?: string }> = [];
    __setPicturesFetchForTests((async (_input, init) => {
      if (init?.method === "POST" && String(_input).includes("/v1/images/generations")) { const body = JSON.parse(String(init.body)); calls.push({ kind: "generation", model: body.model }); return Response.json({ job: "pic-job", data: [] }, { status: 202 }); }
      if (init?.method === "POST" && String(_input).includes("/v1/images/edits")) { const form = init.body as FormData; calls.push({ kind: "edit", ...(form.has("model") ? { model: String(form.get("model")) } : {}) }); return Response.json({ job: `edit-${calls.length}` }, { status: 202 }); }
      if (String(_input).includes("/v1/images/generations/pic-job")) return Response.json({ job: "pic-job", state: "queued", data: [] });
      return new Response(image, { status: 200 });
    }) as typeof fetch);
    const actor = { id: "art-test", role: "admin" } as never;
    await startLookGeneration({ actor, companionId: id, lookPrompt: "a red fox", count: 1 });
    __clearCompanionLookJobsForTests();
    await startLookEdit({ actor, companionId: id, versionId: v.id, instruction: "make it blue" });
    __clearCompanionLookJobsForTests();
    // A picture names no part of its own: the Stack picks (the catalog here is not served, so the transport adds none either).
    expect(calls.filter((call) => call.kind === "generation" || call.kind === "edit").every((call) => call.model === undefined)).toBe(true);

    const rest = addVersion(id, image, { source: "generated", label: "Rest", width: 16, height: 16, from: null }); setRest(id, rest.id);
    writeFileSync(join(root, id, "look", `${rest.id}.orig.png`), image);
    updateSheet(id, { views: { left: null, right: null, mouth: null }, card: { text: "red fox", species: "fox", colours: ["#CC3322"] }, key: media.key.default, state: "approved", approved_by: "Author", approved_at: new Date().toISOString() });
    const home = join(dataRoot, "companions");
    __setStackClientForTests({ mediaRoots: async () => ({ read: [home], write: [home] }), setMediaRoots: async () => ({ read: [home], write: [home] }), submitJob: async () => { throw new Error("unexpected finishing job"); } } as never);
    __setVideosFetchForTests((async (_input, init) => {
      if (init?.method === "POST") { const body = JSON.parse(String(init.body)); calls.push({ kind: "video", model: body.model }); return Response.json({ job: "video-job", data: [] }, { status: 202 }); }
      return Response.json({ job: "video-job", state: "done", data: [{ model: "wan2.2-ti2v-5b-fastwan-mlx" }] });
    }) as typeof fetch);
    const videoStatus = readyVideoStatusForTests({ ltx25: "ready", ltx25Picture: true });
    __setCompanionArtStatusReadersForTests({ picture: async () => imageStatus, video: async () => videoStatus });
    __resetFeatureLevelsForTests();
    const runId = await startStateTakes({ actor, companionId: id, states: ["idle"], count: 1 });
    expect(runId).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(calls.find((call) => call.kind === "video")?.model).toBe("ltx25-q8");
  });

  test("marks a take failed when the completed clip reports a different model", async () => {
    expect(COMPANION_MODEL_MISMATCH_LINE).toBe("The picture came out different from the one chosen. Try again.");
    const result = createHouseholdCompanion({ ...fixture.value.companion!, display_name: "Mismatch test" }, { display_name: "Author", person_id: "art-test" });
    if (!result.ok) throw new Error(result.error);
    const id = result.value.id, image = new Uint8Array(await sharp({ create: { width: 8, height: 8, channels: 4, background: "red" } }).png().toBuffer());
    const rest = addVersion(id, image, { source: "generated", label: "Rest", width: 8, height: 8, from: null }); setRest(id, rest.id); writeFileSync(join(root, id, "look", `${rest.id}.orig.png`), image);
    updateSheet(id, { views: { left: null, right: null, mouth: null }, card: { text: "red fox", species: "fox", colours: ["#CC3322"] }, key: media.key.default, state: "approved", approved_by: "Author", approved_at: new Date().toISOString() });
    const videoStatus = readyVideoStatusForTests({ ltx25: "ready", ltx25Picture: true }); __setVideoStatusForTests(videoStatus); __setCompanionArtStatusReadersForTests({ picture: async () => readyStatusForTests(), video: async () => videoStatus });
    const home = join(dataRoot, "companions");
    __setStackClientForTests({ mediaRoots: async () => ({ read: [home], write: [home] }), setMediaRoots: async () => ({ read: [home], write: [home] }), submitJob: async () => { throw new Error("unexpected finish should not run"); } } as never);
    __setVideosFetchForTests((async (_input, init) => init?.method === "POST" ? Response.json({ job: "mismatch-job", data: [] }, { status: 202 }) : Response.json({ job: "mismatch-job", state: "done", data: [{ model: "wrong-model" }] })) as typeof fetch);
    __resetFeatureLevelsForTests();
    await startStateTakes({ actor: { id: "art-test", role: "admin" } as never, companionId: id, states: ["idle"], count: 1 });
    await new Promise((resolve) => setTimeout(resolve, 30));
    const take = readStates(id).states.idle?.takes[0];
    expect(take?.failure).toBe(COMPANION_MODEL_MISMATCH_LINE);
    expect(take?.model_reported).toBeUndefined();
    expect(takePath(id, "idle", take!.id, "source.mp4")).toBeTruthy();
  });
});
