// HOME-03: a task step acts on the house only inside a grant, counts one use however many tries, and shows its read-back.
import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { resetDb } from "./reset-db";
import { TestClient } from "./client";
import { createBenchPeople } from "../scripts/bench/conversationRunner";
import { createTurnSchedule } from "@/lib/schedules/turnSchedules";
import { createGrant, listGrantUses, listGrants } from "@/lib/taskGrants";
import { runHouseStep, NEEDS_CARD_LINE } from "@/lib/errands/houseStep";
import { createErrand, listErrands, runDueErrands, type ErrandDeps } from "@/lib/errands/errand";
import type { HouseToolDeps } from "@/lib/house/tool";
import type { HouseActionResult, StateSnapshot } from "@/lib/house/act";
import type { HouseEntity } from "@/lib/house/registry";
import type { PersonRow } from "@/types";

const snap = (state: string): StateSnapshot => ({ state, brightness: null, rgb: null, percentage: null, temperature: null });
const entity = (id: string, name: string, kind: HouseEntity["kind"], extra: Partial<HouseEntity> = {}): HouseEntity => ({ id, name, kind, area: "p", state: "off", sensitive: null, deviceClass: null, rgb: null, brightness: null, sceneMembers: null, ...extra });
const entities = [entity("scene.movie", "Movie night", "scene", { sceneMembers: ["light.porch"] }), entity("light.porch", "Porch light", "light"), entity("lock.front", "Front door", "lock", { sensitive: "lock" })];
const sceneOk: HouseActionResult = { ok: true, before: snap("x"), after: snap("x"), undo: null };

let owner: PersonRow;
let child: PersonRow;
let taskId = "";
function house(results: HouseActionResult[]) {
  const queue = [...results];
  const calls: string[] = [];
  const deps: HouseToolDeps = {
    loadRegistry: async () => ({ ok: true, areas: [{ id: "p", name: "Porch" }], entities }), permissionsOf: () => [], brakeMode: () => "do", audit: () => {},
    undo: () => ({ id: "undo-1", expiresAt: new Date().toISOString() }),
    perform: async (target, act) => { calls.push(`${target.id}:${act.name}`); return queue.shift() ?? sceneOk; }, readState: async () => snap("off"),
  };
  return { deps: { house: deps, sleep: async () => {} }, calls };
}
const scene = { action: "activate", targets: [{ name: "Movie night", kind: "scene" }] };

beforeEach(() => {
  resetDb();
  const made = createBenchPeople();
  owner = db.select().from(people).where(eq(people.id, made.owner.id)).get() as PersonRow;
  child = db.select().from(people).where(eq(people.id, made.child.id)).get() as PersonRow;
  const task = createTurnSchedule({ person: { id: owner.id, role: "owner" }, text: "Movie night at nine", time: "21:00", days: [5] });
  if (!task.ok) throw new Error(task.text);
  taskId = task.task.id;
});

describe("a task step on the house", () => {
  test("inside a house_scene grant it runs unattended, notes that a scene cannot be read back, and uses one", async () => {
    createGrant({ person: { id: owner.id, role: "owner" }, taskId, grant: { kind: "house_scene", uses: 3 } });
    const h = house([sceneOk]);
    const result = await runHouseStep({ person: owner, taskId, args: scene, deps: h.deps });
    expect(result).toMatchObject({ done: true, read_back: "skipped" });
    expect(result.line).toContain("cannot be read back");
    expect(h.calls).toEqual(["scene.movie:activate"]);
    expect(listGrants(owner.id, taskId)[0]!.uses_left).toBe(2);
    expect(listGrantUses(owner.id, taskId)).toHaveLength(1);
  });
  test("without a grant nothing is sent and the step ends needs-you", async () => {
    const h = house([sceneOk]);
    expect(await runHouseStep({ person: owner, taskId, args: scene, deps: h.deps })).toEqual({ done: false, line: NEEDS_CARD_LINE, read_back: "needs_you" });
    expect(h.calls).toEqual([]);
  });
  test("a retry after a failed first try counts the grant use once, not twice", async () => {
    createGrant({ person: { id: owner.id, role: "owner" }, taskId, grant: { kind: "house_scene", uses: 3 } });
    const h = house([{ ok: false, kind: "unreachable" }, sceneOk]);
    expect((await runHouseStep({ person: owner, taskId, args: scene, deps: h.deps })).done).toBe(true);
    expect(h.calls).toHaveLength(2);
    expect(listGrants(owner.id, taskId)[0]!.uses_left).toBe(2);
    expect(listGrantUses(owner.id, taskId)).toHaveLength(1);
  });
  test("a scene that stays unreachable ends needs-you in plain words, still one use", async () => {
    createGrant({ person: { id: owner.id, role: "owner" }, taskId, grant: { kind: "house_scene", uses: 3 } });
    const h = house([{ ok: false, kind: "unreachable" }, { ok: false, kind: "unreachable" }]);
    const result = await runHouseStep({ person: owner, taskId, args: scene, deps: h.deps });
    expect(result).toMatchObject({ done: false, read_back: "needs_you" });
    expect(result.line).toContain("could not reach");
    expect(listGrants(owner.id, taskId)[0]!.uses_left).toBe(2);
  });
  test("a lock or unlock keeps the card even when the task holds a grant", async () => {
    createGrant({ person: { id: owner.id, role: "owner" }, taskId, grant: { kind: "house_scene" } });
    const h = house([sceneOk]);
    for (const action of ["unlock", "lock"]) {
      expect(await runHouseStep({ person: owner, taskId, args: { action, targets: [{ name: "Front door", kind: "lock" }] }, deps: h.deps })).toMatchObject({ done: false, read_back: "needs_you" });
    }
    expect(h.calls).toEqual([]);
    expect(listGrants(owner.id, taskId)[0]!.uses_left).toBe(5);
  });
  test("a child cannot run it", async () => {
    createGrant({ person: { id: owner.id, role: "owner" }, taskId, grant: { kind: "house_scene" } });
    const h = house([sceneOk]);
    expect(await runHouseStep({ person: child, taskId, args: scene, deps: h.deps })).toMatchObject({ done: false, read_back: "needs_you" });
    expect(h.calls).toEqual([]);
  });
});

describe("the task page record", () => {
  async function adult() {
    await new TestClient().post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    return db.select().from(people).get()!;
  }
  const base: Omit<ErrandDeps, "houseStep"> = { allowed: async () => true, search: async () => [], compare: async () => [], plan: async () => "Turn on the porch light\nSay what happened" };
  test("a done step keeps its read-back line beside the step", async () => {
    resetDb();
    const person = await adult();
    if (typeof (await createErrand(person.id, "Research the porch light schedule")) === "string") throw new Error("not made");
    const deps: ErrandDeps = { ...base, runPlanStep: async (_g, step) => (step.startsWith("Turn on") ? { result: "Asked for the light.", house: { action: "turn_on" } } : { result: "ok" }), houseStep: async () => ({ done: true, line: "I turned on the porch light and checked that it shows the new state.", read_back: "verified" }) };
    for (let i = 0; i < 5; i++) await runDueErrands(deps);
    const row = listErrands(person.id)[0]!;
    expect(row.planState?.acted).toEqual([{ step: 0, line: "I turned on the porch light and checked that it shows the new state.", read_back: "verified" }]);
    expect(row.status).toBe("done");
  });
  test("a step that needs you waits with the plain line as its question and sends nothing more", async () => {
    resetDb();
    const person = await adult();
    if (typeof (await createErrand(person.id, "Research the porch light schedule")) === "string") throw new Error("not made");
    const deps: ErrandDeps = { ...base, runPlanStep: async () => ({ result: "x", house: { action: "turn_on" } }), houseStep: async () => ({ done: false, line: "I turned on the porch light but it still shows off.", read_back: "needs_you" }) };
    for (let i = 0; i < 3; i++) await runDueErrands(deps);
    const row = listErrands(person.id)[0]!;
    expect(row.status).toBe("waiting");
    expect(row.question).toBe("I turned on the porch light but it still shows off.");
    expect(row.planState?.acted?.[0]).toMatchObject({ step: 0, read_back: "needs_you" });
    expect(row.planState?.progress).toBe(0);
  });
});
