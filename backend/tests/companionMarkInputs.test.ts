// Mark by hand: the route that finds (or guesses) the mouth and eyes of the approved picture, and the pack-job input the marked boxes arrive in.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { OpenAPIHono } from "@hono/zod-openapi";
import { createHash } from "node:crypto";
import { rmSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people, sessions } from "@/db/schema";
import { companionsRoutes } from "@/routes/companions";
import { createHouseholdCompanion, setHouseholdCompanionAudience, setHouseholdCompanionStatus } from "@/lib/householdCompanions";
import { loadManifestOnly } from "@/lib/plugins";
import { __reloadPersonasForTests } from "@/lib/persona";
import { addVersion, approveSheet, setRest, updateSheet } from "@/lib/companionLook";
import { __resetCompanionStatesForTests } from "@/lib/companionStates";
import { __setAgeCheckRunnerForTests, __resetAgeCheckForTests, type AgeVerdict, type ImageCheck } from "@/lib/pictures/ageCheck";
import { __setChildSafetyRunnerForTests, type ChildSafetyCheck } from "@/lib/pictures/laneGate";
import { REAL_INSTANT_DEPS } from "@/lib/companionRig/instantPack";
import { __setInstantDepsForTests, __clearPackJobsForTests, __setFindInputsDepsForTests, PACK_BAD_BOX_LINE, PACK_NO_MOUTH_BOX_LINE, PACK_NO_MOUTH_FULL_LINE, readPackJob, startPackJob, waitPackJob } from "@/lib/companionPackMaker";
import { __setKeyframesForTests } from "@/lib/pictures/keyframes";
import type { PersonRow } from "@/types";
import { resetDb } from "./reset-db";

const app = new OpenAPIHono();
app.route("/api/companions", companionsRoutes);
const now = new Date().toISOString();
const root = join(process.env.MAIPAI_DATA_DIR!, "companions");
const fixture = loadManifestOnly("rivet");
if (!fixture.ok || !fixture.value.companion) throw new Error("rivet fixture is unavailable");
const fixtureCompanion = fixture.value.companion;
const okVerdict = (): ImageCheck => ({ ok: true, verdict: { people_count: 1, apparent_min_age_estimate: 30, label: "adult", is_nude_or_sexual: false, confidence: 1 } as AgeVerdict });
const cartoon: ChildSafetyCheck = { ok: true, verdict: { is_cartoon: true, looks_like_photo: false, brand_or_licensed_character: false, violent_or_scary: false, sexual_or_romantic: false, weapons_drugs_or_alcohol: false, real_person_likeness: false } } as never;

const FACE = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400"><ellipse cx="200" cy="150" rx="170" ry="110" fill="#4caf50"/><circle cx="140" cy="95" r="30" fill="#fafafa"/><circle cx="260" cy="95" r="30" fill="#fafafa"/><circle cx="140" cy="99" r="10" fill="#101010"/><circle cx="260" cy="99" r="10" fill="#101010"/><rect x="110" y="158" width="180" height="14" rx="7" fill="#1a0a0a"/></svg>`;
const BLOB = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400"><ellipse cx="200" cy="200" rx="170" ry="150" fill="#4caf50"/></svg>`;

function addPerson(id: string, role: string, birthdate?: string) {
  db.insert(people).values({ id, displayName: id, role, avatarSeed: id, source: "local", createdAt: now, updatedAt: now, hlc: "1:0:test", ...(birthdate ? { birthdate } : {}) } as never).run();
  const token = `session-${id}`;
  db.insert(sessions).values({ id: `sess-${id}`, personId: id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 60_000).toISOString(), createdAt: now }).run();
  return token;
}
const person = (id: string): PersonRow => db.select().from(people).where(eq(people.id, id)).get() as PersonRow;
const post = (path: string, token: string, body: unknown) => app.request(`http://localhost/api/${path}`, { method: "POST", headers: { cookie: `session=${token}`, "content-type": "application/json" }, body: JSON.stringify(body) });

let owner: string, child: string, other: string, id: string, stillId: string;
async function setupWith(svg: string) {
  const made = createHouseholdCompanion({ ...fixtureCompanion, display_name: "Mark fox" }, { display_name: "Author", person_id: "mark-owner" });
  if (!made.ok) throw new Error(made.error);
  id = made.value.id;
  setHouseholdCompanionAudience(id, "adult", { display_name: "Admin" }); setHouseholdCompanionStatus(id, "ready"); __reloadPersonasForTests();
  const png = new Uint8Array(await sharp(Buffer.from(svg)).png().toBuffer());
  const rest = addVersion(id, png, { source: "upload", label: "rest", width: 400, height: 400, from: null }); setRest(id, rest.id);
  updateSheet(id, { views: { left: null, right: null, mouth: null }, card: { text: "a frog", species: "frog", colours: ["#4CAF50"] }, key: "#00FF00", state: "needs_review", approved_by: null, approved_at: null } as never); approveSheet(id, "Author");
  stillId = rest.id;
}
beforeEach(async () => {
  resetDb(); rmSync(root, { recursive: true, force: true }); __resetCompanionStatesForTests(); __clearPackJobsForTests();
  owner = addPerson("mark-owner", "owner"); child = addPerson("mark-child", "child", "2018-01-01"); other = addPerson("mark-other", "member", "1990-01-01");
  __setKeyframesForTests(async () => [new Uint8Array([7])]);
  __setAgeCheckRunnerForTests(async (images) => images.map(() => okVerdict())); __setChildSafetyRunnerForTests(async (images) => images.map(() => cartoon) as never);
});
afterEach(() => { __setKeyframesForTests(null); __setInstantDepsForTests(null); __setFindInputsDepsForTests(null); __clearPackJobsForTests(); __resetAgeCheckForTests(); __setChildSafetyRunnerForTests(null); rmSync(root, { recursive: true, force: true }); __resetCompanionStatesForTests(); });

describe("find-inputs: where the mouth and eyes are, or a guess to move", () => {
  const find = (token = owner, still = stillId) => post(`companions/${id}/pack-job/find-inputs`, token, { still_id: still });
  test("a clear drawn face is found: boxes in the picture's pixels, no marking needed", async () => {
    await setupWith(FACE); __setFindInputsDepsForTests({ landmarks: async () => ({ kind: "ok", landmarks: null }) });
    const res = await find(); expect(res.status).toBe(200);
    const body = await res.json() as { status: string; width: number; height: number; mouth: { x: number; y: number; w: number; h: number }; eyes: { left: { x: number }; right: { x: number } }; reason: string | null };
    expect(body.status).toBe("found"); expect([body.width, body.height]).toEqual([400, 400]); expect(body.reason).toBeNull();
    expect(Math.abs(body.mouth.x - 110)).toBeLessThan(12); expect(body.eyes.left.x).toBeLessThan(body.eyes.right.x);
  });
  test("a face nothing can place needs marking at once: one vision call at most, a plain reason and boxes inside the picture", async () => {
    await setupWith(BLOB);
    let calls = 0;
    __setFindInputsDepsForTests({ landmarks: async () => ({ kind: "down" }), vision: async () => { calls++; return { kind: "ok", text: JSON.stringify({ face_found: true, mouth: { x: 0.3, y: 0.1, w: 0.4, h: 0.04 }, eyes: [] }) }; } });
    const t0 = Date.now(); const res = await find(); const ms = Date.now() - t0;
    const body = await res.json() as { status: string; reason: string; mouth: { x: number; y: number; w: number; h: number }; eyes: { left: { x: number; w: number }; right: { x: number; w: number } } };
    expect(body.status).toBe("needs_marking"); expect(calls).toBeLessThanOrEqual(1); expect(ms).toBeLessThan(3000);
    expect(body.reason).toMatch(/by hand/i);
    for (const b of [body.mouth, body.eyes.left, body.eyes.right] as { x: number; y: number; w: number; h: number }[]) { expect(b.x).toBeGreaterThanOrEqual(0); expect(b.x + b.w).toBeLessThanOrEqual(400); }
  });
  test("PS-6: a face finder that could not be reached never says no face was found; one that answered no face keeps the old line", async () => {
    await setupWith(BLOB);
    __setFindInputsDepsForTests({ landmarks: async () => ({ kind: "down" }), vision: async () => ({ kind: "down" }) });
    const unreachable = await (await find()).json() as { status: string; reason: string };
    expect(unreachable.status).toBe("needs_marking"); expect(unreachable.reason).toContain("The computer is busy or restarting, try again in a minute"); expect(unreachable.reason).not.toMatch(/no face was found/i);
    __setFindInputsDepsForTests({ landmarks: async () => ({ kind: "ok", landmarks: null }), vision: async () => ({ kind: "ok", text: JSON.stringify({ face_found: false }) }) });
    const answered = await (await find()).json() as { status: string; reason: string };
    expect(answered.status).toBe("needs_marking"); expect(answered.reason).toMatch(/no face was found/i); expect(answered.reason).not.toMatch(/busy or restarting/);
  });
  test("a vision role that is down never holds it up", async () => {
    await setupWith(BLOB); __setFindInputsDepsForTests({ landmarks: async () => ({ kind: "down" }), vision: async () => ({ kind: "down" }) });
    expect(((await (await find()).json()) as { status: string }).status).toBe("needs_marking");
  });
  test("a photo of a person is placed by the face tools: status photo, nothing to mark, no vision call", async () => {
    await setupWith(FACE); let calls = 0;
    __setFindInputsDepsForTests({ landmarks: async () => ({ kind: "ok", landmarks: { leftEye: [[1, 1]], rightEye: [[2, 2]], outerLips: [[3, 3]] } as never }), vision: async () => { calls++; return { kind: "down" }; } });
    expect(await (await find()).json()).toMatchObject({ status: "photo", mouth: null, eyes: null }); expect(calls).toBe(0);
  });
  test("a child, a member who is not the author, a missing picture are refused plainly", async () => {
    await setupWith(FACE); __setFindInputsDepsForTests({ landmarks: async () => ({ kind: "down" }) });
    expect((await find(child)).status).toBeGreaterThanOrEqual(403);
    expect((await find(other)).status).toBe(403);
    const none = await find(owner, "nope"); expect(none.status).toBe(422); expect(((await none.json()) as { error: string }).error.length).toBeGreaterThan(10);
  });
});

describe("pack-job: the marked boxes", () => {
  const start = (body: Record<string, unknown>, token = owner) => post(`companions/${id}/pack-job`, token, { still_id: stillId, shapes: "stylised", mode: "preview", ...body });
  test("boxes outside the picture, too small or malformed are refused with the plain line, nothing starts", async () => {
    await setupWith(FACE);
    for (const box of [[-5, 10, 50, 50], [380, 10, 50, 50], [10, 390, 50, 50], [10, 10, 4, 50], [10, 10, 50, 6]]) {
      const res = await start({ box }); expect(res.status).toBe(422); expect(((await res.json()) as { error: string }).error).toBe(PACK_BAD_BOX_LINE);
    }
    const bad = await start({ box: [10, 10, 50, 50], eyes: { left: [[1, 1], [2, 2], [900, 5]], right: [[5, 5], [6, 6], [7, 7]] } }); expect(bad.status).toBe(422);
    const short = await start({ box: [10, 10, 50] }); expect(short.status).toBe(422); expect(((await short.json()) as { error: string }).error).toMatch(/mouth box/i);
    expect(readPackJob(id)).toBeNull();
  });
  test("a marked mouth and eyes are stored and used instead of finding", async () => {
    await setupWith(FACE);
    const eyes = { left: [[110, 95], [140, 65], [170, 95], [140, 125]], right: [[230, 95], [260, 65], [290, 95], [260, 125]] };
    let finderCalls = 0;
    __setInstantDepsForTests({ ...REAL_INSTANT_DEPS, findMouthAndEyes: async () => { finderCalls++; return { ok: false, code: "no_face", reason: "x", transient: false }; } });
    const res = await start({ box: [110, 155, 180, 24], eyes }); expect(res.status).toBe(202);
    const body = await res.json() as { box: number[]; eyes: unknown; no_mouth: boolean };
    expect(body.box).toEqual([110, 155, 180, 24]); expect(body.eyes).toEqual(eyes); expect(body.no_mouth).toBe(false);
    await waitPackJob(id);
    expect(finderCalls).toBe(0); // both were marked: nothing was looked for
    expect(readPackJob(id)?.instant?.cue).toBe("mouth");
  });
  test("no mouth: eyes alone are stored, the box is null and the job knows; a box with it, or the full set, is refused plainly", async () => {
    await setupWith(FACE);
    const eyes = { left: [[110, 95], [140, 65], [170, 95]], right: [[230, 95], [260, 65], [290, 95]] };
    const ok = await start({ no_mouth: true, eyes }); expect(ok.status).toBe(202);
    expect(await ok.json()).toMatchObject({ box: null, no_mouth: true, eyes });
    await waitPackJob(id);
    expect(readPackJob(id)?.instant?.cue).toBe("pulse"); // it speaks with the gentle body pulse
    __clearPackJobsForTests();
    const both = await start({ no_mouth: true, box: [110, 155, 180, 24], restart: true }); expect(both.status).toBe(422); expect(((await both.json()) as { error: string }).error).toBe(PACK_NO_MOUTH_BOX_LINE);
    const full = await start({ no_mouth: true, mode: "full", restart: true }); expect(full.status).toBe(422); expect(((await full.json()) as { error: string }).error).toBe(PACK_NO_MOUTH_FULL_LINE);
    const photo = await post(`companions/${id}/pack-job`, owner, { still_id: stillId, shapes: "photo", no_mouth: true, restart: true }); expect(photo.status).toBe(422);
  });
  test("direct start keeps the same refusal (the maker, not only the route)", async () => {
    await setupWith(FACE);
    expect(await startPackJob({ actor: person("mark-owner"), companionId: id, stillId, shapes: "stylised", mode: "preview", box: [390, 10, 50, 50] })).toMatchObject({ ok: false, status: 422, error: PACK_BAD_BOX_LINE });
  });
});
