import { beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { companionsRoutes } from "@/routes/companions";
import { OpenAPIHono } from "@hono/zod-openapi";
import { db } from "@/db";
import { people, sessions } from "@/db/schema";
import { resetDb } from "./reset-db";
import { parsePlainRule } from "@/lib/plainRuleDecision";
import { setValue } from "@/lib/settings";
import { PLAIN_RULES_KEY } from "@/settings/plainRulesKeys";
import { __reloadPersonasForTests } from "@/lib/persona";
import { __clearCompanionLookJobsForTests } from "@/lib/companionLookJobs";
import { __setKeyframesForTests } from "@/lib/pictures/keyframes";
import { addTake, takePath, saveStates, readStates, writeKeyframe, __resetCompanionStatesForTests } from "@/lib/companionStates";
import { createHouseholdCompanion, householdCompanionFolder, setHouseholdCompanionAnimation, setHouseholdCompanionAudience } from "@/lib/householdCompanions";
import { addVersion, setRest, updateSheet, approveSheet } from "@/lib/companionLook";
import { loadManifestOnly } from "@/lib/plugins";
import { __resetAgeCheckForTests, __setAgeCheckRunnerForTests } from "@/lib/pictures/ageCheck";
import { __setChildSafetyRunnerForTests } from "@/lib/pictures/laneGate";
import media from "@maipai/spec/vocab/companion-media.json";
import sharp from "sharp";

const app = new OpenAPIHono();
app.route("/api/companions", companionsRoutes);

const now = new Date().toISOString();
const dataRoot = process.env.MAIPAI_DATA_DIR!;
const companionRoot = join(dataRoot, "companions");
function addPerson(id: string) {
  db.insert(people).values({ id, displayName: id, role: "adult", avatarSeed: id, source: "local", createdAt: now, updatedAt: now, hlc: "1:0:test" }).run();
  const token = `session-${id}`;
  db.insert(sessions).values({ id: `sess-${id}`, personId: id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 60_000).toISOString(), createdAt: now }).run();
  return { id, token };
}
function request(path: string, token: string, method: string) {
  return app.request(`http://localhost/api/${path}`, { method, headers: { "content-type": "application/json", cookie: `session=${token}` } });
}
async function publishFixture(personId: string) {
  const person = addPerson(personId), loaded = loadManifestOnly("rivet");
  if (!loaded.ok || !loaded.value.companion) throw new Error("rivet fixture unavailable");
  const made = createHouseholdCompanion({ ...loaded.value.companion, display_name: `Pub ${personId}` }, { display_name: personId, person_id: person.id });
  if (!made.ok) throw new Error(made.error);
  const id = made.value.id, png = new Uint8Array(await sharp({ create: { width: 1024, height: 1024, channels: 4, background: { r: 0, g: 255, b: 0, alpha: 1 } } }).png().toBuffer());
  const rest = addVersion(id, png, { source: "upload", label: "rest", width: 1024, height: 1024, from: null }); setRest(id, rest.id);
  updateSheet(id, { views: { left: null, right: null, mouth: null }, card: { text: "fox", species: "fox", colours: ["#00FF00"] }, key: "#00FF00", state: "needs_review", approved_by: null, approved_at: null }); approveSheet(id, personId);
  const report = { ok: true, reasons: [], seconds: 3, bytes: { h264: 4, av1: null }, colour_distance: 1, area_ratio: 1, loop_gap: 0, opaque_share: { min: .5, max: .8 } };
  const makeTake = (label: string) => { const take = addTake(id, "idle", { source: "upload", label }), states = readStates(id); states.states.idle!.takes.find((row) => row.id === take.id)!.report = report; saveStates(id, states); mkdirSync(join(takePath(id, "idle", take.id, "clip.h264.mp4")!, ".."), { recursive: true }); writeFileSync(takePath(id, "idle", take.id, "clip.h264.mp4")!, label); writeFileSync(takePath(id, "idle", take.id, "still.png")!, Buffer.from(png)); return take.id; };
  const original = makeTake("original"), seed = readStates(id); seed.states.idle!.approved = original; saveStates(id, seed);
  setHouseholdCompanionAudience(id, "adult", { display_name: personId });
  __setKeyframesForTests(async () => [png]); __setAgeCheckRunnerForTests(async (images) => images.map(() => ({ ok: true as const, verdict: { people_count: 0, apparent_min_age_estimate: null, label: "none" as const, is_nude_or_sexual: false, confidence: 1 } })));
  __setChildSafetyRunnerForTests(async (images) => images.map(() => ({ ok: true as const, verdict: { is_cartoon: true, looks_like_photo: false, brand_or_licensed_character: false, violent_or_scary: false, sexual_or_romantic: false, weapons_drugs_or_alcohol: false, confidence: 1 } })));
  const live = join(householdCompanionFolder(id)!, "animation"); mkdirSync(live, { recursive: true });
  writeFileSync(join(live, "old.h264.mp4"), "old"); writeFileSync(join(live, "old.png"), Buffer.from(png)); writeFileSync(join(live, "rest.png"), Buffer.from(png));
  writeKeyframe(id, "idle", png, { source: "upload", style: "cartoon", prompt_hash: "a".repeat(64), model: null, created_at: now, edited_at: now });
  setHouseholdCompanionAnimation(id, { kind: "video", spec_version: media.version, key: "#00FF00", states: { idle: { h264: "old.h264.mp4", still: "old.png", loop: true } } });
  await request(`companions/${id}/appearance`, person.token, "GET");
  const changed = makeTake("changed"), moved = readStates(id); moved.states.idle!.approved = changed; saveStates(id, moved);
  return { ...person, person: db.select().from(people).get()!, id: made.value.id };
}

beforeEach(() => {
  resetDb();
  rmSync(companionRoot, { recursive: true, force: true });
  __reloadPersonasForTests();
  __clearCompanionLookJobsForTests();
  __resetCompanionStatesForTests();
  __setKeyframesForTests(null);
  __resetAgeCheckForTests();
  __setChildSafetyRunnerForTests(null);
});

describe("written rules on companion publishing", () => {
  test("block refuses publication; ask permits the explicit publish press", async () => {
    const fixture = await publishFixture("steer-companion-publish");
    const save = (sentence: string) => {
      const rule = parsePlainRule(sentence);
      expect(rule?.action).toBe("companion_publish");
      expect(setValue(fixture.person, `person:${fixture.person.id}`, PLAIN_RULES_KEY, JSON.stringify([{ ...rule!, words: sentence }])).ok).toBe(true);
    };
    save("never publish companions");
    expect((await request(`companions/${fixture.id}/appearance/publish`, fixture.token, "POST")).status).toBe(403);
    save("ask me before sharing a companion");
    expect((await request(`companions/${fixture.id}/appearance/publish`, fixture.token, "POST")).status).toBe(200);
  });

  test("companion wording is specific to publication and sharing", () => {
    expect(parsePlainRule("never publish companions")?.action).toBe("companion_publish");
    expect(parsePlainRule("ask me before sharing a companion")?.action).toBe("companion_publish");
    expect(parsePlainRule("never publish the family calendar")).toBeNull();
  });
});
