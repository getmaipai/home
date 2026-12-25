// HOME-03 screen: the picker list and the task step share one rule (lib/errands/houseDevices.ts). For every kind and sensitivity the
// registry can hold: a device the route lists is acted on by the step; a device it does not list is refused and nothing is sent.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { app } from "@/app";
import { __setHouseRoomsDepsForTests } from "@/routes/house";
import { createErrandGrant, listErrandGrants, revokeErrandGrant } from "@/lib/errandGrants";
import { createErrand, type ErrandRow } from "@/lib/errands/errand";
import { runHouseStep } from "@/lib/errands/houseStep";
import type { HouseToolDeps } from "@/lib/house/tool";
import type { HouseEntity, HouseKind, SensitiveClass } from "@/lib/house/registry";
import type { PersonRow } from "@/types";
import { owner as signedInOwner } from "./support/testAuth";
import { resetDb } from "./reset-db";

const KINDS: HouseKind[] = ["light", "switch", "scene", "cover", "lock", "alarm", "camera", "climate", "fan", "media_player"];
const SENSITIVE: (SensitiveClass | null)[] = [null, "lock", "alarm", "garage", "entry_cover", "camera"];
const entities: HouseEntity[] = KINDS.flatMap((kind) => SENSITIVE.map((sensitive): HouseEntity => ({ id: `${kind}.${sensitive ?? "plain"}`, name: `${kind} ${sensitive ?? "plain"}`, kind, area: "h", state: "off", sensitive, deviceClass: null, rgb: null, brightness: null, sceneMembers: null })));
const snap = (state: string) => ({ state, brightness: null, rgb: null, percentage: null, temperature: null });

beforeEach(() => resetDb());
afterEach(() => __setHouseRoomsDepsForTests());

test("every kind and sensitivity: listed means the step acts, not listed means it refuses and sends nothing", async () => {
  __setHouseRoomsDepsForTests({ loadRegistry: async () => ({ ok: true as const, areas: [{ id: "h", name: "Hall" }], entities }), connection: () => ({ ok: true, token: "t", lanFetch: async () => ({ ok: true, status: 200, text: "{}", truncated: false }) }) as never, permissionsOf: () => [] });
  const { client } = await signedInOwner();
  const listed = new Set(((await (await client.get("/api/house/task-devices")).json()) as { devices: { name: string }[] }).devices.map((device) => device.name));
  expect([...listed].sort()).toEqual(["light plain", "switch plain"]);
  const person = db.select().from(people).where(eq(people.role, "owner")).get() as PersonRow;
  expect(app).toBeDefined();
  const errand = (await createErrand(person.id, "Light for the evening")) as ErrandRow;
  for (const item of entities) {
    const calls: string[] = [];
    const house: HouseToolDeps = {
      loadRegistry: async () => ({ ok: true, areas: [{ id: "h", name: "Hall" }], entities }), permissionsOf: () => [], brakeMode: () => "do", audit: () => {},
      undo: () => ({ id: "undo-1", expiresAt: new Date().toISOString() }),
      perform: async (target, act) => { calls.push(`${target.id}:${act.name}`); return { ok: true, before: snap("off"), after: snap("on"), undo: null }; },
      readState: async () => snap("on"),
    };
    expect(createErrandGrant({ person, errandId: errand.id, scope: [`device: ${item.name}`], uses: 3 })).toMatchObject({ ok: true });
    const granted = listErrandGrants(person.id, errand.id).filter((grant) => grant.state === "live");
    const result = await runHouseStep({ person, taskId: errand.id, args: { kind: "device", name: item.name, action: "turn_on" }, deps: { house, sleep: async () => {} } });
    for (const grant of granted) revokeErrandGrant(person.id, grant.id);
    if (listed.has(item.name)) { expect(result.done).toBe(true); expect(calls).toEqual([`${item.id}:turn_on`]); }
    else { expect(result.done).toBe(false); expect(result.read_back).toBe("needs_you"); expect(calls).toEqual([]); }
  }
});
