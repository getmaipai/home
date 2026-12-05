import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { db } from "@/db";
import { people } from "@/db/schema";
import { resetDb } from "./reset-db";
import { createMediaSubject } from "@/lib/mediaSubjects";
import { __setFilmEnginesForTests } from "@/lib/films/background";
import { getFilmRun, listFilmRunsByParent } from "@/lib/films/store";
import { __setStageCompleterForTests, approveStage, startProduction, writeBible, writeOutline } from "@/lib/longform/stages";
import { planStructure } from "@/lib/longform/structure";
import { planFor, produce } from "@/lib/longform/runner";
import type { Bible, Outline, Treatment } from "@/lib/longform/stages";
import type { ShotList } from "@/lib/longform/scripts";
import type { PersonRow } from "@/types";

const bible = (names: string[]): Bible => ({ cast: names.map((name) => ({ name, description: `${name} description` })), locations: [], music: [], rules: [] });
const scene = (cast: string[]): Outline["scenes"][number] => ({ key: "scene-1", title: "Scene", location: "Tower", cast, beat: "A beat" });
const treatment: Treatment = { title: "Film", logline: "A logline", look: "35mm", tone: "quiet", summary: "A summary" };
const shot = (still: string, who?: string): ShotList["shots"][number] => ({ id: "shot-1", framing: "wide", still, motion: "moves", seconds: 5, ...(who ? { who } : {}) });
const makePlan = (shots: ShotList["shots"], cast: string[], entryCast: string[] = [], savedSubjects: Array<{ id: string; name: string }> = []) => planFor(shots, treatment, bible(cast), scene(entryCast), "", { first: false, last: false }, savedSubjects);

beforeEach(() => resetDb());
afterEach(() => { __setStageCompleterForTests(null); __setFilmEnginesForTests(null); });

describe("long-form retry and cast matching", () => {
  test("a character is matched regardless of case and only as a whole word", () => {
    const plan = makePlan([shot("MARLOW climbs the tower."), shot("iris waits below.")], ["Marlow", "Iris", "Mar"]);
    expect(plan.cast.map((item) => item.name)).toEqual(["Marlow", "Iris"]);
  });

  test("a speaker named in who is cast even when the still does not name them", () => {
    const plan = makePlan([shot("A wide shot of the tower.", "Iris")], ["Marlow", "Iris"]);
    expect(plan.cast.map((item) => item.name)).toEqual(["Iris"]);
  });

  test("binds each planned shot to its matched saved cast subject", () => {
    const plan = makePlan([shot("Marlow climbs."), shot("A tower view.", "Iris")], ["Marlow", "Iris"], [], [{ id: "subject-marlow", name: "Marlow" }, { id: "subject-iris", name: "Iris" }]);
    expect(plan.shots.map((entry) => entry.subject_ids)).toEqual([["subject-marlow"], ["subject-iris"]]);
  });

  test("each shot's dialogue keeps its speaker and the treatment look becomes the film style", () => {
    const shots = [
      { ...shot("A wide shot of the tower.", "Marlow"), line: "Mind the step." },
      { ...shot("A close shot of the door.", "Iris"), line: "I see it." },
    ];
    const plan = makePlan(shots, ["Marlow", "Iris"]);
    expect((plan as typeof plan & { style_sentence?: string }).style_sentence).toBe("35mm");
    expect(plan.shots.map((entry) => entry.lines)).toEqual([
      [{ speaker: "Marlow", text: "Mind the step." }],
      [{ speaker: "Iris", text: "I see it." }],
    ]);
    expect(plan.shots.every((entry) => !entry.line)).toBe(true);
  });

  test("when no shot names anyone, the scene's outline cast is used, then the first character", () => {
    expect(makePlan([shot("A tower at dawn.")], ["Marlow", "Iris"], ["Iris"]).cast.map((item) => item.name)).toEqual(["Iris"]);
    expect(makePlan([shot("A tower at dawn.")], ["Marlow", "Iris"], []).cast.map((item) => item.name)).toEqual(["Marlow"]);
  });

  test("Resume continues the failed run for a part instead of creating a second run", async () => {
    const owner = person("retry-cast"); writer(260);
    const s = await ready(owner, 260); engines("scene-2-shot-1");
    const first = await produce(owner, s.productionId);
    expect(first.ok).toBe(false);
    const failed = listFilmRunsByParent(owner, s.productionId).find((run) => run.state === "failed")!;
    const productionId = failed.production_id;
    engines(); await produce(owner, s.productionId);
    expect(getFilmRun(owner, failed.id)?.state).toBe("done");
    expect(getFilmRun(owner, failed.id)?.production_id).toBe(productionId);
    expect(listFilmRunsByParent(owner, s.productionId)).toHaveLength(s.structure.totalRuns);
  });
});

function person(id: string): PersonRow {
  const now = new Date().toISOString();
  db.insert(people).values({ id, displayName: id, role: "adult", avatarSeed: id, source: "local", createdAt: now, updatedAt: now, hlc: "1:0:test" }).run();
  return db.select().from(people).all().find((p) => p.id === id)!;
}
const fullBible = { cast: [{ name: "Marlow", description: "a keeper in a yellow coat" }], locations: [{ name: "Tower", description: "a white tower" }], music: [{ name: "Theme", mood: "slow strings" }], rules: [] };
function engines(failOn?: string) {
  __setFilmEnginesForTests(({ actor }) => ({ waitForIdle: async () => {}, ensureSubject: async ({ name, kind, locked }) => createMediaSubject(actor, { name, kind, look: locked }).id,
    makeStill: async ({ shot }) => `pic:${shot.id}`, makeClip: async ({ shot }) => { if (failOn && shot.id === failOn) throw new Error("boom"); return `clip:${shot.id}`; },
    makeMusic: async () => "music", assemble: async () => "cut" }));
}
function writer(seconds: number) {
  const p = planStructure(seconds); const keys = p.ok ? p.plan.scenes.map((s) => s.key) : [];
  __setStageCompleterForTests(async (m) => {
    const sys = m[0]!.content as string;
    if (sys.includes("treatment for")) return { ok: true, text: JSON.stringify({ title: "T", logline: "l", look: "35mm", tone: "q", summary: "s" }) };
    if (sys.includes("bible for")) return { ok: true, text: JSON.stringify(fullBible) };
    if (sys.includes("outline")) return { ok: true, text: JSON.stringify({ scenes: keys.map((key) => ({ key, title: key, location: "Tower", cast: ["Marlow"], beat: "b" })) }) };
    return { ok: true, text: JSON.stringify({ items: [{ kind: "action", text: "Marlow climbs." }, { kind: "line", who: "Marlow", text: "Mind the step." }] }) };
  });
}
async function ready(owner: PersonRow, seconds: number) {
  const s = await startProduction(owner, { idea: "a keeper", seconds }); if (!s.ok) throw new Error("start");
  approveStage(owner, s.productionId, "treatment"); await writeBible(owner, s.productionId); approveStage(owner, s.productionId, "bible");
  await writeOutline(owner, s.productionId); approveStage(owner, s.productionId, "outline");
  return s;
}
