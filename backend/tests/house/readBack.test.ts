// HOME-03: an unattended house step is done only when the device reads back as intended.
import { describe, expect, test } from "bun:test";
import { runHouseTool, type HouseToolDeps } from "@/lib/house/tool";
import { READ_BACK_RETRY_MS } from "@/lib/house/readBack";
import type { HouseActionInput, HouseActionResult, StateSnapshot } from "@/lib/house/act";
import type { HouseArea, HouseEntity } from "@/lib/house/registry";
import type { PersonRow } from "@/types";

const areas: HouseArea[] = [{ id: "p", name: "Porch" }];
const entity = (id: string, name: string, kind: HouseEntity["kind"], extra: Partial<HouseEntity> = {}): HouseEntity => ({ id, name, kind, area: "p", state: "off", sensitive: null, deviceClass: null, rgb: null, brightness: null, sceneMembers: null, ...extra });
const entities: HouseEntity[] = [
  entity("light.porch", "Porch light", "light"),
  entity("scene.movie", "Movie night", "scene", { sceneMembers: ["light.porch"] }),
  entity("scene.leaving", "Leaving", "scene", { sceneMembers: ["lock.front"] }),
  entity("lock.front", "Front door", "lock", { sensitive: "lock" }),
  entity("cover.garage", "Garage", "cover", { sensitive: "garage" }),
];
const owner = { id: "owner-1", role: "owner" } as PersonRow;
const snap = (state: string): StateSnapshot => ({ state, brightness: null, rgb: null, percentage: null, temperature: null });
const good: HouseActionResult = { ok: true, before: snap("off"), after: snap("on"), undo: { name: "turn_off" } };

function setup(results: HouseActionResult[], seen: string | null = "off") {
  const performed: Array<[string, string]> = [];
  const sleeps: number[] = [];
  const queue = [...results];
  const deps: HouseToolDeps = {
    loadRegistry: async () => ({ ok: true, areas, entities }), permissionsOf: () => [], brakeMode: () => "do", audit: () => {},
    undo: () => ({ id: "undo-1", expiresAt: new Date().toISOString() }),
    perform: async (target: HouseEntity, act: HouseActionInput) => { performed.push([target.id, act.name]); return queue.shift() ?? good; },
    readState: async () => (seen === null ? null : snap(seen)),
  };
  return { deps, performed, sleeps, sleep: async (ms: number) => { sleeps.push(ms); } };
}
const step = (s: ReturnType<typeof setup>, args: Record<string, unknown>, extra: { band?: "adult" | "teen" | "child"; role?: string } = {}) =>
  runHouseTool({ actor: { ...owner, role: extra.role ?? "owner" } as PersonRow, band: extra.band ?? "adult", args, callId: "step-1", approved: true, unattended: { sleep: s.sleep }, deps: s.deps });
const said = (o: { result?: { reply?: { text?: string } }; userMessage?: string }) => o.result?.reply?.text ?? o.userMessage ?? "";
const light = (action = "turn_on") => ({ action, targets: [{ name: "Porch light", kind: "light" }] });

describe("read-back of an unattended house step", () => {
  test("a matching read-back finishes the step with no retry and records the check", async () => {
    const s = setup([good]);
    const out = await step(s, light());
    expect(out.status).toBe("succeeded");
    expect(s.performed).toHaveLength(1);
    expect(s.sleeps).toEqual([]);
    expect((out.result?.data as { read_back: { status: string }[] }).read_back.map((entry) => entry.status)).toEqual(["verified"]);
  });
  test("a mismatch retries once after 5 s, then ends needs-you in plain words", async () => {
    const s = setup([{ ok: false, kind: "not_confirmed" }, { ok: false, kind: "not_confirmed" }], "off");
    const out = await step(s, light());
    expect(s.performed).toHaveLength(2);
    expect(s.sleeps).toEqual([READ_BACK_RETRY_MS]);
    expect(READ_BACK_RETRY_MS).toBe(5000);
    expect(out.status).toBe("failed");
    expect(said(out)).toBe("I turned on the porch light but it still shows off.");
  });
  test("a mismatch that clears on the retry finishes the step", async () => {
    const s = setup([{ ok: false, kind: "not_confirmed" }, good]);
    const out = await step(s, light());
    expect(out.status).toBe("succeeded");
    expect(s.performed).toHaveLength(2);
    expect(s.sleeps).toEqual([5000]);
  });
  test("an unreachable device is retried once, then ends needs-you without claiming it worked", async () => {
    const s = setup([{ ok: false, kind: "unreachable" }, { ok: false, kind: "timeout" }]);
    const out = await step(s, light());
    expect(s.performed).toHaveLength(2);
    expect(out.status).toBe("failed");
    expect(said(out)).toBe("I tried to turn on the porch light but could not reach it, so I stopped.");
  });
  test("a refusal from the device is not retried", async () => {
    const s = setup([{ ok: false, kind: "refused" }]);
    const out = await step(s, light());
    expect(s.performed).toHaveLength(1);
    expect(s.sleeps).toEqual([]);
    expect(out.status).toBe("failed");
  });
  test("a mismatch whose state cannot be read still says it could not confirm", async () => {
    const s = setup([{ ok: false, kind: "not_confirmed" }, { ok: false, kind: "not_confirmed" }], null);
    expect(said(await step(s, light()))).toBe("I turned on the porch light but I could not confirm that it changed.");
  });
  test("a scene cannot be read back: the step runs, and the reply says the check was skipped", async () => {
    const s = setup([{ ok: true, before: snap("2026-12-23"), after: snap("2026-12-23"), undo: null }]);
    const out = await step(s, { action: "activate", targets: [{ name: "Movie night", kind: "scene" }] });
    expect(out.status).toBe("succeeded");
    expect(said(out)).toContain("a scene cannot be read back");
    expect((out.result?.data as { read_back: { status: string }[] }).read_back[0]!.status).toBe("skipped");
  });
});

describe("what an unattended step never does", () => {
  test.each([
    ["unlock the front door", { action: "unlock", targets: [{ name: "Front door", kind: "lock" }] }],
    ["lock the front door", { action: "lock", targets: [{ name: "Front door", kind: "lock" }] }],
    ["open the garage", { action: "open", targets: [{ name: "Garage", kind: "cover" }] }],
    ["run a scene that holds a lock", { action: "activate", targets: [{ name: "Leaving", kind: "scene" }] }],
    ["restart Home Assistant", { action: "restart_core" }],
  ])("%s still needs the card", async (_label, args) => {
    const s = setup([good]);
    const out = await runHouseTool({ actor: { ...owner, role: "owner", canRestartServer: true } as PersonRow, band: "adult", args, callId: "step-2", approved: true, unattended: { sleep: s.sleep }, deps: s.deps });
    expect(s.performed).toHaveLength(0);
    expect(out.status).toBe("rejected");
    expect(said(out)).toContain("needs your okay");
  });
  test("a child cannot run a house step, even approved", async () => {
    const s = setup([good]);
    const out = await step(s, light(), { band: "child", role: "child" });
    expect(s.performed).toHaveLength(0);
    expect(said(out)).toContain("Only an adult");
  });
  test("without the unattended option a failed check keeps its old behavior (no retry, no needs-you rewrite)", async () => {
    const s = setup([{ ok: false, kind: "not_confirmed" }]);
    await runHouseTool({ actor: owner, band: "adult", args: light(), callId: "chat-1", deps: s.deps });
    expect(s.performed).toHaveLength(1);
    expect(s.sleeps).toEqual([]);
  });
});
