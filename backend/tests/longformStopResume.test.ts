import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { db } from "@/db";
import { people } from "@/db/schema";
import { resetDb } from "./reset-db";
import { createMediaSubject } from "@/lib/mediaSubjects";
import { __setFilmEnginesForTests } from "@/lib/films/background";
import { createFilmRun, getFilmRun, listFilmRunsByParent, updateFilmRun, FILM_RESTART_LINE } from "@/lib/films/store";
import { __setStageCompleterForTests, approveStage, startProduction, writeBible, writeOutline } from "@/lib/longform/stages";
import { planStructure } from "@/lib/longform/structure";
import { produce, renderScene, isProducing } from "@/lib/longform/runner";
import type { PersonRow } from "@/types";
import { until } from "./pictureFixture";


function person(id: string): PersonRow {
  const now = new Date().toISOString();
  db.insert(people).values({ id, displayName: id, role: "adult", avatarSeed: id, source: "local", createdAt: now, updatedAt: now, hlc: "1:0:test" }).run();
  return db.select().from(people).all().find((p) => p.id === id)!;
}
const bible = { cast: [{ name: "Marlow", description: "a keeper in a yellow coat" }], locations: [{ name: "Tower", description: "a white tower" }], music: [{ name: "Theme", mood: "slow strings" }], rules: [] };
let clips: string[] = [];
function engines(failOn?: string, gate?: { wait: Promise<void> }) {
  __setFilmEnginesForTests(({ actor }) => ({ waitForIdle: async () => {}, ensureSubject: async ({ name, kind, locked }) => createMediaSubject(actor, { name, kind, look: locked }).id,
    makeStill: async ({ shot }) => `pic:${shot.id}`, makeClip: async ({ shot }) => { if (gate && clips.length === 0) await gate.wait; if (failOn && shot.id === failOn) throw new Error("boom"); clips.push(shot.id); return `clip:${shot.id}`; },
    makeMusic: async () => "music", assemble: async () => "cut" }));
}
function writer(seconds: number) {
  const p = planStructure(seconds); const keys = p.ok ? p.plan.scenes.map((s) => s.key) : [];
  __setStageCompleterForTests(async (m) => {
    const sys = m[0]!.content as string;
    if (sys.includes("treatment for")) return { ok: true, text: JSON.stringify({ title: "T", logline: "l", look: "35mm", tone: "q", summary: "s" }) };
    if (sys.includes("bible for")) return { ok: true, text: JSON.stringify(bible) };
    if (sys.includes("outline")) return { ok: true, text: JSON.stringify({ scenes: keys.map((key) => ({ key, title: key, location: "Tower", cast: ["Marlow"], beat: "b" })) }) };
    return { ok: true, text: JSON.stringify({ items: [{ kind: "action", text: "Marlow climbs." }, { kind: "line", who: "Marlow", text: "Mind the step." }] }) };
  });
}
beforeEach(() => { resetDb(); clips = []; });
afterEach(() => { __setStageCompleterForTests(null); __setFilmEnginesForTests(null); });
async function ready(owner: PersonRow, seconds: number) {
  const s = await startProduction(owner, { idea: "a keeper", seconds }); if (!s.ok) throw new Error("start");
  approveStage(owner, s.productionId, "treatment"); await writeBible(owner, s.productionId); approveStage(owner, s.productionId, "bible");
  await writeOutline(owner, s.productionId); approveStage(owner, s.productionId, "outline"); return s;
}

describe("long-form stop and boot resume", () => {
  test("stopping a production cancels the film that is running and starts no later run", async () => {
    writer(130); let release!: () => void; const gate = { wait: new Promise<void>((resolve) => { release = resolve; }) }; engines(undefined, gate);
    const owner = person("stop1"); const s = await ready(owner, 130); const p = produce(owner, s.productionId);
    await until(() => listFilmRunsByParent(owner, s.productionId).some((run) => run.state === "running"));
    const { stopProducing } = await import("@/lib/longform/runner");
    expect(stopProducing(s.productionId)).toBe(true); release(); const result = await p;
    const runs = listFilmRunsByParent(owner, s.productionId);
    expect(result.ok).toBe(false); expect(result.line).toContain("Stopped"); expect(runs[0]?.state).toBe("cancelled"); expect(runs).toHaveLength(1); expect(isProducing(s.productionId)).toBe(false);
  });
  test("a long-form run does not start while the person has another film running", async () => {
    writer(60); engines(); const owner = person("guard1"); const s = await ready(owner, 60);
    const other = createFilmRun(owner, { idea: "other", goAhead: true }); updateFilmRun(owner, other.id, { state: "running" });
    const result = await renderScene(owner, s.productionId, "scene-1");
    expect(result.ok).toBe(false); if (!result.ok) expect(result.line).toContain("already running"); expect(clips).toHaveLength(0);
  });
  test("boot resumes a production a restart interrupted, once per restart", async () => {
    writer(260); const owner = person("boot1"); const s = await ready(owner, 260); engines("scene-2-shot-1");
    expect((await produce(owner, s.productionId)).ok).toBe(false);
    const failed = listFilmRunsByParent(owner, s.productionId).find((run) => run.state === "failed")!;
    updateFilmRun(owner, failed.id, { error_line: FILM_RESTART_LINE }); engines();
    const { resumeInterruptedProductions } = await import("@/lib/longform/runner");
    expect(resumeInterruptedProductions()).toBe(1);
    await until(() => listFilmRunsByParent(owner, s.productionId).every((run) => run.state === "done"));
    expect((getFilmRun(owner, failed.id) as (typeof failed & { boot_resumes?: number }) | null)?.boot_resumes).toBe(1);
  });
  test("after two automatic resumes boot stops resuming and says so", async () => {
    writer(260); const owner = person("boot2"); const s = await ready(owner, 260); engines("scene-2-shot-1");
    expect((await produce(owner, s.productionId)).ok).toBe(false);
    const failed = listFilmRunsByParent(owner, s.productionId).find((run) => run.state === "failed")!;
    for (const run of listFilmRunsByParent(owner, s.productionId).filter((item) => item.state === "failed")) updateFilmRun(owner, run.id, { boot_resumes: 2, error_line: FILM_RESTART_LINE }); clips = []; engines();
    const { resumeInterruptedProductions } = await import("@/lib/longform/runner");
    expect(resumeInterruptedProductions()).toBe(0); expect(clips).toHaveLength(0);
    expect(getFilmRun(owner, failed.id)?.error_line).toContain("restarted twice");
  });
});
