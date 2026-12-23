// HOME-03 (wired): the real runPlanStep can return a typed house action. Valid and adult only; unknown kinds are dropped with a note;
// the grant is still checked by the house step; every action lands in the step log.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { resetDb } from "./reset-db";
import { createBenchPeople } from "../scripts/bench/conversationRunner";
import { createTurnSchedule } from "@/lib/schedules/turnSchedules";
import { createErrandGrant, listErrandGrants, revokeErrandGrant } from "@/lib/errandGrants";
import { createErrand, listErrands, realDeps, runDueErrands, __setPlanStepModelForTests, type ErrandDeps , type ErrandRow } from "@/lib/errands/errand";
import type { HouseToolDeps } from "@/lib/house/tool";
import type { HouseEntity } from "@/lib/house/registry";
import type { PersonRow } from "@/types";

const snap = { state: "x", brightness: null, rgb: null, percentage: null, temperature: null };
const scene: HouseEntity = { id: "scene.movie", name: "Movie night", kind: "scene", area: "p", state: "off", sensitive: null, deviceClass: null, rgb: null, brightness: null, sceneMembers: ["light.porch"] };
const porch: HouseEntity = { id: "light.porch", name: "Porch light", kind: "light", area: "p", state: "off", sensitive: null, deviceClass: null, rgb: null, brightness: null, sceneMembers: null };
const houseDeps: HouseToolDeps = {
  loadRegistry: async () => ({ ok: true, areas: [{ id: "p", name: "Porch" }], entities: [scene, porch] }), permissionsOf: () => [], brakeMode: () => "do", audit: () => {},
  undo: () => ({ id: "undo-1", expiresAt: new Date().toISOString() }), perform: async () => ({ ok: true, before: snap, after: snap, undo: null }), readState: async () => snap,
};

let owner: PersonRow;
let child: PersonRow;
beforeEach(() => {
  resetDb();
  const made = createBenchPeople();
  owner = db.select().from(people).where(eq(people.id, made.owner.id)).get() as PersonRow;
  child = db.select().from(people).where(eq(people.id, made.child.id)).get() as PersonRow;
});
afterEach(() => __setPlanStepModelForTests(null));

const reply = (body: unknown) => __setPlanStepModelForTests(async () => ({ ok: true, text: typeof body === "string" ? body : JSON.stringify(body) } as never));
const step = (person: PersonRow) => realDeps.runPlanStep!("Movie night", "Start the movie scene", [], person, null, null);

describe("the real plan step reply", () => {
  test("a valid scene reply returns a typed house action", async () => {
    reply({ result: "Asked for the scene.", house: { kind: "scene", name: "Movie night" } });
    const work = await step(owner);
    expect(work.result).toContain("Asked for the scene.");
    expect(work.house).toEqual({ kind: "scene", name: "Movie night" });
  });
  test("each kind is typed: routine, reminder, announce", async () => {
    for (const house of [{ kind: "routine", name: "Bedtime" }, { kind: "reminder", text: "Take the bins out" }, { kind: "announce", text: "Dinner is ready" }]) {
      reply({ result: "ok", house });
      expect((await step(owner)).house).toEqual(house);
    }
  });
  test("an unknown kind or an invalid shape is dropped with a recorded note", async () => {
    for (const house of [{ kind: "unlock_door", name: "Front" }, { kind: "scene" }, { kind: "scene", name: "x", extra: 1 }, "scene", 7]) {
      reply({ result: "Did the research.", house });
      const work = await step(owner);
      expect(work.house).toBeUndefined();
      expect(work.result).toContain("Did the research.");
      expect(work.result).toContain("I left out a house action I could not read");
    }
  });
  test("a child or teen owner never gets a house step", async () => {
    reply({ result: "Asked for the scene.", house: { kind: "scene", name: "Movie night" } });
    const work = await step(child);
    expect(work.house).toBeUndefined();
    expect(work.result).toContain("Only an adult can have a task act on the house.");
  });
  test("an empty {} reply and a plain-text reply still work", async () => {
    reply({});
    expect((await step(owner)).house).toBeUndefined();
    reply("Plain answer with no JSON.");
    expect(await step(owner)).toEqual({ result: "Plain answer with no JSON." });
  });
});

describe("through the task runner, with an errand grant", () => {
  const base: ErrandDeps = { allowed: async () => true, search: async () => [], compare: async () => [], plan: async () => "Start the movie scene" };
  const performed: string[] = [];
  const spy: HouseToolDeps = { ...houseDeps, perform: async (target) => { performed.push(target.id); return { ok: true, before: snap, after: snap, undo: null }; } };
  async function run(person: PersonRow, opts: { scope?: string[]; revoke?: boolean; house?: unknown } = {}) {
    performed.length = 0;
    const errand = (await createErrand(person.id, "Movie night: start the scene")) as ErrandRow;
    let grantId = "";
    if (opts.scope) {
      const made = createErrandGrant({ person: { id: owner.id, role: "owner" }, errandId: errand.id, scope: opts.scope, uses: 3 });
      if (made.ok) grantId = made.grant.id;
      if (made.ok && opts.revoke) expect(revokeErrandGrant(owner.id, grantId)).toBe(true);
    }
    reply({ result: "Asked for the scene.", house: opts.house ?? { kind: "scene", name: "Movie night" } });
    const deps: ErrandDeps = { ...base, runPlanStep: realDeps.runPlanStep, houseStep: async (p, id, args) => (await import("@/lib/errands/houseStep")).runHouseStep({ person: p, taskId: id, args, deps: { house: spy, sleep: async () => {} } }) };
    for (let i = 0; i < 3; i++) await runDueErrands(deps, new Date(Date.now() + 1000));
    return { row: listErrands(person.id)[0]!, errand };
  }
  test("no grant: the step ends needs-you, logged, nothing performed", async () => {
    const { row } = await run(owner);
    expect(row.status).toBe("waiting");
    expect(row.question).toContain("I need your okay");
    expect(row.planState?.acted?.[0]?.read_back).toBe("needs_you");
    expect(performed).toEqual([]);
  });
  test("a grant naming the scene: it runs, is logged, and one use is counted", async () => {
    const { row, errand } = await run(owner, { scope: ["Movie night"] });
    expect(performed.length).toBeGreaterThan(0);
    expect(row.planState?.acted?.[0]?.read_back).not.toBe("needs_you");
    expect(listErrandGrants(owner.id, errand.id)[0]!.uses_left).toBe(2);
  });
  test("a grant for other names: a scene outside it is needs-you and no use is counted", async () => {
    const { row, errand } = await run(owner, { scope: ["Bedtime"] });
    expect(row.planState?.acted?.[0]?.read_back).toBe("needs_you");
    expect(performed).toEqual([]);
    expect(listErrandGrants(owner.id, errand.id)[0]!.uses_left).toBe(3);
  });
  test("a revoked grant is needs-you", async () => {
    const { row } = await run(owner, { scope: ["Movie night"], revoke: true });
    expect(row.planState?.acted?.[0]?.read_back).toBe("needs_you");
    expect(performed).toEqual([]);
  });
  test("a child or teen never holds a grant and never gets a house step", async () => {
    const errand = (await createErrand(owner.id, "Movie night: start the scene")) as ErrandRow;
    expect(createErrandGrant({ person: { id: child.id, role: "child" }, errandId: errand.id, scope: ["Movie night"] }).ok).toBe(false);
    expect(createErrandGrant({ person: { id: owner.id, role: "teen" }, errandId: errand.id, scope: ["Movie night"] }).ok).toBe(false);
    // Even with a live grant on the errand, a child or teen person is refused by the house step itself.
    createErrandGrant({ person: { id: owner.id, role: "owner" }, errandId: errand.id, scope: ["Movie night"] });
    const { runHouseStep } = await import("@/lib/errands/houseStep");
    const out = await runHouseStep({ person: child, taskId: errand.id, args: { kind: "scene", name: "Movie night" }, deps: { house: spy } });
    expect(out.done).toBe(false);
    expect(out.line).toContain("Only an adult");
    expect(performed).toEqual([]);
    expect(listErrandGrants(owner.id, errand.id)[0]!.uses_left).toBe(5);
  });
  test("an empty scope, a blank name, or someone else's errand is refused", async () => {
    const errand = (await createErrand(owner.id, "Movie night: start the scene")) as ErrandRow;
    const asOwner = { id: owner.id, role: "owner" };
    expect(createErrandGrant({ person: asOwner, errandId: errand.id, scope: [] }).ok).toBe(false);
    expect(createErrandGrant({ person: asOwner, errandId: errand.id, scope: ["  "] }).ok).toBe(false);
    expect(createErrandGrant({ person: { id: child.id, role: "owner" }, errandId: errand.id, scope: ["Movie night"] }).ok).toBe(false);
  });
  test("an empty {} reply performs nothing", async () => {
    reply({});
    expect((await step(owner)).house).toBeUndefined();
  });
});

describe("unsupported unattended kinds", () => {
  test("routine, reminder and announce are refused in plain words, nothing is sent", async () => {
    const { runHouseStep } = await import("@/lib/errands/houseStep");
    for (const house of [{ kind: "routine", name: "Bedtime" }, { kind: "reminder", text: "x" }, { kind: "announce", text: "y" }]) {
      const out = await runHouseStep({ person: owner, taskId: "errand-zzzzzz", args: house, deps: { house: houseDeps } });
      expect(out.done).toBe(false);
      expect(out.line).toContain("on my own");
    }
  });
});
