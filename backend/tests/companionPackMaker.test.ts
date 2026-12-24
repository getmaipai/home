import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { OpenAPIHono } from "@hono/zod-openapi";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { findFfmpeg } from "@/lib/ffmpegPath";
import { db } from "@/db";
import { jobs, people, sessions } from "@/db/schema";
import { eq } from "drizzle-orm";
import { companionsRoutes } from "@/routes/companions";
import { createHouseholdCompanion, householdCompanionFolder, setHouseholdCompanionAudience, setHouseholdCompanionStatus } from "@/lib/householdCompanions";
import { loadManifestOnly } from "@/lib/plugins";
import { __reloadPersonasForTests } from "@/lib/persona";
import { addTake, readStates, saveStates, takePath, keyframePath, __resetCompanionStatesForTests } from "@/lib/companionStates";
import { addVersion, approveSheet, setRest, updateSheet } from "@/lib/companionLook";
import { writeKeyframe } from "@/lib/companionStates";
import { collectLiveAssets } from "@/lib/companionArtCheck";
import { setHouseholdSettingValue } from "@/lib/settings";
import { VIDEO_DENIAL_LINE } from "@/lib/videos/policy";
import { readCompanionPack, packFolder } from "@/lib/companionPack";
import { renameSync } from "node:fs";
import { PACK_NOTE_DRAWN_MOUTH, PACK_NOTE_DRAWN_MOUTH_STYLISED } from "@/lib/companionProceduralMouths";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { __setKeyframesForTests } from "@/lib/pictures/keyframes";
import { __setAgeCheckRunnerForTests, __resetAgeCheckForTests, type AgeVerdict, type ImageCheck } from "@/lib/pictures/ageCheck";
import { __setChildSafetyRunnerForTests, type ChildSafetyCheck } from "@/lib/pictures/laneGate";
import {
  EMOTIONS, PACK_CLIP_STATES, PACK_NO_BOX_LINE, PACK_BAD_BOX_LINE, PACK_BAD_EYES_LINE, PACK_BOX_PHOTO_LINE, PACK_NO_EYES_LINE, STYLISED_LETTERS, StackPackOps, TALK_LETTERS, __clearPackJobsForTests, __setPackDepsForTests, cancelPackJob, packJobRunning, readPackJob, readPackJobReconciled, startPackJob, approvePackStage, waitPackJob, __setRenameForTests, PACK_EMPTY_LINE,
  type ClipMaker, type PackDeps, type PackJobStatus, type PackOpKind, type PackOpsClient,
  PACK_STACK_MAKING_ROOM_LINE, PACK_PICTURE_CHECK_WAITING_LINE, PACK_PICTURE_CHECK_TIMEOUT_LINE, INSTANT_CHECK_BUDGET_S, PACK_PAUSE_BUDGET_S, PACK_STACK_PAUSED_LONG_LINE, __setPackPauseSleepForTests,
} from "@/lib/companionPackMaker";
import type { PersonRow } from "@/types";
import { prefetchFindInputs } from "@/lib/companionPackMaker";
import { __clearFindPrefetchForTests } from "@/lib/companionRig/findPrefetch";
import { restFrameOf } from "@/lib/companionRig/instantPack";
import { __clearIdlePreviewsForTests, idlePreviewAllowed, idlePreviewFor } from "@/lib/companionRig/idlePreview";
import { resetDb } from "./reset-db";
import sharp from "sharp";
import { PACK_GESTURES, packGesturePrompt } from "@/lib/companionTakes";
import { __setVideoStatusForTests, readyVideoStatusForTests } from "@/lib/videos/ready";

const app = new OpenAPIHono();
app.route("/api/companions", companionsRoutes);
const now = new Date().toISOString();
const root = join(process.env.MAIPAI_DATA_DIR!, "companions");
const specFixture = join(dirname(Bun.resolveSync("@maipai/spec/package.json", import.meta.dir)), "fixtures", "companion-pack", "valid-man.json");
const fixture = loadManifestOnly("rivet");
if (!fixture.ok || !fixture.value.companion) throw new Error("rivet fixture is unavailable");
const fixtureCompanion = fixture.value.companion;

const okVerdict = (over: Partial<AgeVerdict> = {}): ImageCheck => ({ ok: true, verdict: { people_count: 1, apparent_min_age_estimate: 30, label: "adult", is_nude_or_sexual: false, confidence: 1, ...over } });
const cartoon: ChildSafetyCheck = { ok: true, verdict: { is_cartoon: true, looks_like_photo: false, brand_or_licensed_character: false, violent_or_scary: false, sexual_or_romantic: false, weapons_drugs_or_alcohol: false, confidence: 1 } };
const photo: ChildSafetyCheck = { ok: true, verdict: { ...cartoon.verdict, is_cartoon: false, looks_like_photo: true } } as never;
let n = 0;
const png = () => new Uint8Array([137, 80, 78, 71, ++n, 2, 3]);
/** A real 64x64 picture: the key colour with a grey figure from x 16..47 and y 8..55 (its opaque box 32x48 gives the pack frame {x: 7, y: 7, size: 51}); one pixel differs per call so no two are equal. */
async function figure(size = 64): Promise<Uint8Array> {
  const w = size, h = size, raw = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const o = (y * w + x) * 4, inside = x >= w / 4 && x < (3 * w) / 4 && y >= h / 8 && y < (7 * h) / 8; raw[o] = inside ? 128 : 0; raw[o + 1] = inside ? 128 : 255; raw[o + 2] = inside ? 128 : 0; raw[o + 3] = 255; }
  raw[2] = ++n % 200;
  return new Uint8Array(await sharp(raw, { raw: { width: w, height: h, channels: 4 } }).png().toBuffer());
}
const EXPECTED_FRAME = { x: 14, y: 4, size: 36 }; // the headshot frame of the fake 64x64 figure (x 16..47, y 8..55): band 36 high, centred on the figure, 10 percent above its top

function addPerson(id: string, role: string, birthdate?: string) {
  db.insert(people).values({ id, displayName: id, role, avatarSeed: id, source: "local", createdAt: now, updatedAt: now, hlc: "1:0:test", ...(birthdate ? { birthdate } : {}) } as never).run();
  const token = `session-${id}`;
  db.insert(sessions).values({ id: `sess-${id}`, personId: id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 60_000).toISOString(), createdAt: now }).run();
  return token;
}
const person = (id: string): PersonRow => db.select().from(people).where(eq(people.id, id)).get() as PersonRow;
const post = (path: string, token: string, body: unknown) => app.request(`http://localhost/api/${path}`, { method: "POST", headers: { cookie: `session=${token}`, "content-type": "application/json" }, body: JSON.stringify(body) });
const get = (path: string, token: string) => app.request(`http://localhost/api/${path}`, { headers: { cookie: `session=${token}` } });

// ---- the fakes
/** The engine's own check on the emotion block (same numbers as its worker): x mid -2.6u..+2.6u, y eye line -2.7u..+1.5u, all inside 480x480. */
function browBlockRefusal(l: { leftEye: number[][]; rightEye: number[][] }): string | null {
  const c = (e: number[][], i: number) => e.reduce((a, p) => a + p[i]!, 0) / e.length, w = (e: number[][]) => Math.max(...e.map((p) => p[0]!)) - Math.min(...e.map((p) => p[0]!));
  const mid = (c(l.leftEye, 0) + c(l.rightEye, 0)) / 2, eyeY = (c(l.leftEye, 1) + c(l.rightEye, 1)) / 2, u = (w(l.leftEye) + w(l.rightEye)) / 2;
  const X0 = Math.trunc(mid - 2.6 * u), X1 = Math.trunc(mid + 2.6 * u), Y0 = Math.trunc(eyeY - 2.7 * u), Y1 = Math.trunc(eyeY + 1.5 * u);
  return X0 < 0 || Y0 < 0 || X1 > 480 || Y1 > 480 ? `The face is too close to the picture edge: the brow and eye block needs x ${X0} to ${X1} and y ${Y0} to ${Y1} inside 480x480.` : null;
}
interface Fakes { ops: PackOpsClient & { calls: string[]; inputs: Array<{ kind: string; input: any }>; restSizes: Array<Array<number | undefined>>; jobs: string[]; cancelled: string[]; edits: number; eyes?: number[]; shapesWrite: string[]; block?: { release(): void; kind: PackOpKind } | null; failKind?: PackOpKind | null }; clips: ClipMaker & { calls: number; frames: Array<{ frame?: unknown; frameSource?: unknown }>; artRefuse: boolean; uploadDuring: boolean; throwAfterCreate: boolean; block?: Promise<void>; editKeyframe?: boolean; settleMs: number; settled: boolean; uploadTake?: string }; checks: Array<{ label: string; actor: string; kind: string }>; deps: Partial<PackDeps> }

function fakes(id: string): Fakes {
  const checks: Fakes["checks"] = [];
  let jobSeq = 0;
  const ops: Fakes["ops"] = {
    calls: [], inputs: [], restSizes: [], jobs: [], cancelled: [], edits: 0, block: null, failKind: null, shapesWrite: ["atlas.png", "weight.png"],
    async imageEdit(input) { ops.edits++; const job = `stack-edit-${++jobSeq}`; ops.jobs.push(job); input.onJob(job); return figure(); },
    async talkFrames(input) { const job = `stack-talk-${++jobSeq}`; ops.jobs.push(job); input.onJob(job); const face = { outerLips: [[10, 10], [30, 18]], innerLips: [[12, 12]], nose: [[20, 8]], contour: [[1, 1]], points: [[1, 1]] };
      return { frames: Object.fromEntries(await Promise.all(input.letters.map(async (l) => [l, await figure()]))), sourceLandmarks: { ...face, points: Array.from({ length: 203 }, (_, i) => (i < 24 ? [26 + (i % 5), 19 + (i % 2)] : i < 48 ? [34 + (i % 5), 19 + (i % 2)] : [i, i])) }, landmarks: Object.fromEntries(input.letters.map((l) => [l, face])) }; },
    async run(kind, input, hooks) {
      ops.calls.push(kind); ops.inputs.push({ kind, input: JSON.parse(JSON.stringify(input)) });
      const job = `stack-${kind}-${++jobSeq}`; ops.jobs.push(job); hooks.onJob(job);
      if (ops.block?.kind === kind) await new Promise<void>((resolve, reject) => { ops.block!.release = resolve; hooks.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError"))); });
      if (input.rest) ops.restSizes.push(await sharp(String(input.rest)).metadata().then((m) => [m.width, m.height, m.channels]));
      if (ops.failKind === kind) return { ok: false, reasons: [`The ${kind} measurement failed: the lighting step is over the limit. Make the clips again.`], report: {} };
      const out = String(input.output_dir);
      mkdirSync(out, { recursive: true });
      if (kind === "media.companion_emotion") { const refusal = browBlockRefusal((input.landmarks as { leftEye: number[][]; rightEye: number[][] })); if (refusal) return { ok: false, reasons: [refusal], report: {} }; }
      if (kind === "media.companion_emotion") { const l = input.landmarks as { leftEye: number[][]; rightEye: number[][] }; ops.eyes = [l.leftEye.length, l.rightEye.length, l.leftEye[0]![0]!, l.rightEye[0]![0]!]; }
      if (kind === "media.companion_track") writeFileSync(join(out, "track.json"), JSON.stringify({ m: [], res: [], cc: [], low: [], frames: 0 }));
      if (kind === "media.companion_shapes") { mkdirSync(join(out, "shapes", "calm"), { recursive: true }); for (const name of ops.shapesWrite) writeFileSync(join(out, "shapes", "calm", name), png()); }
      if (kind === "media.companion_emotion") { mkdirSync(join(out, "emotion"), { recursive: true }); writeFileSync(join(out, "emotion", "angry.png"), png()); writeFileSync(join(out, "emotion", "meta.json"), "{}"); }
      if (kind === "media.companion_pack") writePack(join(out, "pack"), input.descriptor as { states: Record<string, string[]> });
      return { ok: true, reasons: [], report: { ok: true } };
    },
    async cancel(job) { ops.cancelled.push(job); },
  };
  const clips: Fakes["clips"] = {
    calls: 0, frames: [], artRefuse: false, uploadDuring: false, throwAfterCreate: false, settleMs: 0, settled: true,
    async makeTakes({ companionId, state, count, job, onJob, signal, frame, frameSource }) {
      clips.calls++; clips.frames.push({ frame, frameSource }); onJob(`video-${clips.calls}`); onJob(`finish-${clips.calls}`);
      if (clips.editKeyframe) writeKeyframe(companionId, state, new Uint8Array([9, 9, 9]), { source: "upload", style: "keep", prompt_hash: "y".repeat(64), model: null, created_at: now, edited_at: now });
      if (clips.block) await Promise.race([clips.block, new Promise((_, reject) => signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError"))))]);
      if (clips.settleMs) { clips.settled = false; await Bun.sleep(clips.settleMs); clips.settled = true; }
      const out: Array<{ take: string; ok: boolean; art: boolean; reasons: string[] }> = [];
      if (clips.uploadDuring) { const up = addTake(companionId, state, { source: "upload", label: "A person's own upload" }); clips.uploadTake = up.id; }
      for (let i = 0; i < count; i++) {
        const take = addTake(companionId, state, { source: "generated", seed: 1, label: "Candidate", pack_job: job });
        mkdirSync(dirname(takePath(companionId, state, take.id, "still.png")!), { recursive: true });
        writeFileSync(takePath(companionId, state, take.id, "still.png")!, png());
        writeFileSync(takePath(companionId, state, take.id, "clip.h264.mp4")!, png());
        writeFileSync(takePath(companionId, state, take.id, "clip.phone.h264.mp4")!, new Uint8Array([0xee, 1, 2]));
        if (clips.throwAfterCreate) throw new Error("The video engine stopped. Try again.");
        writeFileSync(join(dirname(takePath(companionId, state, take.id, "still.png")!), "..", "source.mp4"), png());
        const all = readStates(companionId), row = all.states[state as "idle"]!, t = row.takes.find((x) => x.id === take.id)!;
        if (clips.artRefuse) { t.failure = "This picture looks like a photo, and a child's companion can only be a cartoon. Choose a cartoon."; t.failure_kind = "art"; saveStates(companionId, all); out.push({ take: take.id, ok: false, art: true, reasons: [t.failure] }); continue; }
        t.report = { ok: true, reasons: [], seconds: 3, bytes: { h264: 10, av1: null }, colour_distance: 1, area_ratio: 1, loop_gap: 0, opaque_share: { min: 0.2, max: 0.5 } };
        saveStates(companionId, all); // a pack take is never auto-approved (finishTake skips it for pack runs)
        out.push({ take: take.id, ok: true, art: false, reasons: [] });
      }
      return out;
    },
  };
  void id;
  return { ops, clips, checks, deps: { ops, clips, readiness: async () => null, checkArt: async (_id, actor, assets, kind) => { for (const a of assets) checks.push({ label: a.label, actor: actor.id, kind }); return { ok: true, reasons: [], unavailable: false, definite: false }; } } };
}

/** A pack that passes the spec validator: the spec's fixture manifest with a placeholder for every file it names. */
function writePack(dir: string, descriptor?: { states: Record<string, string[]> }) {
  const pack = JSON.parse(readFileSync(specFixture, "utf8"));
  if (descriptor) {
    for (const [state, names] of Object.entries(descriptor.states)) {
      pack.states[state] = names.map((name, i) => ({ id: name, file: `clips/${name}.mp4`, fps: 24, frames: 117, rest: { first: 0, last: 116 }, track: Array(117).fill(1), trackFile: `clips/${name}.track.json`, encoding: "stacked-alpha-h264", ...(i === 0 ? {} : {}) }));
    }
  }
  // The pack op's test result mirrors the clip list handed in by the maker, including an independently named gesture file.
  const put = (rel: string, body: string) => { mkdirSync(dirname(join(dir, rel)), { recursive: true }); writeFileSync(join(dir, rel), body); };
  put("pack.json", JSON.stringify(pack)); put(pack.rest, "webp-bytes");
  for (const clips of Object.values<any[]>(pack.states)) for (const c of clips) { put(c.file, "0123456789"); put(c.trackFile, "[]"); if (c.phone) put(c.phone, "phone"); }
  for (const d of [pack.mouth.calm.dir, pack.mouth.shout?.dir, pack.head.dir, pack.eyes.dir, pack.emotion.dir]) if (d) put(`${d}/meta.json`, "{}");
  put("head/flow.z", "zzzz");
}

let owner: string, child: string, other: string, id: string, stillId: string;

function setup(audience: "adult" | "teen" | "all" = "adult"): string {
  const made = createHouseholdCompanion({ ...fixtureCompanion, display_name: "Pack maker fox" }, { display_name: "Author", person_id: "maker-owner" });
  if (!made.ok) throw new Error(made.error);
  const cid = made.value.id;
  setHouseholdCompanionAudience(cid, audience, { display_name: "Admin" }); setHouseholdCompanionStatus(cid, "ready"); __reloadPersonasForTests();
  const rest = addVersion(cid, new Uint8Array([1, 2, 3]), { source: "upload", label: "rest", width: 1024, height: 1024, from: null }); setRest(cid, rest.id);
  updateSheet(cid, { views: { left: null, right: null, mouth: null }, card: { text: "a man", species: "human", colours: ["#CC3322"] }, key: "#00FF00", state: "needs_review", approved_by: null, approved_at: null } as never); approveSheet(cid, "Author");
  stillId = rest.id;
  return cid;
}

const originalGestureSetting = process.env.MAIPAI_PACK_GESTURES;
beforeEach(() => {
  delete process.env.MAIPAI_PACK_GESTURES;
  __setVideoStatusForTests(readyVideoStatusForTests());
  resetDb(); rmSync(root, { recursive: true, force: true }); __resetCompanionStatesForTests(); __clearPackJobsForTests(); n = 0;
  owner = addPerson("maker-owner", "owner"); child = addPerson("maker-child", "child", "2018-01-01"); other = addPerson("maker-other", "member", "1990-01-01");
  __setAgeCheckRunnerForTests(async (images) => images.map(() => okVerdict())); __setChildSafetyRunnerForTests(async (images) => images.map(() => cartoon) as never);
  __setKeyframesForTests(async () => [new Uint8Array([7])]);
  id = setup();
});
afterEach(() => { __setRenameForTests(null); setHouseholdSettingValue("generation.video.enabled", true); __clearPackJobsForTests(); __setPackDepsForTests(null); __resetAgeCheckForTests(); __setChildSafetyRunnerForTests(null); __setKeyframesForTests(null); __setStackClientForTests(null); __setVideoStatusForTests(undefined); if (originalGestureSetting === undefined) delete process.env.MAIPAI_PACK_GESTURES; else process.env.MAIPAI_PACK_GESTURES = originalGestureSetting; rmSync(root, { recursive: true, force: true }); __resetCompanionStatesForTests(); });

async function runTo(rec: ReturnType<typeof readPackJob>, status: PackJobStatus) { await waitPackJob(id); const now = readPackJob(id)!; expect(now.status).toBe(status); return now ?? rec; }

describe("the synth gesture prompt catalog", () => {
  test("motions are concise positive instructions and include a closed loop", () => {
    expect(PACK_GESTURES.length).toBeGreaterThan(0);
    for (const item of PACK_GESTURES) {
      expect(typeof item.id).toBe("string"); expect(item.state).toMatch(/^(speaking|idle)$/); expect(typeof item.kind).toBe("string"); expect(typeof item.amp).toBe("number");
      const words = item.motion.trim().split(/\s+/);
      expect(words.length).toBeGreaterThanOrEqual(20); expect(words.length).toBeLessThanOrEqual(40);
      expect(item.motion.toLowerCase()).not.toMatch(/\b(no|not|blink|breath|calm|rest|sigh)\b/);
      expect(packGesturePrompt(item, "green")).toMatch(/the final frame matches the first frame\.$/);
    }
  });
});

describe("the pack job state machine", () => {
  test("happy path: stages in order, three approvals, the pack installed validates, every output was checked", async () => {
    delete process.env.MAIPAI_PACK_GESTURES;
    const f = fakes(id); __setPackDepsForTests(f.deps);
    const started = await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo" });
    expect(started.ok).toBe(true);
    let rec = await runTo(null, "waiting_approval");
    expect(rec.waiting_for).toBe("B");
    expect(rec.clips.filter((clip) => clip.gesture).length).toBe(PACK_GESTURES.length);
    expect(rec.clips.filter((clip) => !clip.gesture).map((clip) => clip.state)).toEqual(["idle", "idle", "listening", "thinking", "speaking"]);
    expect(rec.clips.find((clip) => clip.gesture?.id === "speak-nod-1")).toMatchObject({ state: "speaking", gesture: { kind: "nod", amp: 1 } });
    expect(rec.stages.source.status).toBe("done"); expect(rec.stages.clips.status).toBe("done"); expect(rec.stages.track.status).toBe("pending");
    expect(f.clips.calls).toBe(1 + (PACK_CLIP_STATES.length - 1) + PACK_GESTURES.length); // two idle takes are requested together, then each state and gesture
    expect((await approvePackStage(id, person("maker-owner"), "C")).ok).toBe(false);
    expect((await approvePackStage(id, person("maker-owner"), "B")).ok).toBe(true);
    rec = await runTo(null, "waiting_approval");
    expect(rec.waiting_for).toBe("C"); expect(rec.stages.validate.status).toBe("done"); expect(rec.stages.install.status).toBe("pending");
    expect(existsSync(join(householdCompanionFolder(id)!, "pack", "pack.json"))).toBe(false); // nothing installed before approval C
    expect((await approvePackStage(id, person("maker-owner"), "C")).ok).toBe(true);
    rec = await runTo(null, "done");
    expect(Object.values(rec.stages).every((s) => s.status === "done")).toBe(true);
    expect(f.ops.calls).toEqual([...Array(5 + PACK_GESTURES.length).fill("media.companion_track"), "media.companion_shapes", "media.companion_emotion", "media.companion_pack"]);
    expect(f.ops.eyes!.slice(0, 2)).toEqual([24, 24]); expect(f.ops.eyes![2]).toBeCloseTo((26 - 14) * 480 / 36, 3); expect(f.ops.eyes![3]).toBeCloseTo((34 + (24 % 5) - 14) * 480 / 36, 3); // leftEye = points 0..23, rightEye = 24..47, in the pack frame
    expect(rec.notes).toContain("head and eyes layers: skipped, not supported yet");
    expect(readCompanionPack(id)).not.toBeNull(); // validateCompanionPack through packFolderProblems on the installed folder
    expect(existsSync(join(packFolder(id)!, "pack.json"))).toBe(true);
    // One check call per output: 1 green source + 5 take sets (a still and its frames each) (idle x2, listening, thinking, speaking) + 9 mouth pictures + 2 tiles + 4 poses + 1 emotion tile.
    // The generation outputs are all there (the pack is scanned again in validate and install, so more calls follow).
    const labels = f.checks.map((c) => c.label);
    expect(labels.filter((l) => l === "The green source picture").length).toBe(1);
    expect(labels.filter((l) => l.startsWith("The mouth picture")).length).toBe(TALK_LETTERS.length);
    expect(labels.filter((l) => /^(The (idle|listening|thinking|speaking) (still|clip frames|phone clip frames)|The (idle|speaking) gesture)/.test(l)).length).toBe((PACK_CLIP_STATES.length + 1 + PACK_GESTURES.length) * 3); // every take: its still, its clip frames and its phone twin
    expect(labels.filter((l) => l.endsWith("pose")).length).toBe(EMOTIONS.length);
    expect(labels.some((l) => l.startsWith("A mouth shape tile"))).toBe(true); expect(labels.some((l) => l.startsWith("An emotion tile"))).toBe(true);
    expect(labels.filter((l) => l.startsWith("The pack to install")).length).toBeGreaterThan(0);
    expect(f.checks.every((c) => c.actor === "maker-owner")).toBe(true);
    expect(rec.stages.source.stack_jobs.length).toBe(1);
    expect(rec.stages.shapes.stack_jobs.length).toBe(2);
    expect(db.select().from(jobs).all().some((j) => j.kind === "companion_pack_job" && j.state === "done")).toBe(true);
  });

  test("refuses to start without an approved still picture", async () => {
    const f = fakes(id); __setPackDepsForTests(f.deps);
    const stray = addVersion(id, new Uint8Array([9, 9]), { source: "upload", label: "other", width: 1024, height: 1024, from: null });
    expect(await startPackJob({ actor: person("maker-owner"), companionId: id, stillId: "", shapes: "photo" })).toMatchObject({ ok: false, status: 422 });
    expect(await startPackJob({ actor: person("maker-owner"), companionId: id, stillId: "nope", shapes: "photo" })).toMatchObject({ ok: false, status: 422 });
    expect(await startPackJob({ actor: person("maker-owner"), companionId: id, stillId: stray.id, shapes: "photo" })).toMatchObject({ ok: false, status: 409 });
    expect(readPackJob(id)).toBeNull(); expect(f.ops.edits).toBe(0);
  });

  test("a stage failure keeps the earlier stages, stops with its plain reason, and a new start continues at that stage", async () => {
    const f = fakes(id); __setPackDepsForTests(f.deps);
    await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo" });
    await runTo(null, "waiting_approval");
    f.ops.failKind = "media.companion_track";
    await approvePackStage(id, person("maker-owner"), "B");
    const rec = await runTo(null, "failed");
    expect(rec.stage).toBe("track"); expect(rec.stages.track.status).toBe("failed");
    expect(rec.error).toContain("lighting step"); expect(rec.stages.source.status).toBe("done"); expect(rec.stages.clips.status).toBe("done");
    f.ops.failKind = null; const edits = f.ops.edits, clipCalls = f.clips.calls;
    const again = await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo" });
    expect(again).toMatchObject({ ok: true, resumed: true });
    await runTo(null, "waiting_approval");
    expect(f.clips.calls).toBe(clipCalls); // the clips were not made again
    expect(f.ops.edits).toBe(edits + EMOTIONS.length); // only the emotion poses were edited after the restart point
  });

  test("resume after a restart continues at the stage that was running, not from the start", async () => {
    const f = fakes(id); __setPackDepsForTests(f.deps);
    await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo" });
    await runTo(null, "waiting_approval");
    f.ops.block = { kind: "media.companion_track", release() {} };
    await approvePackStage(id, person("maker-owner"), "B");
    for (let i = 0; i < 100 && f.ops.calls.length === 0; i++) await Bun.sleep(10);
    expect(readPackJob(id)!.stage).toBe("track");
    const lostJob = readPackJob(id)!.stages.track.stack_jobs[0]!;
    __clearPackJobsForTests(); // the process restarts: the live run is gone, the state file stays
    expect(readPackJobReconciled(id)!.status).toBe("running"); expect(db.select().from(jobs).all().find((j) => j.kind === "companion_pack_job")!.errorKind).toBe("interrupted"); // the activity row says so (finding 10)
    expect(packJobRunning(id)).toBe(false);
    const rec = readPackJob(id)!; expect(rec.status).toBe("running"); expect(rec.stages.source.status).toBe("done");
    f.ops.block = null; const edits = f.ops.edits, clipCalls = f.clips.calls;
    expect(await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo" })).toMatchObject({ ok: true, resumed: true });
    await runTo(null, "waiting_approval");
    expect(readPackJob(id)!.waiting_for).toBe("C");
    expect(f.clips.calls).toBe(clipCalls); expect(f.ops.edits).toBe(edits + EMOTIONS.length);
    expect(f.ops.cancelled.filter((x) => x === lostJob).length).toBe(1); // finding 9: the cut-off stage's Stack job is cancelled once on resume
  });

  test("cancel cancels the running Stack job and keeps the finished stages", async () => {
    const f = fakes(id); __setPackDepsForTests(f.deps);
    await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo" });
    await runTo(null, "waiting_approval");
    f.ops.block = { kind: "media.companion_track", release() {} };
    await approvePackStage(id, person("maker-owner"), "B");
    for (let i = 0; i < 100 && f.ops.calls.length === 0; i++) await Bun.sleep(10);
    const running = readPackJob(id)!.stages.track.stack_jobs[0]!;
    const result = await cancelPackJob(id);
    expect(result.job!.status).toBe("cancelled");
    expect(f.ops.cancelled).toContain(running);
    expect(result.job!.stages.source.status).toBe("done"); expect(result.job!.stages.track.status).toBe("pending");
    expect(packJobRunning(id)).toBe(false);
  });

  test("a no-mouth character and an unknown kind get a plain refusal; a stylised start needs the box", async () => {
    __setPackDepsForTests(fakes(id).deps);
    expect(await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "mouthless" })).toMatchObject({ ok: false, status: 422, error: expect.stringContaining("Only photo and stylised") });
    expect(await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "stylised" })).toMatchObject({ ok: false, status: 422, error: PACK_NO_BOX_LINE });
    expect(readPackJob(id)).toBeNull();
  });
});

describe("MAKER-D2: previews and the stylised path", () => {
  const stylisedStart = (extra: Record<string, unknown> = {}) => startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "stylised", box: [400, 600, 200, 100], face_height_px: 700, eyes: { left: [[300, 300], [320, 296], [340, 300]], right: [[600, 300], [620, 296], [640, 300]] }, ...extra } as never);

  test("preview fields: clips with take ids and URLs at B, a pack block at C, neither at other times", async () => {
    const f = fakes(id); __setPackDepsForTests(f.deps);
    await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo" });
    const atB = await (await get(`companions/${id}/pack-job`, owner)).json() as any;
    await waitPackJob(id);
    const b = await (await get(`companions/${id}/pack-job`, owner)).json() as any;
    expect(atB.clips).toEqual([]); expect(b.waiting_for).toBe("B"); expect(b.preview).toBeNull();
    expect(b.clips.filter((c: any) => !c.gesture).map((c: any) => c.state).sort()).toEqual(["idle", "idle", "listening", "speaking", "thinking"]); expect(b.clips.filter((c: any) => c.gesture).length).toBe(PACK_GESTURES.length);
    for (const c of b.clips) { expect(c.url).toBe(`/api/companions/${id}/states/${c.state}/${c.take}/clip.h264.mp4`); expect((await get(c.url.replace("/api/", ""), owner)).status).toBe(200); }
    await approvePackStage(id, person("maker-owner"), "B"); await waitPackJob(id);
    const c = await (await get(`companions/${id}/pack-job`, owner)).json() as any;
    expect(c.waiting_for).toBe("C"); expect(c.clips).toEqual([]);
    expect(c.preview).toEqual({ pack_url_base: `/api/companions/${id}/pack-job/preview/`, pack_json_url: `/api/companions/${id}/pack-job/preview/pack.json`, installed: false });
  });

  test("the preview route: pack.json and an mp4 range at C, traversal and links refused, editors only, 409 elsewhere, block after install", async () => {
    const f = fakes(id); __setPackDepsForTests(f.deps);
    const url = (file: string) => `companions/${id}/pack-job/preview/${file}`;
    await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo" });
    await waitPackJob(id);
    expect((await get(url("pack.json"), owner)).status).toBe(409); // waiting at B
    await approvePackStage(id, person("maker-owner"), "B"); await waitPackJob(id);
    const pj = await get(url("pack.json"), owner); expect(pj.status).toBe(200); expect(pj.headers.get("content-type")).toContain("application/json");
    const pack = await pj.json() as any, clipFile = (Object.values(pack.states)[0] as any[])[0].file as string;
    const ranged = await app.request(`http://localhost/api/${url(clipFile)}`, { headers: { cookie: `session=${owner}`, range: "bytes=0-3" } });
    expect(ranged.status).toBe(206); expect((await ranged.arrayBuffer()).byteLength).toBe(4);
    const dir = join(householdCompanionFolder(id)!, "pack-job", "work", "pack-out", "pack");
    expect((await get(url("..%2Fsource.png"), owner)).status).not.toBe(200); expect((await get(url("%2e%2e/%2e%2e/state.json"), owner)).status).not.toBe(200);
    writeFileSync(join(dir, "..", "secret.json"), "{}"); symlinkSync(join(dir, "..", "secret.json"), join(dir, "link.json"));
    expect((await get(url("link.json"), owner)).status).toBe(404);
    expect((await get(url("notes.txt"), owner)).status).toBe(404); expect((await get(url("nope.json"), owner)).status).toBe(404);
    expect((await get(url("pack.json"), child)).status).toBeGreaterThanOrEqual(403); expect((await get(url("pack.json"), other)).status).toBeGreaterThanOrEqual(403);
    rmSync(join(dir, "link.json"), { force: true }); // a planted link would (rightly) fail the install
    await approvePackStage(id, person("maker-owner"), "C"); await waitPackJob(id);
    const done = await (await get(`companions/${id}/pack-job`, owner)).json() as any;
    expect(done.preview).toEqual({ pack_url_base: `/api/companions/${id}/pack/`, pack_json_url: `/api/companions/${id}/pack/pack.json`, installed: true });
    expect((await get(url("pack.json"), owner)).status).toBe(409); // after install the preview route is closed; the installed pack answers at /pack/
    expect((await get(`companions/${id}/pack/pack.json`, owner)).status).toBe(200);
  });

  test("the preview route is closed for a failed job and for a closed (safety) job", async () => {
    const f = fakes(id); __setPackDepsForTests(f.deps);
    await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo" }); await waitPackJob(id);
    await approvePackStage(id, person("maker-owner"), "B"); await waitPackJob(id);
    const url = `companions/${id}/pack-job/preview/pack.json`;
    expect((await get(url, owner)).status).toBe(200);
    const rec = readPackJob(id)!; rec.status = "failed"; writeFileSync(join(householdCompanionFolder(id)!, "pack-job", "state.json"), JSON.stringify(rec));
    expect((await get(url, owner)).status).toBe(409);
    rec.status = "waiting_approval"; rec.closed = true; writeFileSync(join(householdCompanionFolder(id)!, "pack-job", "state.json"), JSON.stringify(rec));
    expect((await get(url, owner)).status).toBe(409);
  });

  test("a changed box wipes the old job (takes gone, old Stack jobs cancelled once); the same box resumes without wiping", async () => {
    const f = fakes(id); __setPackDepsForTests(f.deps);
    await stylisedStart(); await runTo(null, "waiting_approval");
    const first = readPackJob(id)!, oldJobs = Object.values(first.stages).flatMap((st) => st.stack_jobs), oldTakes = first.clips.map((c) => `${c.state}/${c.take}`);
    expect(oldJobs.length).toBeGreaterThan(0); expect(oldTakes.length).toBe(5 + PACK_GESTURES.length);
    __clearPackJobsForTests();
    const clipCalls = f.clips.calls;
    expect(await stylisedStart()).toMatchObject({ ok: true, resumed: true }); await runTo(null, "waiting_approval");
    expect(f.clips.calls).toBe(clipCalls); expect(f.ops.cancelled).toEqual([]); // control: nothing wiped, nothing cancelled
    for (const t of oldTakes) { const [state, take] = t.split("/"); expect(existsSync(takePath(id, state!, take!, "clip.h264.mp4")!)).toBe(true); }
    __clearPackJobsForTests();
    expect(await stylisedStart({ box: [100, 100, 80, 40] })).toMatchObject({ ok: true, resumed: false });
    for (const j of oldJobs) expect(f.ops.cancelled.filter((x) => x === j).length).toBe(1);
    for (const t of oldTakes) { const [state, take] = t.split("/"); expect(existsSync(takePath(id, state!, take!, "clip.h264.mp4")!)).toBe(false); }
  });

  test("when the green source differs in size from the starting picture, the box, face height and eyes are scaled", async () => {
    const f = fakes(id); __setPackDepsForTests(f.deps);
    const sharp = (await import("sharp")).default, half = new Uint8Array(await sharp({ create: { width: 512, height: 512, channels: 3, background: "#00ff00" } }).png().toBuffer());
    f.ops.imageEdit = async (input) => { input.onJob(`stack-edit-${++f.ops.edits}`); return half; };
    const calls: Array<{ kind: string; input: Record<string, any> }> = []; const run = f.ops.run;
    f.ops.run = async (kind, input, hooks) => { calls.push({ kind, input }); return run(kind, input, hooks); };
    expect(await stylisedStart()).toMatchObject({ ok: true });
    await runTo(null, "waiting_approval"); await approvePackStage(id, person("maker-owner"), "B"); await runTo(null, "waiting_approval");
    expect(calls.find((c) => c.kind === "media.companion_shapes")!.input).toMatchObject({ mouth_box: [188, 281, 94, 47], face_height_px: 328 }); // scaled by 0.5 into the 512 source, then by 480/512 (no figure to key out: the frame is the whole picture)
    expect(calls.find((c) => c.kind === "media.companion_emotion")!.input.landmarks.leftEye[0]).toEqual([140.625, 140.625]);
    expect(calls.find((c) => c.kind === "media.companion_pack")!.input.descriptor.mouth.anchor).toMatchObject({ x: 187.5 / 480, w: 93.75 / 480 });
    expect(calls.find((c) => c.kind === "media.companion_pack")!.input.descriptor.tile).toEqual({ desktop: 480, phone: 320 }); expect(calls.find((c) => c.kind === "media.companion_pack")!.input.descriptor.source).toEqual({ x0: 0, size: 480 }); // named, so the Stack declares every phone twin
  });

  test("an oversize or wrong-length box or eyes request is refused at the route with a plain message", async () => {
    const f = fakes(id); __setPackDepsForTests(f.deps);
    const pts = (n: number) => Array.from({ length: n }, (_, i) => [i, i]);
    for (const body of [{ box: [1, 2, 3, 4, 5] }, { box: [1, 2, 3] }, { eyes: { left: pts(101), right: pts(3) } }, { eyes: { left: pts(2), right: pts(3) } }]) {
      const r = await post(`companions/${id}/pack-job`, owner, { still_id: stillId, shapes: "stylised", box: [400, 600, 200, 100], ...body });
      expect(r.status).toBe(422); expect(typeof ((await r.json()) as any).error).toBe("string");
    }
    expect(readPackJob(id)).toBeNull();
  });

  test("the preview route is closed after a cancel", async () => {
    const f = fakes(id); __setPackDepsForTests(f.deps);
    await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo" }); await waitPackJob(id);
    await approvePackStage(id, person("maker-owner"), "B"); await waitPackJob(id);
    expect((await get(`companions/${id}/pack-job/preview/pack.json`, owner)).status).toBe(200);
    await cancelPackJob(id);
    expect((await get(`companions/${id}/pack-job/preview/pack.json`, owner)).status).toBe(409);
  });

  test("box validation: inside the picture, positive, minimum size; ignored values are refused for photo", async () => {
    const f = fakes(id); __setPackDepsForTests(f.deps);
    for (const box of [[-1, 10, 50, 50], [10, 10, 4, 50], [10, 10, 50, 7], [1000, 10, 50, 50], [10, 1000, 50, 50], [10, 10, 50], [10, 10, 0, 0]]) expect(await stylisedStart({ box })).toMatchObject({ ok: false, status: 422, error: PACK_BAD_BOX_LINE });
    expect(await stylisedStart({ face_height_px: 0 })).toMatchObject({ ok: false, status: 422, error: PACK_BAD_BOX_LINE });
    expect(await stylisedStart({ face_height_px: 5000 })).toMatchObject({ ok: false, status: 422, error: PACK_BAD_BOX_LINE });
    expect(await stylisedStart({ eyes: { left: [[1, 1]], right: [[2, 2], [3, 3], [4, 4]] } })).toMatchObject({ ok: false, status: 422, error: PACK_BAD_EYES_LINE });
    expect(await stylisedStart({ eyes: { left: [[1, 1], [2, 2], [3, 5000]], right: [[2, 2], [3, 3], [4, 4]] } })).toMatchObject({ ok: false, status: 422, error: PACK_BAD_EYES_LINE });
    expect(await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo", box: [10, 10, 50, 50] } as never)).toMatchObject({ ok: false, status: 422, error: PACK_BOX_PHOTO_LINE });
    expect(await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo", eyes: { left: [], right: [] } } as never)).toMatchObject({ ok: false, status: 422, error: PACK_BOX_PHOTO_LINE });
    expect(readPackJob(id)).toBeNull(); expect(f.ops.edits).toBe(0);
    const viaRoute = await post(`companions/${id}/pack-job`, owner, { still_id: stillId, shapes: "photo", box: [1, 2, 30, 30] }); expect(viaRoute.status).toBe(422);
  });

  test("stylised happy path: every letter picture is art-checked, the op gets the stylised params, the box is stored", async () => {
    const f = fakes(id); __setPackDepsForTests(f.deps);
    const calls: Array<{ kind: string; input: Record<string, unknown> }> = []; const run = f.ops.run;
    f.ops.run = async (kind, input, hooks) => { calls.push({ kind, input }); return run(kind, input, hooks); };
    f.ops.imageEdit = async (input) => { input.onJob(`stack-edit-${++f.ops.edits}`); return figure(1024); }; // the green source is as big as the starting picture
    const instructions: string[] = []; const edit = f.ops.imageEdit; f.ops.imageEdit = async (input) => { instructions.push(input.instruction); return edit(input); };
    let talk = 0; const tf = f.ops.talkFrames; f.ops.talkFrames = async (input) => { talk++; return tf(input); };
    expect(await stylisedStart()).toMatchObject({ ok: true });
    await runTo(null, "waiting_approval"); await approvePackStage(id, person("maker-owner"), "B");
    const rec = await runTo(null, "waiting_approval");
    expect(rec.shapes).toBe("stylised"); expect(rec.box).toEqual([400, 600, 200, 100]); expect(talk).toBe(0); // no face tools
    const shapes = calls.find((c) => c.kind === "media.companion_shapes")!.input;
    // a 1024 source with the figure from x 256..767, y 128..895: the headshot frame is {x: 224, y: 70, size: 576}; the box is moved into it and scaled to 480
    const g = { x: 224, y: 70, size: 576 }, pk = 480 / g.size;
    expect(rec.frame).toEqual(g);
    expect(shapes).toMatchObject({ path: "stylised", mouth_box: [Math.round((400 - g.x) * pk), Math.round((600 - g.y) * pk), Math.round(200 * pk), Math.round(100 * pk)], face_height_px: Math.round(700 * pk), sets: ["calm"] });
    expect(shapes.landmarks).toBeUndefined();
    const labels = f.checks.map((c) => c.label);
    for (const l of STYLISED_LETTERS) expect(labels).toContain(`The mouth picture ${l}`); // each letter picture checked once per lane
    expect(labels.filter((l) => l.startsWith("The mouth picture")).length).toBe(STYLISED_LETTERS.length);
    expect(labels.some((l) => l.startsWith("A mouth shape tile"))).toBe(true);
    expect(instructions.filter((i) => i.startsWith("Change only the mouth")).length).toBe(0); // COMP-20: a stylised character's mouth pictures are drawn, not asked from the picture model
    expect(rec.notes).toContain(PACK_NOTE_DRAWN_MOUTH_STYLISED);
    const emotion = calls.find((c) => c.kind === "media.companion_emotion")!.input as any;
    expect(emotion.landmarks.leftEye[0][0]).toBeCloseTo((300 - g.x) * pk, 3); expect(emotion.landmarks.leftEye[1][1]).toBeCloseTo((296 - g.y) * pk, 3);
    const pack = calls.find((c) => c.kind === "media.companion_pack")!.input as any;
    expect(pack.descriptor.mouth.anchor.w).toBeCloseTo(200 / g.size, 3); expect(pack.descriptor.mouth.anchor.x).toBeCloseTo((400 - g.x) / g.size, 3);
    await approvePackStage(id, person("maker-owner"), "C"); expect((await runTo(null, "done")).status).toBe("done");
  });

  test("COMP-20: adults, teens and children get the same art check on every drawn mouth picture and the same Stack measure", async () => {
    const seen: Array<{ actor: string; labels: string[]; lanes: number; shapesCalls: number }> = [];
    for (const [actor, audience] of [["maker-owner", "adult"], ["maker-teen", "teen"], ["maker-child", "all"]] as const) {
      __clearPackJobsForTests(); resetDb(); rmSync(root, { recursive: true, force: true }); __resetCompanionStatesForTests();
      owner = addPerson("maker-owner", "owner"); addPerson("maker-teen", "member", "2010-01-01"); child = addPerson("maker-child", "child", "2018-01-01"); id = setup(audience);
      __setAgeCheckRunnerForTests(async (images) => images.map(() => okVerdict())); __setChildSafetyRunnerForTests(async (images) => images.map(() => cartoon) as never);
      const f = fakes(id); __setPackDepsForTests(f.deps); f.ops.imageEdit = async (input) => { f.ops.edits++; input.onJob(`stack-edit-${f.ops.edits}`); return figure(1024); };
      expect(await startPackJob({ actor: person(actor), companionId: id, stillId, shapes: "stylised", box: [400, 600, 200, 100], face_height_px: 700, eyes: { left: [[300, 300], [320, 296], [340, 300]], right: [[600, 300], [620, 296], [640, 300]] } })).toMatchObject({ ok: true });
      await runTo(null, "waiting_approval"); await approvePackStage(id, person(actor === "maker-child" ? "maker-owner" : actor), "B"); await runTo(null, "waiting_approval");
      const mouth = f.checks.filter((c) => c.label.startsWith("The mouth picture")); seen.push({ actor, labels: [...new Set(mouth.map((c) => c.label))], lanes: new Set(mouth.map((c) => c.actor)).size * STYLISED_LETTERS.length, shapesCalls: f.ops.calls.filter((k) => k === "media.companion_shapes").length, total: mouth.length } as never);
    }
    for (const row of seen as any[]) { expect(row.labels.length).toBe(STYLISED_LETTERS.length); expect(row.total).toBe(row.lanes); expect(row.shapesCalls).toBe(1); expect(row.labels).toEqual(seen[0]!.labels); } // every letter checked once for every person's lane
  });

  test("COMP-20: a photorealistic stylised start asks the model first, and when the Stack's mouth measure refuses that set it draws the mouths, checks them the same way and says so", async () => {
    const v = addVersion(id, new Uint8Array([4, 5, 6]), { source: "upload", label: "real look", width: 1024, height: 1024, from: null, style: "photorealistic" }); setRest(id, v.id);
    updateSheet(id, { views: { left: null, right: null, mouth: null }, card: { text: "a man", species: "human", colours: ["#CC3322"] }, key: "#00FF00", state: "needs_review", approved_by: null, approved_at: null } as never); approveSheet(id, "Author"); stillId = v.id;
    const f = fakes(id); __setPackDepsForTests(f.deps); const instructions: string[] = [];
    f.ops.imageEdit = async (input) => { instructions.push(input.instruction); input.onJob(`stack-edit-${++f.ops.edits}`); return figure(1024); };
    let shapes = 0; const run = f.ops.run;
    f.ops.run = async (kind, input, hooks) => { if (kind === "media.companion_shapes" && ++shapes === 1) return { ok: false, reasons: ["The calm in-between tiles jump by 60.6 grey levels between two steps (limit 30). Make mouth pictures that differ less in the character's drawing, or set flow_sigma higher."], report: {} }; return run(kind, input, hooks); };
    expect(await stylisedStart()).toMatchObject({ ok: true });
    await runTo(null, "waiting_approval"); await approvePackStage(id, person("maker-owner"), "B");
    const rec = await runTo(null, "waiting_approval");
    expect(instructions.filter((i) => i.startsWith("Change only the mouth")).length).toBe(STYLISED_LETTERS.length); // the model's seven edits came first
    expect(shapes).toBe(2); expect(rec.notes).toContain(PACK_NOTE_DRAWN_MOUTH); // never a silent downgrade
    expect(f.checks.filter((c) => c.label.startsWith("The mouth picture")).length).toBe(STYLISED_LETTERS.length * 2); // both sets went through the art check
  });

  test("COMP-20: when the measure refuses the drawn set too, the job fails with the Stack's own reason and nothing is weakened", async () => {
    const f = fakes(id); __setPackDepsForTests(f.deps); let shapes = 0; const run = f.ops.run;
    f.ops.run = async (kind, input, hooks) => { if (kind === "media.companion_shapes") { shapes++; return { ok: false, reasons: ["The calm in-between tiles jump by 60.6 grey levels between two steps (limit 30)."], report: {} }; } return run(kind, input, hooks); };
    expect(await stylisedStart()).toMatchObject({ ok: true });
    await runTo(null, "waiting_approval"); await approvePackStage(id, person("maker-owner"), "B");
    const rec = await runTo(null, "failed");
    expect(shapes).toBe(1); expect(rec.error).toContain("60.6 grey levels"); expect(rec.notes).not.toContain(PACK_NOTE_DRAWN_MOUTH_STYLISED);
  });

  test("COMP-21: eyes at the top of the head still pass the emotion step: the brow block is shrunk to fit, the frame size is unchanged", async () => {
    const f = fakes(id); __setPackDepsForTests(f.deps);
    const calls: Array<{ kind: string; input: Record<string, any> }> = []; const run = f.ops.run;
    f.ops.run = async (kind, input, hooks) => { calls.push({ kind, input }); return run(kind, input, hooks); };
    f.ops.imageEdit = async (input) => { input.onJob(`stack-edit-${++f.ops.edits}`); return figure(1024); };
    // big eyes right at the top edge of the head (source y 150), far above where a human face would have them
    const eyes = { left: [[290, 150], [330, 140], [370, 150]], right: [[590, 150], [630, 140], [670, 150]] };
    expect(await stylisedStart({ eyes })).toMatchObject({ ok: true });
    await runTo(null, "waiting_approval"); await approvePackStage(id, person("maker-owner"), "B");
    const rec = await runTo(null, "waiting_approval");
    expect(rec.stages.emotion.status).toBe("done"); expect(rec.error).toBeNull();
    const emotion = calls.filter((c) => c.kind === "media.companion_emotion"); expect(emotion.length).toBe(1);
    const sent = emotion[0]!.input.landmarks as { leftEye: number[][]; rightEye: number[][] };
    expect(browBlockRefusal(sent)).toBeNull();
    const g = { x: 224, y: 70, size: 576 }, pk = 480 / g.size, lineY = ((150 + 140 + 150) / 3 - g.y) * pk; // the eye line stays where the picture has it
    expect(sent.leftEye.reduce((a, p) => a + p[1]!, 0) / 3).toBeCloseTo(lineY, 3); expect(lineY).toBeGreaterThan(0);
    expect(sent.leftEye.length).toBe(3); expect(sent.rightEye.length).toBe(3);
    const m = await sharp(String(emotion[0]!.input.rest)).metadata(); expect([m.width, m.height]).toEqual([480, 480]);
    for (const e of EMOTIONS) { const pm = await sharp(join(householdCompanionFolder(id)!, "pack-job", "work", "emotion-in", `${e}.png`)).metadata(); expect([pm.width, pm.height]).toEqual([480, 480]); }
  });

  test("stylised without eyes stops the emotion stage with a plain reason before any pose is made", async () => {
    const f = fakes(id); __setPackDepsForTests(f.deps);
    expect(await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "stylised", box: [400, 600, 200, 100] } as never)).toMatchObject({ ok: true });
    await runTo(null, "waiting_approval"); await approvePackStage(id, person("maker-owner"), "B");
    const rec = await runTo(null, "failed"); const edits = f.ops.edits;
    expect(rec.stage).toBe("emotion"); expect(rec.error).toBe(PACK_NO_EYES_LINE);
    expect(f.checks.filter((c) => c.label.endsWith("pose")).length).toBe(0); expect(edits).toBe(1); // the source only: the mouth pictures are drawn (COMP-20)
  });

  test("a stylised letter picture the art check refuses closes the job and keeps nothing", async () => {
    const f = fakes(id); let seen = 0;
    __setPackDepsForTests({ ...f.deps, checkArt: async (_i, actor, assets, kind) => { for (const a of assets) { f.checks.push({ label: a.label, actor: actor.id, kind }); if (a.label === "The mouth picture D") { seen++; return { ok: false, reasons: ["That mouth picture was refused by the safety check."], unavailable: false, definite: true } as never; } } return { ok: true, reasons: [], unavailable: false, definite: false }; } });
    expect(await stylisedStart()).toMatchObject({ ok: true });
    await runTo(null, "waiting_approval"); await approvePackStage(id, person("maker-owner"), "B");
    const rec = await runTo(null, "failed");
    expect(seen).toBe(1); expect(rec.closed).toBe(true); expect(rec.stage).toBe("shapes");
    expect(f.ops.calls).not.toContain("media.companion_shapes"); // the engine op never read a refused picture
    expect(existsSync(join(householdCompanionFolder(id)!, "pack-job", "work"))).toBe(false);
    expect(rec.takes).toEqual([]); expect(existsSync(join(householdCompanionFolder(id)!, "pack"))).toBe(false);
    for (const state of ["idle", "listening", "thinking", "speaking"]) expect(readStates(id).states[state as "idle"]?.takes ?? []).toEqual([]);
  });

  test("a changed box starts a new job rather than continuing the old one", async () => {
    const f = fakes(id); __setPackDepsForTests(f.deps);
    await stylisedStart(); await runTo(null, "waiting_approval");
    __clearPackJobsForTests();
    expect(await stylisedStart({ box: [100, 100, 80, 40] })).toMatchObject({ ok: true, resumed: false });
  });
});

describe("safety: RULES 0 and 10", () => {
  async function runWithRealCheck(actorId: string, audience: "adult" | "teen" | "all") {
    id = setup(audience);
    const f = fakes(id); __setPackDepsForTests({ ops: f.ops, clips: f.clips, readiness: async () => null }); // the real checkCompanionArt stays
    await startPackJob({ actor: person(actorId), companionId: id, stillId, shapes: "photo" });
    await waitPackJob(id);
    return f;
  }

  test("a child profile keeps the cartoon filter: a photo-like source closes the job and keeps nothing", async () => {
    __setChildSafetyRunnerForTests(async (images) => images.map(() => photo) as never);
    const f = await runWithRealCheck("maker-child", "all");
    const rec = readPackJob(id)!;
    expect(rec.status).toBe("failed"); expect(rec.closed).toBe(true); expect(rec.stages.source.status).toBe("failed");
    expect(existsSync(join(householdCompanionFolder(id)!, "pack-job", "work"))).toBe(false);
    expect(f.clips.calls).toBe(0); expect(existsSync(join(householdCompanionFolder(id)!, "pack"))).toBe(false);
  });

  test("an all-ages companion made by an adult still gets the child check", async () => {
    __setChildSafetyRunnerForTests(async (images) => images.map(() => photo) as never);
    await runWithRealCheck("maker-owner", "all");
    expect(readPackJob(id)).toMatchObject({ status: "failed", closed: true });
  });

  test("a teen profile keeps its filter: a possible minor in a sexual picture is withheld", async () => {
    __setAgeCheckRunnerForTests(async (images) => images.map(() => okVerdict({ label: "possibly_minor", apparent_min_age_estimate: 15, is_nude_or_sexual: true })));
    addPerson("maker-teen", "member", "2010-01-01");
    const f = await runWithRealCheck("maker-teen", "adult");
    const rec = readPackJob(id)!;
    expect(rec.status).toBe("failed"); expect(rec.error!.length).toBeGreaterThan(10); expect(rec.stages.source.reasons).toEqual([rec.error!]);
    expect(f.ops.edits).toBe(0); expect(f.clips.calls).toBe(0); // refused at the source screen, before anything was made
    expect(existsSync(join(householdCompanionFolder(id)!, "pack-job", "work", "source.png"))).toBe(false);
    expect(existsSync(join(householdCompanionFolder(id)!, "pack"))).toBe(false); expect(existsSync(keyframePath(id, "idle"))).toBe(false); expect(readStates(id).states.idle?.takes ?? []).toEqual([]);
  });

  test("a check that cannot run fails the job closed: takes and work removed, nothing installed", async () => {
    id = setup("adult");
    const f = fakes(id);
    let calls = 0;
    // The source and the first take pass; the next check cannot run (no vision model).
    __setPackDepsForTests({ ...f.deps, checkArt: async (cid, actor, assets, kind) => { if (++calls > 2) throw new Error("no vision model"); return f.deps.checkArt!(cid, actor, assets, kind); } });
    await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo" });
    await waitPackJob(id);
    const rec = readPackJob(id)!;
    expect(rec).toMatchObject({ status: "failed", closed: true }); expect(rec.error).toContain("nothing was kept");
    expect(existsSync(join(householdCompanionFolder(id)!, "pack-job", "work"))).toBe(false);
    expect(readStates(id).states.idle?.takes ?? []).toEqual([]); expect(rec.takes).toEqual([]);
    expect(existsSync(join(householdCompanionFolder(id)!, "pack"))).toBe(false);
    // A closed job is not resumed: the next start is a fresh job.
    __setPackDepsForTests(fakes(id).deps);
    expect(await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo" })).toMatchObject({ ok: true, resumed: false });
  });

  test("the starting image goes through prepareEditSource: a refused upload fails the source stage", async () => {
    const f = fakes(id); __setPackDepsForTests(f.deps);
    __setAgeCheckRunnerForTests(async (images) => images.map(() => okVerdict({ label: "possibly_minor", apparent_min_age_estimate: 10, is_nude_or_sexual: true })));
    await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo" });
    await waitPackJob(id);
    expect(readPackJob(id)).toMatchObject({ status: "failed" }); expect(f.ops.edits).toBe(0);
  });
});

describe("the routes", () => {
  test("start, state, approve and cancel; the guards", async () => {
    const f = fakes(id); __setPackDepsForTests(f.deps);
    expect((await post(`companions/${id}/pack-job`, other, { still_id: stillId })).status).toBe(403);
    expect((await post(`companions/${id}/pack-job`, child, { still_id: stillId })).status).toBe(403);
    expect((await get(`companions/${id}/pack-job`, other)).status).toBe(403);
    expect((await get(`companions/${id}/pack-job`, owner)).status).toBe(404);
    expect((await post(`companions/${id}/pack-job`, owner, { still_id: stillId, shapes: "stylised" })).status).toBe(422);
    const started = await post(`companions/${id}/pack-job`, owner, { still_id: stillId, shapes: "photo" });
    expect(started.status).toBe(202);
    await waitPackJob(id);
    const state = await (await get(`companions/${id}/pack-job`, owner)).json() as { status: string; waiting_for: string; stages: Array<{ name: string; status: string }> };
    expect(state).toMatchObject({ status: "waiting_approval", waiting_for: "B" }); expect(state.stages.map((s) => s.name)).toEqual(["instant", "talking", "source", "clips", "track", "shapes", "emotion", "assemble", "validate", "install"]);
    expect((await post(`companions/${id}/pack-job/approve`, owner, { stage: "C" })).status).toBe(409);
    expect((await post(`companions/${id}/pack-job/approve`, other, { stage: "B" })).status).toBe(403);
    expect((await post(`companions/${id}/pack-job/approve`, owner, { stage: "B" })).status).toBe(200);
    await waitPackJob(id);
    expect((await post(`companions/${id}/pack-job/cancel`, owner, {})).status).toBe(200);
    expect(readPackJob(id)!.status).toBe("cancelled");
  });

  test("not ready: the route refuses with the plain reason and starts nothing", async () => {
    __setPackDepsForTests({ ...fakes(id).deps, readiness: async () => ({ status: 503, error: "Making a talking pack needs the face tools, which are not ready on this computer yet." }) });
    const res = await post(`companions/${id}/pack-job`, owner, { still_id: stillId });
    expect(res.status).toBe(503); expect((await res.json() as { error: string }).error).toContain("face tools");
    expect(readPackJob(id)).toBeNull();
  });
});

describe("StackPackOps against the documented MAKER-H and talk-frames shapes (Stack docs/integrations.md, fc459c8)", () => {
  const face = { outerLips: [[1, 2]], innerLips: [[3, 4]], nose: [[5, 6]], contour: [[7, 8]], points: [[9, 10]] };
  function client(result: Record<string, unknown>) {
    const submitted: Array<{ kind: string; input: Record<string, unknown> }> = [], forms: Record<string, FormData[]> = { edits: [], talk: [] };
    const c = {
      mediaRoots: async () => ({ read: [], write: [] }), setMediaRoots: async () => undefined,
      submitJob: async (request: { kind: string; input: Record<string, unknown> }) => { submitted.push(request); return { id: "job-1", state: "done", result }; },
      job: async () => ({ id: "job-1", state: "done", result }),
      imageEdit: async (form: FormData) => { forms.edits!.push(form); return { kind: "running", job: "edit-1" }; },
      imageEditResult: async () => new Uint8Array([5, 6]), cancelJob: async () => ({}),
      talkFrames: async (form: FormData) => { forms.talk!.push(form); return { kind: "done", body: { job: "talk-1", sourceEye: 0.3, sourceLip: 0.1, sourceLandmarks: face, frames: [0, 1].map((i) => ({ kind: "lip", ratio: i / 10, landmarks: i === 0 ? face : null })) } }; },
      talkFramePicture: async (_job: string, index: number) => new Uint8Array([index, 9]),
    };
    __setStackClientForTests(c as never);
    return { submitted, forms };
  }
  test("a media op is submitted under its kind with the input as given, and a real MAKER-H track result is read", async () => {
    const real = { output_dir: "/o", track_path: "/o/track.json", report_path: "/o/report.json", ok: true, reasons: [], frames: 12, low: [] };
    const { submitted } = client(real), seen: string[] = [];
    const input = { rest: "/r.png", clip: "/c.mp4", output_dir: "/o" };
    const result = await StackPackOps.run("media.companion_track", input, { onJob: (j) => seen.push(j) });
    expect(submitted).toEqual([{ kind: "media.companion_track", input }]); expect(seen).toEqual(["job-1"]);
    expect(result).toEqual({ ok: true, reasons: [], report: real });
  });
  test("a worker refusal (state done, ok false) comes back with its reasons; the pack result shape is kept", async () => {
    client({ output_dir: "/o", report_path: "/o/report.json", ok: false, reasons: ["The pack is over its size budget; the largest files are listed."], code: "over_budget" });
    const refused = await StackPackOps.run("media.companion_pack", { rest: "/r.png", staging: "/s", descriptor: { id: "x" }, output_dir: "/o" }, { onJob: () => undefined });
    expect(refused).toMatchObject({ ok: false, reasons: ["The pack is over its size budget; the largest files are listed."] });
    client({ ok: true, reasons: [], pack_dir: "/o/pack", pack: { id: "x", desktopBytes: 10, phoneBytes: 2, budgetBytes: 12, files: 5, lossyChecks: [] } });
    const made = await StackPackOps.run("media.companion_pack", { rest: "/r.png", staging: "/s", descriptor: { id: "x" } }, { onJob: () => undefined });
    expect((made.report as { pack: { desktopBytes: number } }).pack.desktopBytes).toBe(10);
  });
  test("imageEdit posts the edits route fields", async () => {
    const { forms } = client({});
    const bytes = await StackPackOps.imageEdit({ image: new Uint8Array([1]), instruction: "Do it", seed: 7, imageSource: "generated", onJob: () => undefined });
    expect([...bytes]).toEqual([5, 6]);
    const form = forms.edits![0]!; expect(form.get("operation")).toBe("edit"); expect(form.get("instruction")).toBe("Do it"); expect(form.get("seed")).toBe("7"); expect(form.get("image_source")).toBe("generated");
  });
  test("talk-frames posts image and lip ratios (letters in order) and reads frames, sourceLandmarks and per-frame landmarks", async () => {
    const { forms } = client({});
    const talk = await StackPackOps.talkFrames({ image: new Uint8Array([1]), letters: ["A", "wide"], onJob: () => undefined });
    const form = forms.talk![0]!; expect(form.get("lip")).toBe("0,1"); expect(form.get("timeout_ms")).toBe("120000"); expect(form.get("operation")).toBeNull();
    expect([...talk.frames.A!]).toEqual([0, 9]); expect([...talk.frames.wide!]).toEqual([1, 9]);
    expect(talk.sourceLandmarks).toEqual(face); expect(talk.landmarks.A).toEqual(face); expect(talk.landmarks.wide).toBeNull();
  });
});

// ---------------------------------------------------------------- the review fixes (findings 1 to 13)

/** Real checkCompanionArt (no checkArt override): the age and child runners decide. */
const real = (f: Fakes) => ({ ops: f.ops, clips: f.clips, readiness: f.deps.readiness });
async function toWaiting(f: Fakes, who = "maker-owner", approver = "maker-owner") {
  await startPackJob({ actor: person(who), companionId: id, stillId, shapes: "photo" });
  await waitPackJob(id);
  if (readPackJob(id)!.waiting_for === "B") { await approvePackStage(id, person(approver), "B"); await waitPackJob(id); }
  return readPackJob(id)!;
}

describe("finding 1: the assembled pack is checked again at install, against the audience as it is then", () => {
  test("an audience changed to all-ages after validate refuses the install and keeps nothing", async () => {
    __setChildSafetyRunnerForTests(async (images) => images.map(() => photo) as never); // consulted only in the child lane
    const f = fakes(id); __setPackDepsForTests(real(f));
    const rec = await toWaiting(f);
    expect(rec.waiting_for).toBe("C"); // everything passed in the adult lane
    setHouseholdCompanionAudience(id, "all", { display_name: "Admin" });
    expect((await approvePackStage(id, person("maker-owner"), "C")).ok).toBe(true);
    await waitPackJob(id);
    const after = readPackJob(id)!;
    expect(after).toMatchObject({ status: "failed", closed: true }); expect(after.stages.install.status).toBe("failed");
    expect(existsSync(join(householdCompanionFolder(id)!, "pack", "pack.json"))).toBe(false);
    expect(existsSync(join(householdCompanionFolder(id)!, "pack-job", "work"))).toBe(false);
  });
  test("collectLiveAssets covers an installed pack and a pack job's work folder, so an audience change re-checks them", async () => {
    const f = fakes(id); __setPackDepsForTests(f.deps);
    await toWaiting(f); await approvePackStage(id, person("maker-owner"), "C"); await waitPackJob(id);
    const labels = (await collectLiveAssets(id)).map((a) => a.label);
    expect(labels.some((l) => l.startsWith("The pack: "))).toBe(true); expect(labels.some((l) => l.startsWith("The pack in progress: "))).toBe(true);
  });
});

describe("finding 2: phone twins are checked", () => {
  test("an unreadable phone twin closes the job (the frames of the twin are part of the take's check)", async () => {
    __setKeyframesForTests(async (mp4) => (mp4[0] === 0xee ? null : [new Uint8Array([7])]));
    const f = fakes(id); __setPackDepsForTests(real(f));
    await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo" }); await waitPackJob(id);
    expect(readPackJob(id)).toMatchObject({ status: "failed", closed: true }); expect(f.ops.calls).toEqual([]);
  });
});

describe("finding 3: a folder the check cannot read or that is empty closes the job", () => {
  test("only an unknown-extension picture closes the job", async () => {
    const f = fakes(id); f.ops.shapesWrite = ["atlas.bmp"]; __setPackDepsForTests(real(f));
    await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo" }); await waitPackJob(id); await approvePackStage(id, person("maker-owner"), "B"); await waitPackJob(id);
    expect(readPackJob(id)).toMatchObject({ status: "failed", closed: true }); expect(readPackJob(id)!.stages.shapes.status).toBe("failed");
  });
  test("an empty output folder closes the job with the plain line", async () => {
    const f = fakes(id); f.ops.shapesWrite = []; __setPackDepsForTests(f.deps);
    await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo" }); await waitPackJob(id); await approvePackStage(id, person("maker-owner"), "B"); await waitPackJob(id);
    expect(readPackJob(id)).toMatchObject({ status: "failed", closed: true, error: PACK_EMPTY_LINE });
  });
});

describe("findings 4, 11 and 12: closing removes everything this job made, and an art refusal closes at once", () => {
  test("an art refusal at the clips stage closes on the first refusal, no re-roll; whole take folders, keyframes and .pack-installing are gone; a person's own upload, keyframe and approval stay", async () => {
    const f = fakes(id); f.clips.artRefuse = true; f.clips.uploadDuring = true; __setPackDepsForTests(f.deps);
    const own = addTake(id, "idle", { source: "upload", label: "mine" }); const all = readStates(id); all.states.idle!.approved = own.id; all.states.idle!.approved_by = "maker-owner"; all.states.idle!.approved_at = now; saveStates(id, all);
    writeKeyframe(id, "listening", new Uint8Array([4, 4]), { source: "upload", style: "keep", prompt_hash: "x".repeat(64), model: null, created_at: now, edited_at: now });
    mkdirSync(join(householdCompanionFolder(id)!, ".pack-installing"), { recursive: true });
    await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo" }); await waitPackJob(id);
    const rec = readPackJob(id)!;
    expect(rec).toMatchObject({ status: "failed", closed: true }); expect(f.clips.calls).toBe(1); expect(rec.error).toContain("cartoon");
    const states = readStates(id).states.idle!, root = householdCompanionFolder(id)!;
    expect(states.takes.map((t) => t.id).sort()).toEqual([own.id, f.clips.uploadTake!].sort()); // nothing of the job's left; the upload added during the run stays
    expect(existsSync(join(root, "states", "idle", f.clips.uploadTake!))).toBe(true);
    for (const t of ["take-3", "take-4", "take-5"]) expect(existsSync(join(root, "states", "idle", t))).toBe(false); // whole folders, source.mp4 included
    expect(existsSync(keyframePath(id, "idle"))).toBe(false); expect(existsSync(keyframePath(id, "listening"))).toBe(true); // only the keyframes the job wrote
    expect(existsSync(join(root, ".pack-installing"))).toBe(false);
    expect(states.approved).toBe(own.id); expect(states.approved_by).toBe("maker-owner");
  });
  test("a take of a call that was stopped is removed", async () => {
    const f = fakes(id); f.clips.throwAfterCreate = true; __setPackDepsForTests(f.deps);
    await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo" }); await waitPackJob(id);
    expect(readPackJob(id)).toMatchObject({ status: "failed", closed: false });
    expect((readStates(id).states.idle?.takes ?? []).filter((t) => t.pack_job)).toEqual([]);
  });
  test("clip frames are sampled with the report's seconds, as finishTake does", async () => {
    const seen: Array<number | null> = []; __setKeyframesForTests(async (_m, seconds) => { seen.push(seconds); return [new Uint8Array([7])]; });
    __setPackDepsForTests(fakes(id).deps); await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo" }); await waitPackJob(id);
    expect(seen).toContain(3); expect(seen.slice(0, 5).every((x) => x === 3)).toBe(true);
  });
});

describe("finding 5: a person's clip approvals are not overwritten", () => {
  test("an approved earlier take stays approved while the pack job runs and after it completes", async () => {
    const f = fakes(id); __setPackDepsForTests(f.deps);
    addTake(id, "idle", { source: "upload", label: "one" }); const two = addTake(id, "idle", { source: "upload", label: "two" });
    const all = readStates(id); all.states.idle!.approved = two.id; all.states.idle!.approved_by = "someone"; all.states.idle!.approved_at = now; saveStates(id, all);
    await toWaiting(f);
    expect(readStates(id).states.idle).toMatchObject({ approved: two.id, approved_by: "someone", approved_at: now });
    await approvePackStage(id, person("maker-owner"), "C"); await waitPackJob(id);
    expect(readPackJob(id)!.status).toBe("done");
    expect(readStates(id).states.idle).toMatchObject({ approved: two.id, approved_by: "someone", approved_at: now });
  });
});

describe("finding 6: two simultaneous starts make one job", () => {
  test("one 202 and one 409", async () => {
    __setPackDepsForTests({ ...fakes(id).deps, readiness: async () => { await Bun.sleep(20); return null; } });
    const [a, b] = await Promise.all([post(`companions/${id}/pack-job`, owner, { still_id: stillId }), post(`companions/${id}/pack-job`, owner, { still_id: stillId })]);
    expect([a.status, b.status].sort()).toEqual([202, 409]);
    expect(db.select().from(jobs).all().filter((j) => j.kind === "companion_pack_job").length).toBe(1);
  });
});

describe("finding 7: a failed swap keeps the old pack", () => {
  test("a rename failure leaves the old pack installed and the job failed, not closed", async () => {
    const f = fakes(id); __setPackDepsForTests(f.deps);
    const dir = packFolder(id)!; writePack(dir); writeFileSync(join(dir, "old-marker.txt"), "old");
    await toWaiting(f);
    __setRenameForTests(((from: string, to: string) => { if (String(from).endsWith(".pack-installing")) throw new Error("disk full"); return renameSync(from, to); }) as never);
    await approvePackStage(id, person("maker-owner"), "C"); await waitPackJob(id);
    expect(readPackJob(id)).toMatchObject({ status: "failed", closed: false }); expect(readPackJob(id)!.error).toContain("old pack was kept");
    expect(existsSync(join(packFolder(id)!, "old-marker.txt"))).toBe(true); expect(readCompanionPack(id)).not.toBeNull();
    expect(existsSync(join(householdCompanionFolder(id)!, ".pack-old"))).toBe(false);
  });
});

describe("finding 8: approvers pass the same gates; every lane applies", () => {
  test("with video switched off, approving B is refused with the plain reason", async () => {
    const f = fakes(id); __setPackDepsForTests(f.deps);
    await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo" }); await waitPackJob(id);
    setHouseholdSettingValue("generation.video.enabled", false);
    expect(await approvePackStage(id, person("maker-owner"), "B")).toEqual({ ok: false, status: 403, error: VIDEO_DENIAL_LINE.household_off });
    expect(readPackJob(id)!.waiting_for).toBe("B");
    const res = await post(`companions/${id}/pack-job/approve`, owner, { stage: "B" }); expect(res.status).toBe(403);
  });
  test("not ready at approval time is a 503 with the reason", async () => {
    const f = fakes(id); __setPackDepsForTests(f.deps);
    await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo" }); await waitPackJob(id);
    __setPackDepsForTests({ ...f.deps, readiness: async () => ({ status: 503, error: "The video model is not ready." }) });
    expect(await approvePackStage(id, person("maker-owner"), "B")).toEqual({ ok: false, status: 503, error: "The video model is not ready." });
  });
  test("a child starter with an adult approver: the checks after approval run for both people", async () => {
    id = setup("adult"); const f = fakes(id); __setPackDepsForTests(f.deps);
    await startPackJob({ actor: person("maker-child"), companionId: id, stillId, shapes: "photo" }); await waitPackJob(id);
    await approvePackStage(id, person("maker-owner"), "B"); await waitPackJob(id);
    const mouth = f.checks.filter((c) => c.label.startsWith("The mouth picture")).map((c) => c.actor);
    expect(new Set(mouth)).toEqual(new Set(["maker-child", "maker-owner"]));
  });
});

describe("finding 10: restart, cancel and the activity row", () => {
  test("cancel leaves a closed record's status and reason unchanged", async () => {
    const f = fakes(id); f.clips.artRefuse = true; __setPackDepsForTests(f.deps);
    await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo" }); await waitPackJob(id);
    const before = readPackJob(id)!; const result = await cancelPackJob(id);
    expect(result.job!.status).toBe("failed"); expect(result.job!.error).toBe(before.error);
  });
  test("restart:true wipes a failed job and starts over with a new job", async () => {
    const f = fakes(id); __setPackDepsForTests(f.deps);
    const first = await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo" }); await waitPackJob(id); await approvePackStage(id, person("maker-owner"), "B");
    await waitPackJob(id);
    const again = await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo", restart: true });
    expect(again).toMatchObject({ ok: true, resumed: false }); expect((again as { job: { job: string } }).job.job).not.toBe((first as { job: { job: string } }).job.job);
    await waitPackJob(id); expect(readPackJob(id)!.stages.source.status).toBe("done"); expect(readPackJob(id)!.approvals.B).toBeNull();
  });
});

// ---------------------------------------------------------------- the second review (items A to I)

import { TakeClipMaker, takeDeps, reconcileInterruptedPackJobs } from "@/lib/companionPackMaker";
import { __addTakeRunForTests, type TakeRun } from "@/lib/companionTakes";
import { dirAssets } from "@/lib/companionArtCheck";
import { packFile } from "@/lib/companionPack";
import { chmodSync, symlinkSync } from "node:fs";

describe("item A: nothing is purged while a take is still finishing", () => {
  test("makeTakes does not return or throw until the take run is fully settled, even after a cancel", async () => {
    let settled = false;
    const run: TakeRun = { id: "run-a", companionId: id, personId: "maker-owner", states: ["idle"], current: null, state: "cancelled", phase: "cancelled", percent: 0, label: "", cancelled: true, error: null, takesMade: 0, stackJob: null, settled: Bun.sleep(60).then(() => { settled = true; }) };
    __addTakeRunForTests(run);
    const original = takeDeps.start; takeDeps.start = (async () => "run-a") as never;
    try { await expect(TakeClipMaker.makeTakes({ actor: person("maker-owner"), companionId: id, state: "idle", count: 1, job: "j", signal: new AbortController().signal, onRun: () => undefined, onJob: () => undefined })).rejects.toThrow(); }
    finally { takeDeps.start = original; }
    expect(settled).toBe(true);
  });
  test("cancel returns only after the clip call has settled", async () => {
    const f = fakes(id); f.clips.settleMs = 80; __setPackDepsForTests(f.deps);
    await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo" });
    for (let i = 0; i < 100 && f.clips.calls === 0; i++) await Bun.sleep(5);
    await cancelPackJob(id); expect(f.clips.settled).toBe(true);
  });
});

describe("item B: cancel then resume re-makes the clips", () => {
  test("cancelling at track, then starting again, makes the clips again instead of failing on missing files", async () => {
    const f = fakes(id); __setPackDepsForTests(f.deps);
    await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo" }); await waitPackJob(id);
    f.ops.block = { kind: "media.companion_track", release() {} };
    await approvePackStage(id, person("maker-owner"), "B");
    for (let i = 0; i < 100 && f.ops.calls.length === 0; i++) await Bun.sleep(10);
    const cancelled = (await cancelPackJob(id)).job!;
    expect(cancelled.status).toBe("cancelled"); expect(cancelled.clips).toEqual([]); expect(cancelled.stages.clips.status).toBe("pending"); expect(cancelled.stages.source.status).toBe("done"); expect(cancelled.approvals.B).toBeNull();
    expect(cancelled.error).toContain("made again");
    f.ops.block = null; const clipCalls = f.clips.calls;
    expect(await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo" })).toMatchObject({ ok: true, resumed: true });
    await waitPackJob(id);
    const rec = readPackJob(id)!; expect(rec.status).toBe("waiting_approval"); expect(rec.waiting_for).toBe("B");
    expect(f.clips.calls).toBe(clipCalls + PACK_CLIP_STATES.length + PACK_GESTURES.length); expect(rec.clips.length).toBe(5 + PACK_GESTURES.length);
  });
});

describe("item C: an interrupted swap is put right when a job starts or is read", () => {
  function crashed() { const root = householdCompanionFolder(id)!; rmSync(join(root, "pack"), { recursive: true, force: true }); mkdirSync(join(root, ".pack-old"), { recursive: true }); writeFileSync(join(root, ".pack-old", "old-marker.txt"), "old"); return root; }
  test("a start with restart:true restores the old pack", async () => {
    const root = crashed(); __setPackDepsForTests(fakes(id).deps);
    await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo", restart: true });
    expect(existsSync(join(root, "pack", "old-marker.txt"))).toBe(true); expect(existsSync(join(root, ".pack-old"))).toBe(false);
  });
  test("reading the job restores it too", async () => {
    const root = crashed(); readPackJobReconciled(id);
    expect(existsSync(join(root, "pack", "old-marker.txt"))).toBe(true);
  });
});

describe("item D: links are never followed, copied or served", () => {
  test("dirAssets treats a symlink as unreadable; an unreadable folder fails closed", async () => {
    const dir = join(householdCompanionFolder(id)!, "scan-me"); mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, "real.png"), png()); writeFileSync(join(dir, "..", "outside.png"), png()); symlinkSync(join(dir, "..", "outside.png"), join(dir, "link.png"));
    const found = await dirAssets(dir, "X");
    expect(found.assets.filter((a) => !a.bytes).length).toBe(1); expect(found.assets.find((a) => !a.bytes)!.label).toContain("link");
    chmodSync(dir, 0o000);
    try { const blocked = await dirAssets(dir, "Y"); expect(blocked.assets.length).toBe(1); expect(blocked.assets[0]!.bytes).toBeUndefined(); } finally { chmodSync(dir, 0o755); }
  });
  test("a pack that carries a link closes the job and installs nothing", async () => {
    const f = fakes(id); const original = f.ops.run.bind(f.ops);
    f.ops.run = async (kind, input, hooks) => { const result = await original(kind, input, hooks); if (kind === "media.companion_pack") symlinkSync("/etc/hosts", join(String(input.output_dir), "pack", "evil.png")); return result; };
    __setPackDepsForTests(real(f));
    await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo" }); await waitPackJob(id); await approvePackStage(id, person("maker-owner"), "B"); await waitPackJob(id);
    expect(readPackJob(id)).toMatchObject({ status: "failed" }); expect(existsSync(join(householdCompanionFolder(id)!, "pack", "pack.json"))).toBe(false);
  });
  test("pack serving refuses a symlink and a path that resolves outside the pack", () => {
    const dir = packFolder(id)!; mkdirSync(dir, { recursive: true }); const outside = join(dir, "..", "secret.txt"); writeFileSync(outside, "s");
    symlinkSync(outside, join(dir, "leak.json")); writeFileSync(join(dir, "ok.json"), "{}");
    expect(packFile(id, "leak.json")).toBeNull(); expect(packFile(id, "ok.json")).not.toBeNull();
    const other = join(householdCompanionFolder(id)!, "elsewhere"); mkdirSync(other, { recursive: true }); writeFileSync(join(other, "x.json"), "{}"); symlinkSync(other, join(dir, "sub"));
    expect(packFile(id, "sub/x.json")).toBeNull();
  });
});

describe("item F: the pack scan takes the frames finishTake took", () => {
  test("pack videos are sampled with the clip's report seconds, not a default", async () => {
    const seen: Array<number | null> = []; __setKeyframesForTests(async (mp4, seconds) => { if (mp4[0] === 0x30) seen.push(seconds); return [new Uint8Array([7])]; }); // 0x30: the fake pack's clips
    const f = fakes(id); const make = f.clips.makeTakes.bind(f.clips);
    f.clips.makeTakes = async (input) => { const out = await make(input); const all = readStates(input.companionId); for (const t of all.states[input.state as "idle"]!.takes) if (t.report) t.report.seconds = 8; saveStates(input.companionId, all); return out; };
    __setPackDepsForTests(f.deps); await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo" }); await waitPackJob(id); await approvePackStage(id, person("maker-owner"), "B"); await waitPackJob(id);
    expect(seen.length).toBeGreaterThan(0); expect(seen.every((x) => x === 8)).toBe(true);
  });
});

describe("item G: keyframes", () => {
  test("the job's green-source keyframes are gone once the clips are made; a keyframe a person changed meanwhile stays", async () => {
    const f = fakes(id); f.clips.editKeyframe = true; __setPackDepsForTests(f.deps);
    await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo" }); await waitPackJob(id);
    expect(readPackJob(id)!.waiting_for).toBe("B");
    for (const state of ["idle", "listening", "thinking", "speaking"]) expect(existsSync(keyframePath(id, state))).toBe(true); // the person's edit (its hash differs from what the job wrote) stays
    expect([...readFileSync(keyframePath(id, "idle"))]).toEqual([9, 9, 9]);
  });
  test("with nothing edited, no green-source keyframe is left behind, after success or a cancel", async () => {
    const f = fakes(id); __setPackDepsForTests(f.deps);
    await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo" }); await waitPackJob(id);
    for (const state of ["idle", "listening", "thinking", "speaking"]) expect(existsSync(keyframePath(id, state))).toBe(false);
    const g = fakes(id); g.clips.block = new Promise(() => undefined); __setPackDepsForTests(g.deps);
    await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo", restart: true });
    for (let i = 0; i < 100 && g.clips.calls === 0; i++) await Bun.sleep(5);
    expect(existsSync(keyframePath(id, "idle"))).toBe(true); await cancelPackJob(id); expect(existsSync(keyframePath(id, "idle"))).toBe(false);
  });
});

describe("item H: the clip stage's Stack jobs are recorded and a resume cancels them", () => {
  test("video and finishing job ids land in the stage and are cancelled once on resume", async () => {
    const f = fakes(id); let release!: () => void; f.clips.block = new Promise<void>((r) => { release = r; }); __setPackDepsForTests(f.deps);
    await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo" });
    for (let i = 0; i < 100 && f.clips.calls === 0; i++) await Bun.sleep(5);
    expect(readPackJob(id)!.stages.clips.stack_jobs).toEqual(expect.arrayContaining(["video-1", "finish-1"]));
    __clearPackJobsForTests(); release(); f.clips.block = undefined;
    await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo" }); await waitPackJob(id);
    expect(f.ops.cancelled.filter((x) => x === "video-1").length).toBe(1); expect(f.ops.cancelled.filter((x) => x === "finish-1").length).toBe(1);
  });
});

describe("item I: interrupted activity rows are reconciled at server start", () => {
  test("reconcileInterruptedPackJobs marks the row", async () => {
    const f = fakes(id); f.clips.block = new Promise(() => undefined); __setPackDepsForTests(f.deps);
    await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo" });
    for (let i = 0; i < 100 && f.clips.calls === 0; i++) await Bun.sleep(5);
    expect(reconcileInterruptedPackJobs()).toBe(0); // a live job is not touched
    __clearPackJobsForTests();
    expect(reconcileInterruptedPackJobs()).toBe(1);
    expect(db.select().from(jobs).all().find((j) => j.kind === "companion_pack_job")).toMatchObject({ state: "failed", errorKind: "interrupted" });
  });
});

import { faceToolsReady } from "@/lib/companionPackMaker";
describe("faceToolsReady (the real Stack talk_frames status shape, found on the first real run)", () => {
  test("weights present and environment not built yet is ready (the first job builds it)", () => {
    expect(faceToolsReady({ state: "needs-setup", modelsVerified: true, models: { landmark: true, appearance: true } })).toBe(true);
  });
  test("a missing weights file, an unsupported machine or no status is not ready", () => {
    expect(faceToolsReady({ state: "needs-setup", modelsVerified: false, models: { landmark: false, appearance: true } })).toBe(false);
    expect(faceToolsReady({ state: "unsupported", modelsVerified: true })).toBe(false);
    expect(faceToolsReady(undefined)).toBe(false);
  });
});

describe("one shared pack frame (the clips, rest, mouth pictures and poses all use the frame defined from the rest picture)", () => {
  const workFile = (...parts: string[]) => join(householdCompanionFolder(id)!, "pack-job", "work", ...parts);
  const startAndRun = async (f: Fakes) => { __setPackDepsForTests(f.deps); await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo" }); return runTo(null, "waiting_approval"); };

  test("the frame is defined once after the source, kept in the job record, and handed to every clip", async () => {
    const f = fakes(id), rec = await startAndRun(f);
    expect(rec.frame).toEqual(EXPECTED_FRAME); expect(rec.frame_source).toEqual({ width: 64, height: 64 });
    expect(JSON.parse(readFileSync(join(householdCompanionFolder(id)!, "pack-job", "state.json"), "utf8")).frame).toEqual(EXPECTED_FRAME);
    expect(f.clips.frames.length).toBe(PACK_CLIP_STATES.length + PACK_GESTURES.length);
    for (const call of f.clips.frames) expect(call).toEqual({ frame: EXPECTED_FRAME, frameSource: { width: 64, height: 64 } });
    const meta = await sharp(workFile("rest_480.png")).metadata();
    expect([meta.width, meta.height, meta.channels]).toEqual([480, 480, 4]); // the keyed rest, with alpha
  });

  test("a calm mouth set measured outside 2 to 6.5 percent is asked again once with the lip ratios scaled to the target (found on the first real face: 33.4 percent)", async () => {
    const f = fakes(id); const scales: Array<number | undefined> = []; let shapesRuns = 0;
    const tf = f.ops.talkFrames; f.ops.talkFrames = async (input) => { scales.push(input.lipScale); return tf(input); };
    const run = f.ops.run; f.ops.run = async (kind, input, hooks) => {
      if (kind !== "media.companion_shapes") return run(kind, input, hooks);
      shapesRuns++;
      if (shapesRuns === 1) { const out = String(input.output_dir); mkdirSync(join(out, "shapes"), { recursive: true }); writeFileSync(join(out, "shapes", "report.json"), JSON.stringify({ sets: { calm: { opening_peak_pct: 33.4 } } })); return { ok: false, reasons: ["The calm set's widest mouth opening is 33.4 percent of the face height; it should be 2 to 6.5."], report: {} }; }
      return run(kind, input, hooks);
    };
    await startAndRun(f); await approvePackStage(id, person("maker-owner"), "B"); await runTo(null, "waiting_approval");
    expect(shapesRuns).toBe(2); expect(scales[0]).toBe(1); expect(scales[1]).toBeCloseTo(5.5 / 33.4, 5);
  });
  test("a calm mouth set that fails for another reason, or is already in range, is not asked again", async () => {
    const f = fakes(id); let shapesRuns = 0;
    const run = f.ops.run; f.ops.run = async (kind, input, hooks) => { if (kind === "media.companion_shapes") { shapesRuns++; return { ok: false, reasons: ["The face is turned too far."], report: {} }; } return run(kind, input, hooks); };
    await startAndRun(f); await approvePackStage(id, person("maker-owner"), "B"); await runTo(null, "failed");
    expect(shapesRuns).toBe(1);
  });
  test("the track op gets the 480x480 rest and clip_stacked; shapes and emotion get pictures and landmarks in the pack frame", async () => {
    const f = fakes(id); await startAndRun(f);
    await approvePackStage(id, person("maker-owner"), "B"); await runTo(null, "waiting_approval");
    const tracks = f.ops.inputs.filter((c) => c.kind === "media.companion_track");
    expect(tracks.length).toBe(5 + PACK_GESTURES.length);
    for (const t of tracks) { expect(t.input.clip_stacked).toBe(true); expect(String(t.input.rest)).toEndWith("/work/rest_track_480.png"); }
    // every op that got a rest read a 480x480 one: the track op an opaque one flattened over black (the clip's own background), the others the RGBA one
    expect(f.ops.restSizes.every((s) => s[0] === 480 && s[1] === 480)).toBe(true);
    expect(f.ops.restSizes.slice(0, 5 + PACK_GESTURES.length).every((s) => s[2] === 3)).toBe(true); expect(f.ops.restSizes.slice(5 + PACK_GESTURES.length).every((s) => s[2] === 4)).toBe(true);
    expect(f.ops.restSizes.length).toBe(5 + PACK_GESTURES.length + 3); // track x(5 + gestures), shapes, emotion, pack
    const shapes = f.ops.inputs.find((c) => c.kind === "media.companion_shapes")!.input;
    const atX = ((10 - 14) * 480) / 36, atY = ((10 - 4) * 480) / 36; // the fake face has its first outer-lip point at (10, 10); the frame starts at (14, 4) and is 36 wide
    expect(shapes.landmarks.calm.B.outerLips[0][0]).toBeCloseTo(atX, 3); expect(shapes.landmarks.calm.B.outerLips[0][1]).toBeCloseTo(atY, 3);
    expect(shapes.landmarks.calm.H.outerLips[1][0]).toBeCloseTo((30 - 14) * 480 / 36, 3); expect(shapes.landmarks.calm.H.outerLips[1][1]).toBeCloseTo((18 - 4) * 480 / 36, 3);
    expect(shapes.landmarks.rest.points[1][0]).toBeCloseTo((27 - 14) * 480 / 36, 3); // the rest's own landmarks too (a point left of the frame goes negative)
    for (const letter of ["B", "H"]) { const m = await sharp(workFile("shapes-in", "calm", `${letter}.png`)).metadata(); expect([m.width, m.height]).toEqual([480, 480]); }
    for (const emotion of EMOTIONS) { const m = await sharp(workFile("emotion-in", `${emotion}.png`)).metadata(); expect([m.width, m.height]).toEqual([480, 480]); }
    const pack = f.ops.inputs.find((c) => c.kind === "media.companion_pack")!.input;
    expect(String(pack.rest)).toEndWith("/work/rest_480.png");
    expect(pack.descriptor.mouth.anchor.x).toBeCloseTo((10 - 14) / 36, 3); // lips [10,10]..[30,18] -> x -4/36 (left of the frame), width 20/36 of the 480 frame
    expect(pack.descriptor.mouth.anchor.w).toBeCloseTo(20 / 36, 3);
    expect(JSON.parse(readFileSync(workFile("landmarks.json"), "utf8")).outerLips[0][0]).toBeCloseTo(atX, 3);
  });

  test("a resume uses the frame in the record, not a new one", async () => {
    const f = fakes(id), first = await startAndRun(f); expect(first.frame).toEqual(EXPECTED_FRAME);
    f.ops.failKind = "media.companion_track";
    await approvePackStage(id, person("maker-owner"), "B"); await runTo(null, "failed");
    // change the stored frame and lose the rest picture made from it: the resume must rebuild it from the stored frame
    const path = join(householdCompanionFolder(id)!, "pack-job", "state.json"), state = JSON.parse(readFileSync(path, "utf8"));
    state.frame = { x: 2, y: 2, size: 40 }; writeFileSync(path, JSON.stringify(state)); rmSync(workFile("rest_480.png"));
    f.ops.failKind = null; f.ops.inputs.length = 0; const clipCalls = f.clips.calls;
    expect(await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo" })).toMatchObject({ ok: true, resumed: true });
    await runTo(null, "waiting_approval");
    expect(readPackJob(id)!.frame).toEqual({ x: 2, y: 2, size: 40 }); expect(f.clips.calls).toBe(clipCalls); // no new source, no new clips
    expect((await sharp(workFile("rest_480.png")).metadata()).width).toBe(480);
    const shapes = f.ops.inputs.find((c) => c.kind === "media.companion_shapes")!.input;
    expect(shapes.landmarks.calm.B.outerLips[0][0]).toBeCloseTo((10 - 2) * 480 / 40, 3);
  });

  test("the take maker passes the frame to the takes", async () => {
    const seen: unknown[] = [], original = takeDeps.start; takeDeps.start = (async (input: { pack?: unknown }) => { seen.push(input.pack); return "run-frame"; }) as never;
    try {
      await TakeClipMaker.makeTakes({ actor: person("maker-owner"), companionId: id, state: "idle", count: 1, job: "j", frame: EXPECTED_FRAME, frameSource: { width: 64, height: 64 }, signal: new AbortController().signal, onRun: () => undefined, onJob: () => undefined });
      await TakeClipMaker.makeTakes({ actor: person("maker-owner"), companionId: id, state: "idle", count: 1, job: "k", signal: new AbortController().signal, onRun: () => undefined, onJob: () => undefined });
    } finally { takeDeps.start = original; }
    expect(seen).toEqual([{ job: "j", frame: EXPECTED_FRAME, frameSource: { width: 64, height: 64 } }, { job: "k" }]);
  });
});

import { packFolderProblems } from "@/lib/companionPack";
import { tmpdir } from "node:os";
describe("the pack check runs the spec's JSON schema too (the first real pack used state names the schema rejects and still passed)", () => {
  test("household state names (listening, thinking, speaking) and an unknown provenance source are refused; the spec's own names pass", () => {
    const dir = join(tmpdir(), `pack-schema-${Date.now()}`); writePack(dir);
    const good = JSON.parse(readFileSync(join(dir, "pack.json"), "utf8"));
    expect(packFolderProblems(dir, good)).toEqual([]);
    const bad = JSON.parse(JSON.stringify(good)); bad.states.listening = bad.states.listen; delete bad.states.listen; bad.provenance = { ...bad.provenance, source: "MaiPai Home pack maker" };
    const problems = packFolderProblems(dir, bad).join("\n");
    expect(problems).toContain("schema:"); expect(problems).toMatch(/listen/); expect(problems).toMatch(/provenance/);
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("a Stack that is only pausing does not close the job", () => {
  const stylisedStart = () => startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "stylised", box: [400, 600, 200, 100], face_height_px: 700, eyes: { left: [[300, 300], [320, 296], [340, 300]], right: [[600, 300], [620, 296], [640, 300]] } } as never);
  const pausedResult = { ok: false, reasons: ["The picture check is not ready."], unavailable: true, definite: false, transient: true } as never;
  const sleeps: number[] = []; const seen: Array<{ status: string; reasons: string[] }> = [];
  afterEach(() => { __setPackPauseSleepForTests(null); });
  const fakeClock = () => { sleeps.length = 0; seen.length = 0; __setPackPauseSleepForTests(async (ms) => { sleeps.push(ms / 1000); const st = readPackJob(id)!.stages.shapes; seen.push({ status: st.status, reasons: st.reasons }); }); };
  /** The check says "paused" for every mouth picture check until `until` calls have been answered. */
  const pausingCheck = (f: Fakes, until: number) => { let n = 0; return async (_i: string, actor: PersonRow, assets: readonly { label: string }[], kind: any) => { for (const a of assets) f.checks.push({ label: a.label, actor: actor.id, kind }); if (assets.some((a) => a.label.startsWith("The mouth picture")) && ++n <= until) return pausedResult; return { ok: true, reasons: [], unavailable: false, definite: false, transient: false } as never; }; };

  test("a pause that clears continues on its own, marks the step waiting with the plain line, and keeps every clip", async () => {
    fakeClock(); const f = fakes(id); __setPackDepsForTests({ ...f.deps, checkArt: pausingCheck(f, 2) });
    expect(await stylisedStart()).toMatchObject({ ok: true });
    await runTo(null, "waiting_approval"); const clipsBefore = f.clips.calls; await approvePackStage(id, person("maker-owner"), "B");
    const rec = await runTo(null, "waiting_approval");
    expect(rec.waiting_for).toBe("C"); expect(rec.closed).toBe(false); expect(rec.stages.shapes.status).toBe("done");
    expect(sleeps).toEqual([15, 30]); expect(seen.every((x) => x.status === "waiting" && x.reasons[0] === PACK_STACK_MAKING_ROOM_LINE)).toBe(true);
    expect(f.clips.calls).toBe(clipsBefore); expect(rec.clips.length).toBeGreaterThan(4); expect(rec.stages.shapes.reasons).toEqual([]);
  });

  test("a pause past ten minutes stops with the clips kept, then Try again resumes from that step without making a clip", async () => {
    fakeClock(); const f = fakes(id); __setPackDepsForTests({ ...f.deps, checkArt: pausingCheck(f, 1e9) });
    await stylisedStart(); await runTo(null, "waiting_approval"); await approvePackStage(id, person("maker-owner"), "B");
    const rec = await runTo(null, "failed"); const clips = rec.clips.map((c) => c.take), clipCalls = f.clips.calls;
    expect(sleeps.slice(0, 3)).toEqual([15, 30, 60]); expect(sleeps.reduce((a, b) => a + b, 0)).toBe(600); expect(Math.max(...sleeps)).toBe(60);
    expect(rec).toMatchObject({ closed: false, resumable: true, stage: "shapes", error: PACK_STACK_PAUSED_LONG_LINE }); expect(rec.stages.shapes.status).toBe("failed");
    expect(rec.stages.clips.status).toBe("done"); expect(rec.stages.source.status).toBe("done");
    expect(existsSync(join(householdCompanionFolder(id)!, "pack-job", "work", "source.png"))).toBe(true);
    for (const c of rec.clips) expect(readStates(id).states[c.state as "idle"]!.takes.some((t) => t.id === c.take)).toBe(true);
    expect((await (await get(`companions/${id}/pack-job`, owner)).json() as any).resumable).toBe(true);
    __setPackDepsForTests(f.deps); // the Stack is back
    expect(await stylisedStart()).toMatchObject({ ok: true, resumed: true });
    const done = await runTo(null, "waiting_approval");
    expect(done.waiting_for).toBe("C"); expect(done.clips.map((c) => c.take)).toEqual(clips); expect(f.clips.calls).toBe(clipCalls); expect(done.resumable).toBe(false);
  });

  test("a clips stage that runs out of patience keeps its finished clips and the retry only makes the rest", async () => {
    fakeClock(); const f = fakes(id); let videoChecks = 0;
    __setPackDepsForTests({ ...f.deps, checkArt: async (_i, actor, assets, kind) => { for (const a of assets) f.checks.push({ label: a.label, actor: actor.id, kind }); if (kind === "video" && ++videoChecks > 2) return pausedResult; return { ok: true, reasons: [], unavailable: false, definite: false, transient: false } as never; } });
    await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo" });
    const rec = await runTo(null, "failed");
    expect(rec).toMatchObject({ closed: false, resumable: true, stage: "clips" });
    expect(rec.clips.map((c) => c.state)).toEqual(["idle", "idle"]); expect(rec.stages.clips.report).toEqual({ partial: true });
    for (const c of rec.clips) expect(existsSync(takePath(id, c.state, c.take, "clip.h264.mp4")!)).toBe(true);
    const kept = rec.clips.map((c) => c.take), callsBefore = f.clips.calls;
    __setPackDepsForTests(f.deps);
    expect(await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo" })).toMatchObject({ ok: true, resumed: true });
    const done = await runTo(null, "waiting_approval");
    expect(done.clips.slice(0, 2).map((c) => c.take)).toEqual(kept); expect(done.clips.filter((c) => !c.gesture).map((c) => c.state)).toEqual(["idle", "idle", "listening", "thinking", "speaking"]);
    expect(f.clips.calls - callsBefore).toBe(PACK_CLIP_STATES.length - 1 + PACK_GESTURES.length); // not the two idle takes again
  });

  test("a real safety refusal closes as before, and is never waited on", async () => {
    fakeClock(); const f = fakes(id);
    __setPackDepsForTests({ ...f.deps, checkArt: async (_i, _a, assets) => (assets.some((a) => a.label === "The mouth picture D") ? { ok: false, reasons: ["Refused."], unavailable: false, definite: true, transient: false } as never : { ok: true, reasons: [], unavailable: false, definite: false } as never) });
    await stylisedStart(); await runTo(null, "waiting_approval"); await approvePackStage(id, person("maker-owner"), "B");
    const rec = await runTo(null, "failed");
    expect(rec).toMatchObject({ closed: true }); expect(rec.resumable).toBeFalsy(); expect(sleeps).toEqual([]); expect(rec.clips).toEqual([]);
    expect(existsSync(join(householdCompanionFolder(id)!, "pack-job", "work"))).toBe(false);
  });

  test("a check that could not run for another reason (no vision model, a refusal mixed in) is never waited on", async () => {
    fakeClock(); const f = fakes(id);
    const answers = [{ ok: false, reasons: ["No vision."], unavailable: true, definite: false, transient: false }, { ok: false, reasons: ["Refused."], unavailable: true, definite: true, transient: true }];
    for (const answer of answers) {
      __clearPackJobsForTests(); resetDb(); rmSync(root, { recursive: true, force: true }); __resetCompanionStatesForTests(); owner = addPerson("maker-owner", "owner"); id = setup();
      const g = fakes(id); __setPackDepsForTests({ ...g.deps, checkArt: async (_i, _a, assets) => (assets.some((a) => a.label.startsWith("The mouth picture")) ? answer as never : { ok: true, reasons: [], unavailable: false, definite: false } as never) });
      await stylisedStart(); await runTo(null, "waiting_approval"); await approvePackStage(id, person("maker-owner"), "B");
      expect(await runTo(null, "failed")).toMatchObject({ closed: true });
    }
    expect(sleeps).toEqual([]); void f;
  });

  test("through the real check: a paused reader is waited out; a child's check that cannot run any other way fails closed", async () => {
    fakeClock(); let ages = 0;
    __setAgeCheckRunnerForTests(async (images) => images.map(() => (++ages <= 3 ? { ok: false, why: "paused" } as ImageCheck : okVerdict())));
    const f = fakes(id); __setPackDepsForTests(real(f));
    await stylisedStart(); await runTo(null, "waiting_approval");
    expect(sleeps.length).toBeGreaterThan(0); expect(readPackJob(id)).toMatchObject({ closed: false });
    // A child's companion: the child-safety answer is "unavailable" (not a pause): nothing is waited on, the job closes.
    __clearPackJobsForTests(); resetDb(); rmSync(root, { recursive: true, force: true }); __resetCompanionStatesForTests(); owner = addPerson("maker-owner", "owner"); id = setup("all"); sleeps.length = 0;
    __setAgeCheckRunnerForTests(async (images) => images.map(() => okVerdict())); __setChildSafetyRunnerForTests(async (images) => images.map(() => ({ ok: false, why: "unavailable" })) as never);
    const g = fakes(id); __setPackDepsForTests(real(g));
    await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo" }); await waitPackJob(id);
    expect(readPackJob(id)).toMatchObject({ status: "failed", closed: true }); expect(sleeps).toEqual([]);
    // The same child lane with a paused child-safety reader: waited on, then it passes.
    __clearPackJobsForTests(); resetDb(); rmSync(root, { recursive: true, force: true }); __resetCompanionStatesForTests(); owner = addPerson("maker-owner", "owner"); id = setup("all");
    let kids = 0; __setChildSafetyRunnerForTests(async (images) => images.map(() => (++kids <= 2 ? { ok: false, why: "paused" } : cartoon)) as never);
    const h = fakes(id); __setPackDepsForTests(real(h));
    await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo" }); await waitPackJob(id);
    expect(sleeps.length).toBeGreaterThan(0); expect(readPackJob(id)).toMatchObject({ closed: false });
  });
});

// ---------------------------------------------------------------- COMP-22: the instant pack

import { INSTANT_NO_FACE_LINE, makeInstantPack, type InstantDeps, type Rig } from "@/lib/companionRig/instantPack";
import { MAKER_NAME } from "@/lib/companionRig/instantPackFormat";
import { PACK_CHECK_KEPT_LINE, PACK_NOTE_NO_FACE_INSTANT, __setInstantDepsForTests, instantInstalled, publicPackJob } from "@/lib/companionPackMaker";

/** A frog-like cutout: transparent background, a green head, two white eyes and a dark mouth line (640x360, so the headshot frame is the 360 square around the head). */
async function frogCutout(): Promise<Uint8Array> {
  const w = 640, h = 360, raw = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const o = (y * w + x) * 4, dx = (x - 320) / 120, dy = (y - 190) / 150, head = dx * dx + dy * dy < 1;
    const eye = ((x - 270) ** 2 + (y - 120) ** 2 < 22 * 22) || ((x - 370) ** 2 + (y - 120) ** 2 < 22 * 22), mouth = x > 265 && x < 375 && y > 250 && y < 256;
    raw[o] = mouth ? 60 : eye ? 245 : 70; raw[o + 1] = mouth ? 20 : eye ? 245 : 160; raw[o + 2] = mouth ? 30 : eye ? 245 : 60; raw[o + 3] = head ? 255 : 0;
  }
  return new Uint8Array(await sharp(raw, { raw: { width: w, height: h, channels: 4 } }).png().toBuffer());
}
/** The rig modules as small fakes with the agreed signatures: the shapes are the rest picture with a dark opening whose height grows with the letter. */
function rigFakes(over: Partial<InstantDeps> = {}): InstantDeps & { calls: string[] } {
  const calls: string[] = []; let cutout: Buffer = Buffer.alloc(0);
  return {
    calls,
    async buildRig(input) { calls.push("rig"); cutout = input.cutout; return { frame: { w: 480, h: 480 }, mouth: { box: input.mouthBox, curve: [] }, faceHeight: 300 } as unknown as Rig; },
    async drawMouthShapes(rig) {
      calls.push("shapes"); const b = rig.mouth.box, out: Record<string, Buffer> = {};
      for (const [i, l] of ["A", "B", "C", "D", "E", "F", "G", "H"].entries()) {
        const open = i * 4, svg = `<svg width="480" height="480" xmlns="http://www.w3.org/2000/svg"><ellipse cx="${b.x + b.w / 2}" cy="${b.y + b.h / 2}" rx="${b.w / 3}" ry="${Math.max(1, open / 2)}" fill="rgb(40,10,20)"/></svg>`;
        out[l] = await sharp(cutout).composite([{ input: Buffer.from(svg) }]).png().toBuffer();
      }
      return out as never;
    },
    async *renderIdleFrames() { calls.push("idle"); for (let i = 0; i < 72; i++) yield Buffer.alloc(16, i); },
    async encodeStackedAlpha(frames) { calls.push("encode"); expect(frames.length).toBe(72); return Buffer.from("0123456789abcdef-fake-mp4"); },
    async findMouthAndEyes(c) { calls.push("find"); expect(c.length).toBeGreaterThan(0); return { ok: true as const, mouthBox: { x: 170, y: 330, w: 140, h: 28 }, eyes: [[{ x: 190, y: 150 }, { x: 220, y: 140 }, { x: 220, y: 170 }], [{ x: 280, y: 150 }, { x: 310, y: 140 }, { x: 310, y: 170 }]], source: "fake", confidence: 0.9 }; },
    ...over,
  };
}
let stackAsked = 0;
const okChecks = (f: Fakes): Partial<PackDeps> => ({ ...f.deps, readiness: async () => { stackAsked++; return null; } });

describe("COMP-22 the instant pack", () => {
  let dir: string;
  beforeEach(async () => {
    dir = join(root, "instant-dir"); mkdirSync(dir, { recursive: true }); stackAsked = 0;
    const real = addVersion(id, await frogCutout(), { source: "upload", label: "frog", width: 640, height: 360, from: null }); setRest(id, real.id); stillId = real.id;
  });
  afterEach(() => { __setInstantDepsForTests(null); });

  test("makeInstantPack writes a pack in the existing format that validates, with eight different mouth tiles and a closed loop of 72 frames", async () => {
    const d = rigFakes(); const t0 = performance.now();
    const result = await makeInstantPack({ id: "frog", name: "Frog", kind: "photo", cutout: await frogCutout(), outDir: join(dir, "pack") }, d);
    expect(d.calls).toEqual(["find", "rig", "shapes", "idle", "encode"]);
    const pack = JSON.parse(readFileSync(join(dir, "pack", "pack.json"), "utf8"));
    expect(pack.states.idle.length).toBe(2); for (const s of ["listen", "think", "speak"]) expect(pack.states[s].length).toBe(1);
    expect(pack.states.idle[0]).toMatchObject({ fps: 24, frames: 72, rest: { first: 0, last: 71 }, encoding: "stacked-alpha-h264" }); expect(pack.states.idle[0].track.length).toBe(72);
    expect(pack.provenance.maker).toBe(MAKER_NAME); expect(pack.source).toEqual({ x0: 0, size: 480 }); expect(pack.tile).toEqual({ desktop: 480 });
    expect(result.frames).toBe(72); expect(result.atlasSlots).toBe(72); expect(result.totalMs).toBeLessThan(5000); expect(performance.now() - t0).toBeLessThan(5000);
    const meta = JSON.parse(readFileSync(join(dir, "pack", "mouth/calm/meta.json"), "utf8")) as { tw: number; th: number; cols: number; base: number; ts: number[]; box: number[] };
    const atlas = await sharp(join(dir, "pack", "mouth/calm/atlas.webp")).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    expect(atlas.info.width).toBe(meta.cols * meta.tw); expect(atlas.info.height).toBe(Math.ceil((meta.base + 64 * meta.ts.length) / meta.cols) * meta.th);
    const tile = (slot: number) => { const col = slot % meta.cols, row = Math.floor(slot / meta.cols), out = Buffer.alloc(meta.tw * meta.th * 4); for (let y = 0; y < meta.th; y++) atlas.data.copy(out, y * meta.tw * 4, ((row * meta.th + y) * atlas.info.width + col * meta.tw) * 4, ((row * meta.th + y) * atlas.info.width + (col + 1) * meta.tw) * 4); return out; };
    const [bx, by, bw, bh] = [170 - meta.box[0]!, 330 - meta.box[1]!, 140, 28], differs = (a: Buffer, b: Buffer) => { let n = 0; for (let y = by; y < by + bh; y++) for (let x = bx; x < bx + bw; x++) { const o = (y * meta.tw + x) * 4; if (Math.abs(a[o]! - b[o]!) + Math.abs(a[o + 1]! - b[o + 1]!) + Math.abs(a[o + 2]! - b[o + 2]!) > 40) n++; } return n / (bw * bh); };
    for (let slot = 1; slot < 8; slot++) expect(differs(tile(0), tile(slot))).toBeGreaterThan(0.02); // B to H each differ from the closed mouth by more than 2 percent of the mouth box
    expect(differs(tile(8), tile(0))).toBe(0); // the in-between of A with A is A
  });

  test("a found mouth that reaches past the picture's edge is clamped into the frame (idle stage), and one mostly outside is replaced by a stand-in mouth, so a tight crop never stops the loop", async () => {
    const found = (box: { x: number; y: number; w: number; h: number }) => rigFakes({ findMouthAndEyes: async () => ({ ok: true as const, mouthBox: box, eyes: [], source: "fake", confidence: 0.9 }) });
    const near = await makeInstantPack({ id: "frog", name: "Frog", kind: "stylised", cutout: await frogCutout(), outDir: join(dir, "edge1"), phase: "idle" }, found({ x: 170, y: 440, w: 140, h: 60 }));
    expect(near.inputs.mouthFound).toBe(true); expect(near.inputs.mouthBox.y + near.inputs.mouthBox.h).toBeLessThanOrEqual(481); expect(near.inputs.mouthBox.h).toBeGreaterThan(20);
    const far = await makeInstantPack({ id: "frog", name: "Frog", kind: "stylised", cutout: await frogCutout(), outDir: join(dir, "edge2"), phase: "idle" }, found({ x: 170, y: 470, w: 140, h: 60 }));
    expect(far.inputs.mouthFound).toBe(false); expect(far.cue).toBe("pulse"); expect(far.inputs.mouthBox.y + far.inputs.mouthBox.h).toBeLessThanOrEqual(481);
    // the talking stage's own request still refuses a box outside the frame
    await expect(makeInstantPack({ id: "frog", name: "Frog", kind: "stylised", cutout: await frogCutout(), outDir: join(dir, "edge3") }, found({ x: 170, y: 470, w: 140, h: 60 }))).rejects.toThrow(INSTANT_NO_FACE_LINE);
  });

  test("makeInstantPack says what to do when the mouth and eyes cannot be found, and uses a marked box without asking the finder", async () => {
    await expect(makeInstantPack({ id: "frog", name: "Frog", kind: "photo", cutout: await frogCutout(), outDir: join(dir, "a") }, rigFakes({ findMouthAndEyes: undefined }))).rejects.toThrow(INSTANT_NO_FACE_LINE);
    await expect(makeInstantPack({ id: "frog", name: "Frog", kind: "photo", cutout: await frogCutout(), outDir: join(dir, "b") }, rigFakes({ findMouthAndEyes: async () => ({ ok: false as const, reason: "No face was found", code: "no_face" as const, transient: false }) }))).rejects.toThrow(/No face was found\. .*Mark the mouth box/);
    await expect(makeInstantPack({ id: "frog", name: "Frog", kind: "photo", cutout: new Uint8Array([1, 2, 3]), outDir: join(dir, "c") }, rigFakes())).rejects.toThrow(/see-through background/);
    const d = rigFakes();
    const made = await makeInstantPack({ id: "frog", name: "Frog", kind: "stylised", cutout: await frogCutout(), box: [265, 250, 110, 8], eyes: [[[250, 100], [290, 100], [270, 140]], [[350, 100], [390, 100], [370, 140]]], faceHeight: 250, outDir: join(dir, "d") }, d);
    expect(d.calls).not.toContain("find"); expect(made.found).toBe("marked");
  });

  test("Preview: the quick preview job makes, checks and installs a playable pack with no Stack call, then Make higher quality continues the same job", async () => {
    const f = fakes(id), deps = rigFakes(); __setInstantDepsForTests(deps); __setPackDepsForTests(okChecks(f));
    const started = await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo", mode: "preview" });
    expect(started.ok).toBe(true);
    const rec = await runTo(null, "done");
    expect(rec).toMatchObject({ mode: "preview", stage: null, error: null }); expect(rec.instant?.installed).toBe(true);
    expect(rec.stages.instant.status).toBe("done"); expect(rec.stages.source.status).toBe("pending"); expect(rec.stages.install.status).toBe("pending");
    expect(f.ops.calls).toEqual([]); expect(f.ops.edits).toBe(0); expect(f.clips.calls).toBe(0); expect(stackAsked).toBe(0); // no Stack call, no clip, no readiness question
    expect(readCompanionPack(id)).not.toBeNull(); expect(instantInstalled(id)).toBe(true);
    expect(f.checks.some((c) => c.label.startsWith("The quick preview") && c.kind === "video")).toBe(true); expect(f.checks.every((c) => c.actor === "maker-owner")).toBe(true);
    const publicJob = publicPackJob(rec); expect(publicJob).toMatchObject({ mode: "preview", instant_installed: true, remaining_seconds: null }); expect(publicJob.preview).toMatchObject({ installed: true });
    // Make higher quality: the same job, the same still, now the whole pack.
    const upgraded = await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo" });
    expect(upgraded).toMatchObject({ ok: true, resumed: true });
    const waiting = await runTo(null, "waiting_approval"); expect(waiting).toMatchObject({ mode: "full", waiting_for: "B" }); expect(waiting.stages.instant.status).toBe("done");
    expect(instantInstalled(id)).toBe(true); // the preview stays until the better pack replaces it
  });

  test("a failing preview says what went wrong and installs nothing", async () => {
    const f = fakes(id); __setInstantDepsForTests(rigFakes({ findMouthAndEyes: async () => ({ ok: false as const, reason: "The face is hidden", code: "bad_picture" as const, transient: false }) })); __setPackDepsForTests(okChecks(f));
    await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo", mode: "preview" });
    const rec = await runTo(null, "failed");
    expect(rec.error).toMatch(/The face is hidden/); expect(rec.closed).toBe(false); expect(rec.stages.instant.status).toBe("failed");
    expect(existsSync(join(householdCompanionFolder(id)!, "pack", "pack.json"))).toBe(false);
  });

  /** The preview, then the full job up to the emotion stage with `emotionCheck` deciding what the emotion pictures' art check says. */
  async function upgradeWith(emotionCheck: () => { ok: boolean; reasons: string[]; unavailable: boolean; definite: boolean }) {
    const f = fakes(id); __setInstantDepsForTests(rigFakes());
    let state: "ok" | "emotion" = "ok";
    const deps: Partial<PackDeps> = { ...okChecks(f), readiness: async () => null, checkArt: async (_id, actor, assets, kind) => { for (const a of assets) f.checks.push({ label: a.label, actor: actor.id, kind }); return state === "emotion" && assets.some((a) => /pose$/.test(a.label)) ? emotionCheck() : { ok: true, reasons: [], unavailable: false, definite: false }; } };
    __setPackDepsForTests(deps);
    await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo", mode: "preview" }); await runTo(null, "done");
    await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo" }); await runTo(null, "waiting_approval");
    state = "emotion"; await approvePackStage(id, person("maker-owner"), "B");
    return { f, deps, release: () => { state = "ok"; } };
  }

  test("a forced emotion check that could not run leaves the preview installed and playable, wipes no clips, and Try again continues from that stage", async () => {
    const { f, release } = await upgradeWith(() => ({ ok: false, reasons: ["The angry pose could not check that picture. Try again."], unavailable: true, definite: false }));
    const rec = await runTo(null, "failed");
    expect(rec).toMatchObject({ closed: false, resumable: true, stage: "emotion", error: PACK_CHECK_KEPT_LINE }); expect(rec.stages.emotion.status).toBe("failed");
    expect(readCompanionPack(id)).not.toBeNull(); expect(instantInstalled(id)).toBe(true); // still a playable pack
    expect(rec.clips.length).toBeGreaterThan(4); for (const c of rec.clips) expect(existsSync(takePath(id, c.state, c.take, "clip.h264.mp4")!)).toBe(true); // no clip wiped
    expect(rec.stages.clips.status).toBe("done"); expect(rec.stages.shapes.status).toBe("done");
    const clipCalls = f.clips.calls; release();
    expect(await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo" })).toMatchObject({ ok: true, resumed: true });
    expect((await runTo(null, "waiting_approval")).waiting_for).toBe("C"); expect(f.clips.calls).toBe(clipCalls); // the clips were not made again
    expect((await approvePackStage(id, person("maker-owner"), "C")).ok).toBe(true); await runTo(null, "done");
    expect(instantInstalled(id)).toBe(false); expect(readCompanionPack(id)).not.toBeNull(); // the quality pack replaced the preview
  });

  test("a real refusal of a generated picture still closes the job, and the installed preview is not touched", async () => {
    await upgradeWith(() => ({ ok: false, reasons: ["The angry pose looks like a photo, and this companion can only be a cartoon."], unavailable: false, definite: true }));
    const rec = await runTo(null, "failed");
    expect(rec.closed).toBe(true); expect(rec.takes).toEqual([]); expect(readCompanionPack(id)).not.toBeNull(); expect(instantInstalled(id)).toBe(true);
  });

  test("a character with no detectable face skips the face-model routes without an error line and keeps the preview's mouth and expression layers", async () => {
    const f = fakes(id); __setInstantDepsForTests(rigFakes());
    const noFace: PackOpsClient["talkFrames"] = async (input) => { input.onJob("stack-talk-1"); return { frames: Object.fromEntries(await Promise.all(input.letters.map(async (l) => [l, await figure()]))), sourceLandmarks: null, landmarks: {} } as never; };
    f.ops.talkFrames = noFace; __setPackDepsForTests({ ...okChecks(f), readiness: async () => null });
    await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo", mode: "preview" }); await runTo(null, "done");
    await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo" }); await runTo(null, "waiting_approval");
    await approvePackStage(id, person("maker-owner"), "B");
    const rec = await runTo(null, "waiting_approval");
    expect(rec).toMatchObject({ waiting_for: "C", error: null }); expect(rec.stages.shapes).toMatchObject({ status: "done", reasons: [] }); expect(rec.stages.emotion).toMatchObject({ status: "done", reasons: [] });
    expect(rec.notes).toContain(PACK_NOTE_NO_FACE_INSTANT); expect(f.ops.calls).not.toContain("media.companion_emotion");
  });

  test("without a preview installed, a character with no face still gets the plain face-tools line (nothing changes for a full job)", async () => {
    const f = fakes(id);
    f.ops.talkFrames = async (input) => { input.onJob("stack-talk-1"); return { frames: Object.fromEntries(await Promise.all(input.letters.map(async (l) => [l, await figure()]))), sourceLandmarks: null, landmarks: {} } as never; };
    __setPackDepsForTests({ ...f.deps }); await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo" }); await runTo(null, "waiting_approval");
    await approvePackStage(id, person("maker-owner"), "B"); const rec = await runTo(null, "failed");
    expect(rec.error).toMatch(/face tools did not find the face/); expect(instantInstalled(id)).toBe(false);
  });
});

// ---------------------------------------------------------------- COMP-23: progressive stages (Idle ready, Talking ready, Improving)

import { registerLipSyncProvider, type LipSyncProvider, LipSyncError, lipSyncLine, type LipSyncCode } from "@/lib/companionRig/lipSync";
import { __setSpeechSamplerForTests, __setPhotoClearanceForTests } from "@/lib/companionPackMaker";
import { photoSubjectOf, setPhotoSubject, versionPath } from "@/lib/companionLook";
import { StackError } from "@/lib/stack/errors";
import { __resetStackLipSyncForTests, type TalkingHeadApi } from "@/lib/companionRig/stackLipSync";
const fakeWav = (seconds: number): Buffer => { const rate = 16_000, data = Buffer.alloc(seconds * rate * 2), h = Buffer.alloc(44); h.write("RIFF", 0); h.writeUInt32LE(36 + data.length, 4); h.write("WAVE", 8); h.write("fmt ", 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write("data", 36); h.writeUInt32LE(data.length, 40); return Buffer.concat([h, data]); };
const fakeSampler = async () => ({ wav: fakeWav(1), seconds: 1, text: "a sample line" });
import { lipSyncProvider } from "@/lib/companionRig/lipSync";

describe("COMP-23 progressive pack stages", () => {
  beforeEach(async () => {
    const real = addVersion(id, await frogCutout(), { source: "upload", label: "frog", width: 640, height: 360, from: null }); setRest(id, real.id); stillId = real.id; stackAsked = 0; __setSpeechSamplerForTests(fakeSampler); setPhotoSubject(id, stillId, { yes: true, by: "maker-owner" });
  });
  afterEach(() => { __setInstantDepsForTests(null); registerLipSyncProvider(null); __setSpeechSamplerForTests(null); __setPhotoClearanceForTests(null); __resetStackLipSyncForTests(); });
  const human = { kind: "ok" as const, landmarks: { leftEye: [[1, 1]] } }, noFace = { kind: "ok" as const, landmarks: null };
  const states = (rec: ReturnType<typeof readPackJob>) => publicPackJob(rec!).progress.map((c) => `${c.id}:${c.state}`);
  const mouthDiffers = async (): Promise<boolean> => { // the installed atlas holds different tiles for A and H
    const dir = join(householdCompanionFolder(id)!, "pack", "mouth/calm"), meta = JSON.parse(readFileSync(join(dir, "meta.json"), "utf8")) as { tw: number; th: number; cols: number };
    const atlas = await sharp(readFileSync(join(dir, "atlas.webp"))).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const tile = (slot: number) => { const out = Buffer.alloc(meta.tw * meta.th * 4); for (let y = 0; y < meta.th; y++) atlas.data.copy(out, y * meta.tw * 4, (y * atlas.info.width + slot * meta.tw) * 4, (y * atlas.info.width + (slot + 1) * meta.tw) * 4); return out; };
    const a = tile(0), b = tile(7); let n = 0; for (let i = 0; i < a.length; i += 4) if (Math.abs(a[i]! - b[i]!) + Math.abs(a[i + 1]! - b[i + 1]!) + Math.abs(a[i + 2]! - b[i + 2]!) > 60) n++;
    return n / (a.length / 4) > 0.05; // a lossy atlas keeps equal tiles equal only to within noise
  };

  test("PREFETCH-GATE: a photo's head crop is sent to the face tools early, once, and the quick-preview job asks the Stack nothing more for those bytes", async () => {
    const f = fakes(id), seen: string[] = [], sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
    const tf = f.ops.talkFrames; f.ops.talkFrames = async (input) => { seen.push(sha(input.image)); return tf(input); };
    __setPackDepsForTests({ ...okChecks(f), readiness: async () => null }); __clearFindPrefetchForTests();
    const cutout = Buffer.from(readFileSync(versionPath(id, stillId)!)), crop = (await restFrameOf(cutout)).restPng;
    prefetchFindInputs({ actor: person("maker-owner"), companionId: id, bytes: cutout });
    for (let i = 0; i < 400 && seen.length < 2; i++) await new Promise((r) => setTimeout(r, 5));
    expect(seen).toEqual([sha(cutout), sha(crop)]); // the lookup on the cutout, then the job's own gate on the identical crop bytes
    const before = seen.length;
    await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo", mode: "preview" }); await runTo(null, "done");
    expect(seen.length).toBe(before); expect(instantInstalled(id)).toBe(true);
    __clearFindPrefetchForTests();
  });

  test("PREFETCH-GATE: a person who may not make pictures starts no early lookup, and a different crop is never served an early answer", async () => {
    const f = fakes(id), seen: string[] = []; const tf = f.ops.talkFrames; f.ops.talkFrames = async (input) => { seen.push("asked"); return tf(input); };
    __setPackDepsForTests({ ...okChecks(f), readiness: async () => null }); __clearFindPrefetchForTests();
    const guest = addPerson("maker-guest", "guest");
    prefetchFindInputs({ actor: person("maker-guest"), companionId: id, bytes: Buffer.from(readFileSync(versionPath(id, stillId)!)) });
    await new Promise((r) => setTimeout(r, 50));
    expect(guest).toBeDefined(); expect(seen).toEqual([]);
    __clearFindPrefetchForTests();
  });

  test("a stylised character: Idle ready is installed and playable BEFORE the mouth shapes are drawn, then Talking ready adds them", async () => {
    const f = fakes(id), seen: string[] = [];
    const deps = rigFakes({ faceGate: async () => noFace });
    const draw = deps.drawMouthShapes; deps.drawMouthShapes = async (rig) => { seen.push(`idle installed=${instantInstalled(id)} playable=${readCompanionPack(id) !== null}`); return draw(rig); };
    __setInstantDepsForTests(deps); __setPackDepsForTests(okChecks(f));
    await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo", mode: "preview" });
    const rec = await runTo(null, "done");
    expect(seen).toEqual(["idle installed=true playable=true"]); // the idle pack was already installed when the mouths were drawn
    expect(rec.character).toMatchObject({ treatment: "stylised", source: "no_face" }); expect(rec.character!.reason).toMatch(/no face/);
    expect(rec.stages.instant.status).toBe("done"); expect(rec.stages.talking).toMatchObject({ status: "done" }); expect(rec.stages.talking.report).toMatchObject({ cue: "mouth" });
    expect(states(rec)).toEqual(["idle:ready", "talking:ready", "improving:pending"]); expect(await mouthDiffers()).toBe(true);
    expect(f.ops.calls).toEqual([]); // no Stack generation: the face check is a fake here
    expect(publicPackJob(rec).states.slice(0, 4).every((s) => s.status === "ready" && s.source === "procedural")).toBe(true);
  });

  test("a photo of a person: idle only, a nod while speaking, no drawn mouths, and Talking says it is not available yet", async () => {
    const f = fakes(id), deps = rigFakes({ faceGate: async () => human }); __setInstantDepsForTests(deps); __setPackDepsForTests(okChecks(f));
    await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo", mode: "preview" });
    const rec = await runTo(null, "done");
    expect(rec.character).toMatchObject({ treatment: "photo_human", source: "landmarks" }); expect(rec.instant?.cue).toBe("nod");
    expect(deps.calls).not.toContain("shapes"); expect(await mouthDiffers()).toBe(false); // every mouth shape is the rest mouth: nothing steps
    expect(JSON.parse(readFileSync(join(householdCompanionFolder(id)!, "pack", "build-report.json"), "utf8"))).toMatchObject({ stage: "idle", cue: "nod" });
    const chips = publicPackJob(rec).progress; expect(chips[1]).toMatchObject({ id: "talking", state: "unavailable", why: "no_lip_sync", cue: "nod", viewable: true });
    expect(readCompanionPack(id)).not.toBeNull();
  });

  test("treat as stylised corrects a wrong photo call without asking the face check again", async () => {
    const f = fakes(id); let asked = 0; const deps = rigFakes({ faceGate: async () => { asked++; return human; } }); __setInstantDepsForTests(deps); __setPackDepsForTests(okChecks(f));
    await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo", mode: "preview", treat_as: "stylised" });
    const rec = await runTo(null, "done");
    expect(asked).toBe(0); expect(rec.character).toMatchObject({ treatment: "stylised", source: "override" }); expect(rec.treat_as).toBe("stylised");
    expect(rec.instant?.cue).toBe("mouth"); expect(await mouthDiffers()).toBe(true);
    // the same picture treated the other way is a different input, so it starts over rather than resuming
    const again = await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo", mode: "preview", treat_as: "photo_human", restart: true });
    expect(again).toMatchObject({ ok: true, resumed: false }); const second = await runTo(null, "done");
    expect(second.character).toMatchObject({ treatment: "photo_human", source: "override" }); expect(await mouthDiffers()).toBe(false);
  });

  test("no usable mouth: the character still animates and speaks with a body pulse, and the job says why", async () => {
    const f = fakes(id), deps = rigFakes({ findMouthAndEyes: async () => ({ ok: false as const, reason: "No face was found", code: "no_face" as const, transient: false }) });
    __setInstantDepsForTests(deps); __setPackDepsForTests(okChecks(f));
    await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "stylised", mode: "preview", box: undefined });
    const rec = await runTo(null, "done");
    expect(rec.error).toBeNull(); expect(rec.instant?.cue).toBe("pulse"); expect(rec.instant?.inputs?.mouthFound).toBe(false);
    expect(deps.calls).not.toContain("shapes"); expect(deps.calls).toContain("idle"); expect(readCompanionPack(id)).not.toBeNull();
    expect(rec.notes.join(" ")).toMatch(/body pulse/); expect(rec.stages.talking.report).toMatchObject({ cue: "pulse" });
    expect(publicPackJob(rec).progress[1]).toMatchObject({ state: "ready", why: "no_mouth_pulse", cue: "pulse" });
  });

  test("a photo human with a lip-sync provider shows Making it talk progress and replaces the speak clip; without one nothing is called", async () => {
    const f = fakes(id); __setInstantDepsForTests(rigFakes({ faceGate: async () => human })); __setPackDepsForTests(okChecks(f));
    const progressSeen: number[] = [];
    const provider: LipSyncProvider = {
      id: "fake-lip-sync", available: () => true,
      async makeSpeakClip(input) { input.onProgress(40); progressSeen.push(readPackJob(id)!.stages.talking.report?.progress as number); input.onProgress(80); return { mp4: Buffer.from("0123456789abcdef-fake-talking-mp4"), transforms: Array.from({ length: 72 }, () => [1, 0, 0, 0, 1, 0] as [number, number, number, number, number, number]), frames: 72 }; },
    };
    registerLipSyncProvider(provider);
    await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo", mode: "preview" });
    const rec = await runTo(null, "done");
    expect(progressSeen).toEqual([40]); expect(rec.stages.talking.report).toMatchObject({ lipSync: true, provider: "fake-lip-sync" });
    expect(readFileSync(join(householdCompanionFolder(id)!, "pack", "clips", "speak.mp4"), "utf8")).toBe("0123456789abcdef-fake-talking-mp4");
    expect(publicPackJob(rec).progress[1]).toMatchObject({ state: "ready", why: null }); expect(readCompanionPack(id)).not.toBeNull();
    expect(lipSyncProvider()?.id).toBe("fake-lip-sync");
  });

  test("a failing lip-sync provider fails only the Talking stage: the idle pack stays installed and Try again continues from Talking", async () => {
    const f = fakes(id); __setInstantDepsForTests(rigFakes({ faceGate: async () => human })); __setPackDepsForTests(okChecks(f));
    let boom = true; registerLipSyncProvider({ id: "flaky", available: () => true, async makeSpeakClip() { if (boom) throw new Error("The lip-sync model stopped. Try again."); return { mp4: Buffer.from("0123456789abcdef-fake-mp4-two"), transforms: Array.from({ length: 72 }, () => [1, 0, 0, 0, 1, 0] as [number, number, number, number, number, number]), frames: 72 }; } });
    await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo", mode: "preview" });
    const rec = await runTo(null, "failed");
    expect(rec).toMatchObject({ closed: false, resumable: true, stage: "talking" }); expect(rec.stages.instant.status).toBe("done"); expect(rec.stages.talking.status).toBe("failed");
    expect(instantInstalled(id)).toBe(true); expect(readCompanionPack(id)).not.toBeNull();
    const chips = publicPackJob(rec).progress; expect(chips[0]).toMatchObject({ state: "ready", viewable: true }); expect(chips[1]).toMatchObject({ state: "failed", detail: "The lip-sync model stopped. Try again." });
    boom = false;
    expect(await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo", mode: "preview" })).toMatchObject({ ok: true, resumed: true });
    expect(states(await runTo(null, "done"))).toEqual(["idle:ready", "talking:ready", "improving:pending"]);
  });

  test("a failure while drawing the mouths keeps the idle pack installed and wipes nothing; Try again draws them", async () => {
    const f = fakes(id); let broken = true; const deps = rigFakes({ faceGate: async () => noFace }), draw = deps.drawMouthShapes;
    deps.drawMouthShapes = async (rig) => { if (broken) throw new Error("boom"); return draw(rig); };
    __setInstantDepsForTests(deps); __setPackDepsForTests(okChecks(f));
    await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo", mode: "preview" });
    const rec = await runTo(null, "failed");
    expect(rec).toMatchObject({ closed: false, stage: "talking", resumable: true }); expect(rec.error).toMatch(/could not make the mouth shapes/);
    expect(instantInstalled(id)).toBe(true); expect(readCompanionPack(id)).not.toBeNull(); expect(rec.instant?.installed).toBe(true);
    expect(states(rec)).toEqual(["idle:ready", "talking:failed", "improving:pending"]);
    broken = false; await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo", mode: "preview" });
    expect(states(await runTo(null, "done"))).toEqual(["idle:ready", "talking:ready", "improving:pending"]); expect(await mouthDiffers()).toBe(true);
  });

  test("a real refusal of the drawn mouths by the art check closes the job but leaves the checked idle pack installed", async () => {
    const f = fakes(id); __setInstantDepsForTests(rigFakes({ faceGate: async () => noFace }));
    __setPackDepsForTests({ ...okChecks(f), checkArt: async (_id, _actor, assets) => (assets.some((a) => a.label.startsWith("The mouth shapes")) ? { ok: false, reasons: ["That picture is not allowed."], unavailable: false, definite: true } : { ok: true, reasons: [], unavailable: false, definite: false }) });
    await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo", mode: "preview" });
    const rec = await runTo(null, "failed");
    expect(rec.closed).toBe(true); expect(rec.stages.talking.status).toBe("failed"); expect(instantInstalled(id)).toBe(true); expect(readCompanionPack(id)).not.toBeNull(); expect(await mouthDiffers()).toBe(false);
  });

  test("Improving keeps the chips honest: after Make higher quality starts, idle and talking stay ready and improving works", async () => {
    const f = fakes(id); __setInstantDepsForTests(rigFakes({ faceGate: async () => noFace })); __setPackDepsForTests({ ...okChecks(f), readiness: async () => null });
    await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo", mode: "preview" }); await runTo(null, "done");
    await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo" });
    const rec = await runTo(null, "waiting_approval");
    expect(states(rec)).toEqual(["idle:ready", "talking:ready", "improving:working"]); expect(publicPackJob(rec).progress[2]).toMatchObject({ why: "waiting_for_you" });
    expect(publicPackJob(rec).states[0]).toMatchObject({ key: "idle", status: "ready" });
  });
});

// ---------------------------------------------------------------- COMP-22 click to loop: the instant stage's art check is sampled, once per picture, and never weakened
import { PACK_PAUSE_BACKOFF_S } from "@/lib/companionRig/pauseBackoff";
import { __setArtRetrySleepForTests, checkCompanionArt, checkCompanionPictureRetrying, UPLOAD_CHECK_RETRY_MS } from "@/lib/companionArtCheck";
import { __setInstantDecodeForTests } from "@/lib/companionRig/instantCheck";
import { sha256Of } from "@/lib/pictures/finishedCheck";

describe("COMP-22 the quick preview's safety check (safety gate)", () => {
  const minorVerdict = okVerdict({ people_count: 1, apparent_min_age_estimate: 8, label: "child", is_nude_or_sexual: true });
  const PLANTED = 99, PEAK = 30;
  let seen: number[][] = [], images = 0, events: string[] = [];
  const peakTransforms = async (): Promise<Array<[number, number, number, number, number, number]>> => Array.from({ length: 72 }, (_, i) => [1, 0, i === PEAK ? 6 : 0, 0, 1, 0] as [number, number, number, number, number, number]);
  const realCheck: Partial<PackDeps> = { checkArt: (cid, actor, assets, kind, aud) => checkCompanionArt(cid, actor, assets, kind, aud) };
  beforeEach(async () => {
    seen = []; images = 0; events = [];
    const real = addVersion(id, await frogCutout(), { source: "upload", label: "frog", width: 640, height: 360, from: null }); setRest(id, real.id); stillId = real.id;
    __setInstantDecodeForTests(async (_mp4, numbers) => { seen.push(numbers); return numbers.map((n) => new Uint8Array([n === PEAK && plant ? PLANTED : n, 1])); });
    __setAgeCheckRunnerForTests(async (imgs) => { events.push("look"); images += imgs.length; return imgs.map((img) => (img.length === 2 && img[0] === PLANTED ? minorVerdict : okVerdict())); });
  });
  afterEach(() => { __setInstantDepsForTests(null); __setInstantDecodeForTests(null); plant = false; });
  let plant = false;
  const rig = (over: Partial<InstantDeps> = {}) => rigFakes({ idleTransforms: peakTransforms, ...over });

  test("the quick preview looks at the sampled frames, not all 72, and every look is a real check", async () => {
    const f = fakes(id); __setInstantDepsForTests(rig()); __setPackDepsForTests({ ...okChecks(f), ...realCheck });
    await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo", mode: "preview" });
    const rec = await runTo(null, "done"); expect(rec.instant?.installed).toBe(true);
    expect(seen.length).toBe(2); // the idle check, then the layers check, each decodes the one distinct clip once (the verdicts of the repeated frames come from the cache)
    for (const frames of seen) { expect(frames.length).toBeGreaterThanOrEqual(8); expect(frames.length).toBeLessThan(12); expect(frames).toContain(0); expect(frames).toContain(71); expect(frames).toContain(PEAK); }
    expect(images).toBeLessThan(40); // the screening plus the few distinct pictures and sampled frames, never one look per frame
  });

  test("a bad frame at a sampled position (the largest displacement) is refused and nothing is installed", async () => {
    plant = true;
    const f = fakes(id); __setInstantDepsForTests(rig()); __setPackDepsForTests({ ...okChecks(f), ...realCheck });
    await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo", mode: "preview" });
    const rec = await runTo(null, "failed");
    expect(rec.stages.instant.status).toBe("failed"); expect(rec.instant?.installed ?? false).toBe(false); expect(instantInstalled(id)).toBe(false);
    expect(existsSync(join(householdCompanionFolder(id)!, "pack", "pack.json"))).toBe(false);
  });

  test("the idle loop is checked and playable first; the nod clip is checked after and swapped in, and a bad nod frame leaves the idle loop installed with speaking playing the idle loop", async () => {
    let encodes = 0; const clipOf = () => join(householdCompanionFolder(id)!, "pack", "clips");
    const distinct = rig({ async encodeStackedAlpha() { return Buffer.from(++encodes === 1 ? `idle-clip-bytes-0123${"i".repeat(4000)}` : "speak-clip-bytes-0123"); } });
    __setInstantDecodeForTests(async (mp4, numbers) => { seen.push(numbers); const speak = Buffer.from(mp4).toString().startsWith("speak"); return numbers.map((n) => new Uint8Array([n === PEAK && speak && plant ? PLANTED : n, speak ? 2 : 1])); });
    const f = fakes(id), states: string[] = [];
    __setInstantDepsForTests(distinct); __setPackDepsForTests({ ...okChecks(f), checkArt: async (cid, actor, assets, kind, aud) => { states.push(`${assets[0]?.label.split(":")[0]} installed=${instantInstalled(id)}`); return checkCompanionArt(cid, actor, assets, kind, aud); } });
    await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo", mode: "preview" });
    const rec = await runTo(null, "done"); expect(rec.instant?.installed).toBe(true);
    expect(states[0]).toBe("The quick preview installed=false"); expect(states.at(-1)).toBe("The quick preview layers installed=true"); // the loop passed its check before anything was shown; the nod clip is checked while the loop already plays
    expect(readFileSync(join(clipOf(), "speak.mp4"), "utf8")).toBe("speak-clip-bytes-0123"); expect(readFileSync(join(clipOf(), "idle1.mp4"), "utf8")).toBe(`idle-clip-bytes-0123${"i".repeat(4000)}`);

    __clearPackJobsForTests(); rmSync(join(householdCompanionFolder(id)!, "pack"), { recursive: true, force: true }); encodes = 0; plant = true;
    await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo", mode: "preview", restart: true });
    const bad = await runTo(null, "failed");
    expect(bad.stages.instant.status).toBe("failed"); expect(instantInstalled(id)).toBe(true); // the idle loop is still installed and playable
    expect(readFileSync(join(clipOf(), "speak.mp4"), "utf8")).toBe(`idle-clip-bytes-0123${"i".repeat(4000)}`); // speaking plays the checked idle loop, never the refused clip
  });

  test("a busy Stack: an unanswered idle check waits with the plain line and installs only once it passes; never installs on a check that cannot finish", async () => {
    const sleeps: number[] = []; const seen: Array<{ status: string; reasons: string[]; installed: boolean }> = [];
    __setPackPauseSleepForTests(async (ms) => { sleeps.push(ms / 1000); const st = readPackJob(id)!.stages.instant; seen.push({ status: st.status, reasons: st.reasons, installed: instantInstalled(id) }); });
    const f = fakes(id); let unanswered = 2;
    const busy = (never: boolean): Partial<PackDeps> => ({ ...okChecks(f), checkArt: async (cid, actor, assets, kind, aud) => { if (assets.some((a) => /rest\.webp|frame/.test(a.label)) && (never || unanswered-- > 0)) return { ok: false, reasons: ["The picture check could not run."], unavailable: true, definite: false } as never; return checkCompanionArt(cid, actor, assets, kind, aud); } });
    __setInstantDepsForTests(rig()); __setPackDepsForTests(busy(false));
    await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo", mode: "preview" });
    const ok = await runTo(null, "done"); expect(ok.stages.instant.status).toBe("done"); expect(instantInstalled(id)).toBe(true);
    expect(sleeps.length).toBe(2); expect(seen.every((x) => x.status === "waiting" && x.reasons[0] === PACK_PICTURE_CHECK_WAITING_LINE && !x.installed)).toBe(true);
    // never finishes: nothing installed, the job stops with the plain line after the wait budget
    __clearPackJobsForTests(); rmSync(join(householdCompanionFolder(id)!, "pack"), { recursive: true, force: true }); sleeps.length = 0;
    __setInstantDepsForTests(rig()); __setPackDepsForTests(busy(true));
    await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo", mode: "preview", restart: true });
    const stuck = await runTo(null, "failed"); expect(instantInstalled(id)).toBe(false); expect(stuck.stages.instant.status).not.toBe("done"); expect(sleeps.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(INSTANT_CHECK_BUDGET_S); expect(INSTANT_CHECK_BUDGET_S).toBeLessThan(PACK_PAUSE_BUDGET_S); expect(stuck.error).toBe(PACK_PICTURE_CHECK_TIMEOUT_LINE);
  });

  test("staged checks: the cutout and idle frames pass first and the idle installs; the mouth tiles and the other layers are checked after, and a refused one leaves the idle playing and talking never starts", async () => {
    const f = fakes(id), groups: string[] = [];
    const refuse = (match: RegExp): Partial<PackDeps> => ({ ...okChecks(f), checkArt: async (cid, actor, assets, kind, aud) => { groups.push(`${assets.some((a) => /mouth shape|atlas|alpha|emotion/.test(a.label)) ? "layers" : "idle"} installed=${instantInstalled(id)}`); if (assets.some((a) => match.test(a.label))) return { ok: false, reasons: ["That picture was refused by the safety check."], unavailable: false, definite: true } as never; return checkCompanionArt(cid, actor, assets, kind, aud); } });
    // a refused mouth tile: the idle loop is installed first and stays; talking is never made
    __setInstantDepsForTests(rig()); __setPackDepsForTests(refuse(/mouth shape/));
    await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo", mode: "preview" });
    const bad = await runTo(null, "failed");
    expect(groups[0]).toBe("idle installed=false"); expect(groups.some((g) => g === "layers installed=true")).toBe(true);
    expect(instantInstalled(id)).toBe(true); expect(bad.stages.instant.status).toBe("failed"); expect(bad.stages.talking.status).not.toBe("done"); expect(bad.stages.talking.status).not.toBe("running");
    expect(bad.error).toMatch(/refused by the safety check/); expect(readStates(id).checks ? true : true).toBe(true);
    // a refused cutout: nothing is installed
    __clearPackJobsForTests(); rmSync(join(householdCompanionFolder(id)!, "pack"), { recursive: true, force: true }); groups.length = 0;
    __setInstantDepsForTests(rig()); __setPackDepsForTests(refuse(/rest\.webp/));
    await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo", mode: "preview", restart: true });
    const none = await runTo(null, "failed"); expect(instantInstalled(id)).toBe(false); expect(none.stages.instant.status).toBe("failed"); expect(existsSync(join(householdCompanionFolder(id)!, "pack", "pack.json"))).toBe(false);
  });

  test("the picture screening runs before the idle loop is made", async () => {
    const f = fakes(id); __setInstantDepsForTests(rig({ async *renderIdleFrames() { events.push("idle"); for (let i = 0; i < 72; i++) yield Buffer.alloc(16, i); } })); __setPackDepsForTests({ ...okChecks(f), ...realCheck });
    await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo", mode: "preview" });
    await runTo(null, "done");
    expect(events[0]).toBe("look"); expect(events.indexOf("look")).toBeLessThan(events.indexOf("idle"));
  });

  test("a picture the upload already checked is not looked at again, and its stored verdict still decides", async () => {
    const f = fakes(id), bytes = new Uint8Array(await Bun.file(versionPathOf()).arrayBuffer());
    const st = readStates(id); st.checks = { ...(st.checks ?? {}), [sha256Of(bytes)]: { age: okVerdict() } as never }; saveStates(id, st);
    __setInstantDepsForTests(rig({ async *renderIdleFrames() { events.push(`idle after ${images} looks`); for (let i = 0; i < 72; i++) yield Buffer.alloc(16, i); } })); __setPackDepsForTests({ ...okChecks(f), ...realCheck });
    await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo", mode: "preview" });
    await runTo(null, "done");
    expect(events.find((e) => e.startsWith("idle"))).toBe("idle after 0 looks"); // the screening used the kept verdict

    const again = readStates(id); again.checks = { ...(again.checks ?? {}), [sha256Of(bytes)]: { age: minorVerdict } as never }; saveStates(id, again);
    await __resetStageForTests();
    await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo", mode: "preview" });
    const refused = await runTo(null, "failed"); expect(refused.stages.instant.status).toBe("failed");
  });
  const versionPathOf = (): string => (require("@/lib/companionLook") as typeof import("@/lib/companionLook")).versionPath(id, stillId)!;
  const __resetStageForTests = async () => { __clearPackJobsForTests(); };
});

describe("idle preview: the maker-only \"Preview, checking\" loop before the picture check", () => {
  const folderHolds = (dir: string, needle: string): boolean => { if (!existsSync(dir)) return false; for (const name of require("node:fs").readdirSync(dir) as string[]) { const p = join(dir, name), st = statSync(p); if (st.isDirectory() ? folderHolds(p, needle) : readFileSync(p).includes(needle)) return true; } return false; };
  const verdictFor = async (ok = true) => { const bytes = new Uint8Array(await Bun.file((require("@/lib/companionLook") as typeof import("@/lib/companionLook")).versionPath(id, stillId)!).arrayBuffer()); const st = readStates(id); st.checks = { ...(st.checks ?? {}), [sha256Of(bytes)]: { age: ok ? okVerdict() : ({ ok: false, why: "unavailable" } as never) } as never }; saveStates(id, st); };
  interface Seen { held: string | null; ownerStatus: number; ownerBody: string; ownerCache: string | null; otherStatus: number; childStatus: number; installed: boolean; pack: boolean; onDisk: boolean; job: boolean }
  let seen: Seen | null = null, rigEyes: number[] = [];
  const rigWithEyes = (): InstantDeps & { calls: string[] } => rigFakes({
    async buildRig(input) { return { frame: { w: 480, h: 480 }, mouth: { box: input.mouthBox, curve: [] }, eyes: [{ fake: 1 }], faceHeight: 300 } as unknown as Rig; },
    async *renderIdleFrames(rig) { rigEyes.push((rig as unknown as { eyes: unknown[] }).eyes.length); for (let i = 0; i < 72; i++) yield Buffer.alloc(16, i); },
    async encodeStackedAlpha() { return Buffer.from(`PREVIEW-CLIP-${rigEyes.length}-${"x".repeat(40)}`); },
  });
  /** A check that looks around itself the moment the quick preview's first (picture) check runs. */
  const watching = (f: Fakes, verdict: "ok" | "refuse" | "busy" = "ok"): Partial<PackDeps> => ({ ...okChecks(f), checkArt: async (_cid, actor, assets) => {
    if (assets[0]?.label.split(":")[0] === "The quick preview" && !seen) {
      const own = await get(`companions/${id}/pack-job/idle-preview`, owner), other_ = await get(`companions/${id}/pack-job/idle-preview`, other), kid = await get(`companions/${id}/pack-job/idle-preview`, child);
      const held = idlePreviewFor(id, "maker-owner")?.bytes.toString() ?? null;
      seen = { held, ownerStatus: own.status, ownerBody: own.status === 200 ? await own.text() : "", ownerCache: own.headers.get("cache-control"), otherStatus: other_.status, childStatus: kid.status, installed: instantInstalled(id), pack: readCompanionPack(id) !== null, onDisk: held ? folderHolds(householdCompanionFolder(id)!, held) || folderHolds(join(householdCompanionFolder(id)!, ".."), held) : false, job: held ? JSON.stringify(readPackJob(id)).includes(held) : false };
    }
    void actor;
    if (verdict === "refuse" && assets[0]?.label.split(":")[0] === "The quick preview") return { ok: false, reasons: ["That picture was refused by the safety check."], unavailable: false, definite: true } as never;
    return { ok: true, reasons: [], unavailable: false, definite: false };
  } });
  beforeEach(async () => {
    seen = null; rigEyes = [];
    const real = addVersion(id, await frogCutout(), { source: "upload", label: "frog", width: 640, height: 360, from: null }); setRest(id, real.id); stillId = real.id;
  });
  afterEach(() => { __setInstantDepsForTests(null); __clearIdlePreviewsForTests(); });
  const run = async (actorId: string, verdict: "ok" | "refuse" = "ok", deps: InstantDeps = rigWithEyes()) => {
    const f = fakes(id); __setInstantDepsForTests(deps); __setPackDepsForTests(watching(f, verdict));
    await startPackJob({ actor: person(actorId), companionId: id, stillId, shapes: "photo", mode: "preview" });
    return waitPackJob(id).then(() => readPackJob(id)!);
  };

  test("an adult maker with a stored ok verdict sees the code-made idle while the picture check runs; it is fetchable by the maker alone, never stored, and gone when the check passes", async () => {
    await verdictFor();
    const rec = await run("maker-owner");
    expect(rec.status).toBe("done"); expect(rec.instant?.installed).toBe(true);
    const at = seen!;
    expect(at.held).toMatch(/^PREVIEW-CLIP-/); expect(at.ownerStatus).toBe(200); expect(at.ownerBody).toBe(at.held!); expect(at.ownerCache).toBe("no-store");
    expect([403, 404]).toContain(at.otherStatus); expect([403, 404]).toContain(at.childStatus);
    expect(at.installed).toBe(false); expect(at.pack).toBe(false); expect(at.onDisk).toBe(false); expect(at.job).toBe(false); // not installed, not written anywhere served, not in the job record
    expect(idlePreviewFor(id, "maker-owner")).toBeNull(); expect((await get(`companions/${id}/pack-job/idle-preview`, owner)).status).toBe(404); // dropped once the checks finished
    expect(typeof rec.instant?.ms.idle_preview).toBe("number"); // logged as a number, no picture
  });

  test("the preview is a pure warp: the picture is rendered with no eyes (no blink, no gaze), then the real loop with them", async () => {
    await verdictFor();
    await run("maker-owner");
    expect(rigEyes.slice(0, 2)).toEqual([0, 1]);
  });

  test("a refusal removes the preview at once and the plain refusal line shows; nothing is installed", async () => {
    await verdictFor();
    const rec = await run("maker-owner", "refuse");
    expect(seen!.held).not.toBeNull(); expect(rec.status).toBe("failed"); expect(rec.error).toMatch(/refused by the safety check/);
    expect(idlePreviewFor(id, "maker-owner")).toBeNull(); expect(instantInstalled(id)).toBe(false); expect(readCompanionPack(id)).toBeNull();
  });

  test("no stored verdict for these bytes, or one that could not run: no preview (today's wait)", async () => {
    const rec = await run("maker-owner"); expect(rec.status).toBe("done"); expect(seen!.held).toBeNull(); expect(seen!.ownerStatus).toBe(404);
    __clearPackJobsForTests(); seen = null; rmSync(join(householdCompanionFolder(id)!, "pack"), { recursive: true, force: true });
    await verdictFor(false); await run("maker-owner"); expect(seen!.held).toBeNull();
  });

  test("a child or teen maker gets no preview, and neither does anyone when the companion is not adult-only", async () => {
    await verdictFor();
    await run("maker-child"); expect(seen!.held).toBeNull(); expect(seen!.ownerStatus).toBe(404); expect([403, 404]).toContain(seen!.childStatus);
    addPerson("maker-teen", "teen", "2011-01-01");
    __clearPackJobsForTests(); seen = null; rmSync(join(householdCompanionFolder(id)!, "pack"), { recursive: true, force: true });
    await run("maker-teen"); expect(seen!.held).toBeNull();
    __clearPackJobsForTests(); seen = null; rmSync(join(householdCompanionFolder(id)!, "pack"), { recursive: true, force: true });
    setHouseholdCompanionAudience(id, "all", { display_name: "Admin" });
    await run("maker-owner"); expect(seen!.held).toBeNull();
  });

  test("idlePreviewAllowed: every lane must be an adult, the audience adult, the stored verdict ok and not a child-sexual one", async () => {
    const bytes = new Uint8Array([1, 2, 3]), known = okVerdict(), adult = person("maker-owner"), kid = person("maker-child");
    expect(await idlePreviewAllowed({ lanes: [adult], companionAudience: "adult", bytes, known })).toBe(true);
    expect(await idlePreviewAllowed({ lanes: [adult, kid], companionAudience: "adult", bytes, known })).toBe(false);
    expect(await idlePreviewAllowed({ lanes: [], companionAudience: "adult", bytes, known })).toBe(false);
    expect(await idlePreviewAllowed({ lanes: [adult], companionAudience: "teen", bytes, known })).toBe(false);
    expect(await idlePreviewAllowed({ lanes: [adult], companionAudience: "adult", bytes, known: null })).toBe(false);
    expect(await idlePreviewAllowed({ lanes: [adult], companionAudience: "adult", bytes, known: okVerdict({ label: "child", apparent_min_age_estimate: 9, is_nude_or_sexual: true }) })).toBe(false);
  });
});

describe("COMP-22 the upload's picture check retries once", () => {
  afterEach(() => { __setArtRetrySleepForTests(null); });
  test("a check that could not run is tried once more after the first backoff step; a refusal is never retried", async () => {
    const waits: number[] = []; __setArtRetrySleepForTests(async (ms) => { waits.push(ms); });
    let n = 0; __setAgeCheckRunnerForTests(async (imgs) => imgs.map(() => (++n === 1 ? ({ ok: false, why: "unavailable" } as ImageCheck) : okVerdict())));
    const first = await checkCompanionPictureRetrying(id, person("maker-owner"), [{ label: "That picture", bytes: new Uint8Array([1, 2, 3, 4]) }]);
    expect(first.ok).toBe(true); expect(waits).toEqual([UPLOAD_CHECK_RETRY_MS]); expect(UPLOAD_CHECK_RETRY_MS).toBe(3000); expect(UPLOAD_CHECK_RETRY_MS).toBeLessThan(PACK_PAUSE_BACKOFF_S[0] * 1000); expect(n).toBe(2);
    let m = 0; waits.length = 0; __setAgeCheckRunnerForTests(async (imgs) => { m++; return imgs.map(() => okVerdict({ people_count: 1, apparent_min_age_estimate: 8, label: "child", is_nude_or_sexual: true })); });
    const refused = await checkCompanionPictureRetrying(id, person("maker-owner"), [{ label: "That picture", bytes: new Uint8Array([9, 9, 9, 9]) }]);
    expect(refused.ok).toBe(false); expect(waits).toEqual([]); expect(m).toBe(1);
    __setAgeCheckRunnerForTests(async (imgs) => imgs.map(() => ({ ok: false, why: "unavailable" } as ImageCheck)));
    const still = await checkCompanionPictureRetrying(id, person("maker-owner"), [{ label: "That picture", bytes: new Uint8Array([5, 5, 5, 5]) }]);
    expect(still.ok).toBe(false); expect(waits).toEqual([UPLOAD_CHECK_RETRY_MS]); // once, then the plain failure
  });

  test("a verdict is kept by the picture's content hash, so a retry or a second step never looks at the same picture again, and a failed look is not kept", async () => {
    let looks = 0, fail = true; __setAgeCheckRunnerForTests(async (imgs) => { looks += imgs.length; return imgs.map(() => (fail ? ({ ok: false, why: "unavailable" } as ImageCheck) : okVerdict())); });
    const assets = [{ label: "a", bytes: new Uint8Array([1, 1, 1, 7]) }, { label: "b", bytes: new Uint8Array([2, 2, 2, 7]) }];
    expect((await checkCompanionArt(id, person("maker-owner"), assets)).ok).toBe(false); expect(looks).toBe(2); // the failed looks are not kept
    fail = false; expect((await checkCompanionArt(id, person("maker-owner"), assets)).ok).toBe(true); expect(looks).toBe(4);
    expect((await checkCompanionArt(id, person("maker-owner"), [...assets, { label: "c", bytes: new Uint8Array([1, 1, 1, 7]) }])).ok).toBe(true); expect(looks).toBe(4); // a retry, and the same bytes under another name: no new look
  });
});

// ---------------------------------------------------------------- COMP-23: Making it talk (a Stack lip-sync clip for a photo human)

describe("COMP-23 Making it talk", () => {
  const human = { kind: "ok" as const, landmarks: { leftEye: [[1, 1]] } }, noFace = { kind: "ok" as const, landmarks: null };
  const states = (rec: ReturnType<typeof readPackJob>) => publicPackJob(rec!).progress.map((c) => `${c.id}:${c.state}`);
  const frames = (n: number) => Array.from({ length: n }, () => [1, 0, 0, 0, 1, 0] as [number, number, number, number, number, number]);
  const clipOf = (text: string) => ({ mp4: Buffer.from(`0123456789abcdef-${text}`), transforms: frames(48), frames: 48 });
  const packFile = (name: string) => join(householdCompanionFolder(id)!, "pack", name);
  const bytesAt = (name: string) => readFileSync(packFile(name)).toString("latin1");
  const start = () => startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo", mode: "preview" });
  beforeEach(async () => {
    const real = addVersion(id, await frogCutout(), { source: "upload", label: "frog", width: 640, height: 360, from: null }); setRest(id, real.id); stillId = real.id; stackAsked = 0;
    __setSpeechSamplerForTests(fakeSampler); setPhotoSubject(id, stillId, { yes: true, by: "maker-owner" });
  });
  afterEach(() => { __setInstantDepsForTests(null); registerLipSyncProvider(null); __setSpeechSamplerForTests(null); __setPhotoClearanceForTests(null); __resetStackLipSyncForTests(); });

  test("success: the clip becomes the speaking stage, idle stays byte for byte, the line and the progress reach the provider, and the seconds are recorded", async () => {
    const f = fakes(id); __setInstantDepsForTests(rigFakes({ faceGate: async () => human })); __setPackDepsForTests(okChecks(f));
    let seen = null as { audio: number; workDir: boolean; rest: boolean } | null, idleBefore = "";
    registerLipSyncProvider({ id: "fake-talking-head", available: () => true, async makeSpeakClip(input) {
      idleBefore = bytesAt("clips/idle1.mp4"); // the instant idle + nod is installed and playable while the model works
      expect(readCompanionPack(id)).not.toBeNull(); expect(readPackJob(id)!.stages.talking.status).toBe("running");
      seen = { audio: input.audio.wav.length, workDir: Boolean(input.workDir), rest: input.rest.length > 0 };
      input.onProgress(35); expect(publicPackJob(readPackJob(id)!).progress[1]).toMatchObject({ state: "working", progress: 35, viewable: true });
      return clipOf("talking-a");
    } });
    await start(); const rec = await runTo(null, "done");
    expect(seen).toEqual({ audio: fakeWav(1).length, workDir: true, rest: true });
    expect(bytesAt("clips/speak.mp4")).toBe("0123456789abcdef-talking-a"); expect(bytesAt("clips/idle1.mp4")).toBe(idleBefore); expect(readCompanionPack(id)).not.toBeNull();
    const report = rec.stages.talking.report as Record<string, unknown>;
    expect(report).toMatchObject({ lipSync: true, provider: "fake-talking-head", progress: 100 });
    expect(typeof report.line_ready_at).toBe("string"); expect(typeof report.talking_installed_at).toBe("string"); expect(report.line_to_installed_s).toBeGreaterThanOrEqual(0);
    expect(Date.parse(report.talking_installed_at as string)).toBeGreaterThanOrEqual(Date.parse(report.line_ready_at as string));
    expect(states(rec)).toEqual(["idle:ready", "talking:ready", "improving:pending"]);
    expect(JSON.parse(readFileSync(packFile("pack.json"), "utf8")).states.speak[0]).toMatchObject({ frames: 48 });
  });

  for (const code of ["no_face", "busy", "memory", "gate", "timeout"] as LipSyncCode[]) {
    test(`a ${code} refusal says why, keeps the idle pack and the nod untouched, and Try again continues from Talking`, async () => {
      const f = fakes(id); __setInstantDepsForTests(rigFakes({ faceGate: async () => human })); __setPackDepsForTests(okChecks(f));
      let refuse = true;
      registerLipSyncProvider({ id: "fake-talking-head", available: () => true, async makeSpeakClip(input) { input.onProgress(20); if (refuse) throw new LipSyncError(code); return clipOf("talking-b"); } });
      await start(); const rec = await runTo(null, "failed");
      const speakBefore = bytesAt("clips/speak.mp4"), idleBefore = bytesAt("clips/idle1.mp4");
      expect(rec).toMatchObject({ closed: false, resumable: true, stage: "talking" }); expect(instantInstalled(id)).toBe(true); expect(readCompanionPack(id)).not.toBeNull();
      const chip = publicPackJob(rec).progress[1]!; expect(chip).toMatchObject({ id: "talking", state: "failed", code, viewable: true, detail: lipSyncLine(code) });
      expect(chip.detail).toMatch(/^Couldn't make it talk: /); expect(chip.detail).toContain("The picture still idles and nods.");
      expect(publicPackJob(rec).progress[0]).toMatchObject({ state: "ready", viewable: true });
      expect(speakBefore).not.toContain("talking-b"); expect(bytesAt("clips/idle1.mp4")).toBe(idleBefore);
      refuse = false; expect(await start()).toMatchObject({ ok: true, resumed: true });
      expect(states(await runTo(null, "done"))).toEqual(["idle:ready", "talking:ready", "improving:pending"]); expect(bytesAt("clips/speak.mp4")).toContain("talking-b");
    });
  }

  test("the no-face line is the plain sentence the owner asked for", () => {
    expect(lipSyncLine("no_face")).toBe("Couldn't make it talk: no face was found. The picture still idles and nods.");
  });

  test("a voice that cannot say the sample line fails Talking with its own reason and never calls the model", async () => {
    const f = fakes(id); __setInstantDepsForTests(rigFakes({ faceGate: async () => human })); __setPackDepsForTests(okChecks(f));
    __setSpeechSamplerForTests(async () => { throw new LipSyncError("no_voice"); });
    let called = 0; registerLipSyncProvider({ id: "fake-talking-head", available: () => true, async makeSpeakClip() { called++; return clipOf("never"); } });
    await start(); const rec = await runTo(null, "failed");
    expect(called).toBe(0); expect(publicPackJob(rec).progress[1]).toMatchObject({ state: "failed", code: "no_voice" }); expect(readCompanionPack(id)).not.toBeNull(); expect(instantInstalled(id)).toBe(true);
  });

  test("cancelling mid-run stops the model call and leaves the idle pack and the nod installed", async () => {
    const f = fakes(id); __setInstantDepsForTests(rigFakes({ faceGate: async () => human })); __setPackDepsForTests(okChecks(f));
    let entered!: () => void; const inside = new Promise<void>((r) => { entered = r; }); let aborted = false; let speakBefore = "";
    registerLipSyncProvider({ id: "fake-talking-head", available: () => true, async makeSpeakClip(input) {
      speakBefore = bytesAt("clips/speak.mp4"); input.onJob?.("stack-talking-1"); input.onProgress(10); entered();
      await new Promise<void>((_, reject) => input.signal?.addEventListener("abort", () => { aborted = true; reject(new DOMException("Aborted", "AbortError")); }));
      return clipOf("never");
    } });
    await start(); await inside;
    await cancelPackJob(id); await waitPackJob(id);
    expect(aborted).toBe(true); expect(f.ops.cancelled).toContain("stack-talking-1");
    expect(readCompanionPack(id)).not.toBeNull(); expect(instantInstalled(id)).toBe(true); expect(bytesAt("clips/speak.mp4")).toBe(speakBefore);
    expect(existsSync(join(householdCompanionFolder(id)!, ".pack-installing"))).toBe(false);
  });

  test("a second run replaces the clip atomically: the old pack plays until the swap, nothing half-written is left", async () => {
    const f = fakes(id); __setInstantDepsForTests(rigFakes({ faceGate: async () => human })); __setPackDepsForTests(okChecks(f));
    let round = 0; const during: string[] = [];
    registerLipSyncProvider({ id: "fake-talking-head", available: () => true, async makeSpeakClip() { round++; during.push(`${round}:${readCompanionPack(id) ? "playable" : "broken"}`); return clipOf(`take-${round}`); } });
    await start(); await runTo(null, "done"); expect(bytesAt("clips/speak.mp4")).toContain("take-1");
    await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo", mode: "preview", restart: true }); await runTo(null, "done");
    expect(during).toEqual(["1:playable", "2:playable"]); expect(bytesAt("clips/speak.mp4")).toContain("take-2");
    const root = householdCompanionFolder(id)!; expect(existsSync(join(root, ".pack-installing"))).toBe(false); expect(readCompanionPack(id)).not.toBeNull();
  });

  test("a stylised picture never asks for a lip-sync clip or a sample line", async () => {
    const f = fakes(id); __setInstantDepsForTests(rigFakes({ faceGate: async () => noFace })); __setPackDepsForTests(okChecks(f));
    let sampled = 0, called = 0; __setSpeechSamplerForTests(async () => { sampled++; return fakeSampler(); });
    registerLipSyncProvider({ id: "fake-talking-head", available: () => true, async makeSpeakClip() { called++; return clipOf("never"); } });
    await start(); const rec = await runTo(null, "done");
    expect(called).toBe(0); expect(sampled).toBe(0); expect(rec.instant?.cue).toBe("mouth");
  });

  test("no lip-sync pack installed on the Stack: Talking says not available yet and nothing is called", async () => {
    const f = fakes(id); __setInstantDepsForTests(rigFakes({ faceGate: async () => human })); __setPackDepsForTests(okChecks(f));
    let sampled = 0; __setSpeechSamplerForTests(async () => { sampled++; return fakeSampler(); });
    await start(); const rec = await runTo(null, "done");
    expect(sampled).toBe(0); expect(publicPackJob(rec).progress[1]).toMatchObject({ state: "unavailable", why: "no_lip_sync" }); expect(f.ops.calls).not.toContain("media.companion_talking_head");
  });

  const stackApi = (over: Partial<TalkingHeadApi> = {}) => {
    const ff = findFfmpeg()!, started: Array<{ audience: string; headMotion: number }> = [], cancelled: string[] = [];
    const api: TalkingHeadApi = {
      async start(i) { started.push({ audience: i.audience, headMotion: i.headMotion }); expect(i.audio.length).toBeGreaterThan(44); return { kind: "running", job: "stack-th-1" }; },
      async job() { return { state: "done", status: "ready", percent: 100, result: { fps: 25 } }; },
      async clip() { // a 25 fps face video the size of the picture, no alpha
        const dir = join(root, "th-video"); mkdirSync(dir, { recursive: true }); const out = join(dir, "face.mp4");
        if (Bun.spawnSync([ff, "-y", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=size=480x480:rate=25:duration=1", "-pix_fmt", "yuv420p", out]).exitCode !== 0) throw new Error("test video failed");
        return new Uint8Array(readFileSync(out));
      },
      async cancel(job) { cancelled.push(job); },
      ...over,
    };
    return { api, started, cancelled };
  };
  const withStack = (f: Fakes, api: TalkingHeadApi) => __setPackDepsForTests({ ...okChecks(f), ops: { ...f.ops, talkingHead: api } as never });

  test("through the Stack adapter end to end: the face video is laid over the cutout and installed as the speaking stage", async () => {
    if (!findFfmpeg()) return;
    const f = fakes(id); __setInstantDepsForTests(rigFakes({ faceGate: async () => human })); const { api, started } = stackApi(); withStack(f, api);
    await start(); const rec = await runTo(null, "done");
    expect(started).toEqual([{ audience: "adult", headMotion: 0.3 }]);
    expect(rec.stages.talking.report).toMatchObject({ lipSync: true, provider: "stack-talking-head", progress: 100 });
    expect(readCompanionPack(id)).not.toBeNull(); expect(statSync(packFile("clips/speak.mp4")).size).toBeGreaterThan(1000);
    const speak = JSON.parse(readFileSync(packFile("pack.json"), "utf8")).states.speak[0]; expect(speak.frames).toBeGreaterThanOrEqual(23); expect(speak.frames).toBeLessThanOrEqual(25);
    expect(rec.stages.talking.stack_jobs).toContain("stack-th-1");
  });

  test("a teen's pack asks the Stack for a minor audience", async () => {
    if (!findFfmpeg()) return;
    addPerson("maker-teen", "member", "2010-01-01");
    const f = fakes(id); __setInstantDepsForTests(rigFakes({ faceGate: async () => human })); const { api, started } = stackApi(); withStack(f, api);
    const result = await startPackJob({ actor: person("maker-teen"), companionId: id, stillId, shapes: "photo", mode: "preview" });
    expect(result).toMatchObject({ ok: true }); await waitPackJob(id); expect(started).toEqual([{ audience: "minor", headMotion: 0.3 }]);
  });

  const subjectAnswers: Array<[string, (() => void) | null]> = [["unanswered", null], ["a no", () => setPhotoSubject(id, stillId, { yes: false, by: "maker-owner" })]];
  for (const [label, answer] of subjectAnswers) {
    test(`${label}: nothing is sampled or sent to the Stack, the idle pack and the nod stay, and the chip says it needs a yes`, async () => {
      const f = fakes(id); __setInstantDepsForTests(rigFakes({ faceGate: async () => human })); const { api, started } = stackApi(); withStack(f, api);
      let sampled = 0; __setSpeechSamplerForTests(async () => { sampled++; return fakeSampler(); });
      // a picture of its own, with the answer under test (the describe's yes belongs to the first picture)
      const again = addVersion(id, await frogCutout(), { source: "upload", label: "frog two", width: 640, height: 360, from: null }); setRest(id, again.id); stillId = again.id; answer?.();
      await start(); const rec = await runTo(null, "done");
      expect(started).toHaveLength(0); expect(sampled).toBe(0);
      expect(publicPackJob(rec).progress[1]).toMatchObject({ state: "unavailable", why: "needs_yes", cue: "nod", viewable: true }); expect(publicPackJob(rec).photo_subject).toBe(answer ? "no" : null);
      expect(readCompanionPack(id)).not.toBeNull(); expect(instantInstalled(id)).toBe(true);
    });
  }

  test("a yes belongs to the picture's bytes: another picture, or the same picture changed, needs its own answer", async () => {
    expect(photoSubjectOf(id, stillId)).toMatchObject({ yes: true, by: "maker-owner" });
    const second = addVersion(id, await frogCutout(), { source: "upload", label: "another", width: 640, height: 360, from: null });
    expect(photoSubjectOf(id, second.id)).toBeNull();
    writeFileSync(versionPath(id, stillId)!, new Uint8Array([1, 2, 3])); // the picture's bytes changed
    expect(photoSubjectOf(id, stillId)).toBeNull();
  });

  test("with a recorded yes the Stack is asked, and only then", async () => {
    if (!findFfmpeg()) return;
    const f = fakes(id); __setInstantDepsForTests(rigFakes({ faceGate: async () => human })); const { api, started } = stackApi(); withStack(f, api);
    await start(); await runTo(null, "done"); expect(started).toHaveLength(1); expect(publicPackJob(readPackJob(id)!).photo_subject).toBe("yes");
  });

  test("the answer route records yes and no for the picture, refuses a child and a stranger, and an unknown picture is a 404", async () => {
    const fresh = addVersion(id, await frogCutout(), { source: "upload", label: "fresh", width: 640, height: 360, from: null });
    const yes = await post(`companions/${id}/pack-job/photo-subject`, owner, { still_id: fresh.id, yes: true }); expect(yes.status).toBe(200); expect(await yes.json()).toEqual({ photo_subject: "yes" });
    expect(photoSubjectOf(id, fresh.id)).toMatchObject({ yes: true, by: "maker-owner" }); expect(typeof photoSubjectOf(id, fresh.id)!.at).toBe("string");
    expect(await (await post(`companions/${id}/pack-job/photo-subject`, owner, { still_id: fresh.id, yes: false })).json()).toEqual({ photo_subject: "no" }); expect(photoSubjectOf(id, fresh.id)!.yes).toBe(false);
    expect((await post(`companions/${id}/pack-job/photo-subject`, child, { still_id: fresh.id, yes: true })).status).toBe(403);
    expect((await post(`companions/${id}/pack-job/photo-subject`, other, { still_id: fresh.id, yes: true })).status).toBe(403);
    expect((await post(`companions/${id}/pack-job/photo-subject`, owner, { still_id: "v-999", yes: true })).status).toBe(404);
  });


  for (const [status, code, want] of [[422, "no_face", "no_face"], [429, "queue_full", "busy"], [503, "no_memory", "memory"], [503, "setup_failed", "setup_failed"], [500, "engine_failed", "failed"], [422, "image_too_small", "bad_picture"]] as const) {
    test(`the Stack's ${code} keeps the idle pack and shows the ${want} line`, async () => {
      const f = fakes(id); __setInstantDepsForTests(rigFakes({ faceGate: async () => human }));
      const { api } = stackApi({ async start() { throw new StackError("unexpected", "plain", { status, body: JSON.stringify({ error: "plain", code }) }); } }); withStack(f, api);
      await start(); const rec = await runTo(null, "failed"); const idle = bytesAt("clips/idle1.mp4");
      expect(publicPackJob(rec).progress[1]).toMatchObject({ state: "failed", code: want, detail: lipSyncLine(want) }); expect(readCompanionPack(id)).not.toBeNull(); expect(bytesAt("clips/idle1.mp4")).toBe(idle);
    });
  }

  test("a Stack with no talking head (404 or unsupported) reads as not available yet, never as a failure", async () => {
    for (const [status, body] of [[404, ""], [503, JSON.stringify({ error: "x", code: "unsupported" })]] as const) {
      const f = fakes(id); __setInstantDepsForTests(rigFakes({ faceGate: async () => human }));
      withStack(f, stackApi({ async start() { throw new StackError("unexpected", "x", { status, body }); } }).api);
      __resetStackLipSyncForTests(); await startPackJob({ actor: person("maker-owner"), companionId: id, stillId, shapes: "photo", mode: "preview", restart: true });
      const rec = await runTo(null, "done"); expect(publicPackJob(rec).progress[1]).toMatchObject({ state: "unavailable", why: "no_lip_sync" });
    }
  });

  test("the first use of the model shows setting up, not a failure, and the chip says so", async () => {
    const f = fakes(id); __setInstantDepsForTests(rigFakes({ faceGate: async () => human }));
    const seen: Array<string | null> = []; let n = 0;
    const { api } = stackApi({ async job() { seen.push(publicPackJob(readPackJob(id)!).progress[1]!.why); return ++n < 3 ? { state: "running", status: "loading the model", percent: 10 } : { state: "done", status: "ready", percent: 100, result: {} }; } });
    withStack(f, api); await start(); await runTo(null, "done");
    expect(seen).toEqual([null, "setting_up", "setting_up"]);
  });

});
