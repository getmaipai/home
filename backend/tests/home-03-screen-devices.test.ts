// HOME-03 screen: the server lists the devices a task may be allowed to turn on or off (lights and switches that are not sensitive,
// visible to the asker), and refuses to store a device grant for anything else, in plain words.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { __setHouseRoomsDepsForTests, type HouseRoomsDeps } from "@/routes/house";
import { createErrand, type ErrandRow } from "@/lib/errands/errand";
import type { HouseArea, HouseEntity } from "@/lib/house/registry";
import { owner, child } from "./support/testAuth";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

const areas: HouseArea[] = [{ id: "p", name: "Porch" }, { id: "g", name: "Garage" }];
const entity = (id: string, name: string, kind: HouseEntity["kind"], area: string | null, extra: Partial<HouseEntity> = {}): HouseEntity => ({ id, name, kind, area, state: "off", sensitive: null, deviceClass: null, rgb: null, brightness: null, sceneMembers: null, ...extra });
const entities = [
  entity("light.porch", "Porch light", "light", "p"), entity("switch.fan_plug", "Fan plug", "switch", null),
  entity("lock.front", "Front door", "lock", "p", { sensitive: "lock" }), entity("cover.garage", "Garage door", "cover", "g", { sensitive: "garage" }),
  entity("camera.drive", "Driveway camera", "camera", "g", { sensitive: "camera" }), entity("scene.movie", "Movie night", "scene", "p"),
  entity("climate.hall", "Hall heat", "climate", null), entity("light.x1", "Twin", "light", "p"), entity("lock.twin", "Twin", "lock", "p", { sensitive: "lock" }),
];
function configure(overrides: Partial<HouseRoomsDeps> = {}) {
  __setHouseRoomsDepsForTests({ loadRegistry: async () => ({ ok: true as const, areas, entities }), connection: () => ({ ok: true, token: "t", lanFetch: async () => ({ ok: true, status: 200, text: "{}", truncated: false }) }) as never, permissionsOf: () => [], ...overrides });
}
beforeEach(() => resetDb());
afterEach(() => __setHouseRoomsDepsForTests());

describe("GET /api/house/task-devices", () => {
  test("lists only non-sensitive lights and switches, once per name, with the room, and carries the refusal sentence", async () => {
    configure();
    const { client } = await owner();
    const body = await (await client.get("/api/house/task-devices")).json() as { devices: { name: string; room: string }[]; refusal: string };
    expect(body.devices).toEqual([{ name: "Porch light", room: "Porch" }, { name: "Fan plug", room: "Other" }]);
    expect(body.refusal).toContain("light or a switch");
    expect(body.refusal).toMatch(/locks/i);
  });
  test("a down house is a plain status, not an error; a child and a signed-out caller get nothing", async () => {
    const { client: adult } = await owner();
    configure({ loadRegistry: async () => ({ ok: false as const, kind: "unreachable" as const }) });
    expect(await (await adult.get("/api/house/task-devices")).json()).toMatchObject({ devices: [], status: "unreachable" });
    configure({ connection: () => ({ ok: false, reason: "not_set", message: "x" }) as never });
    expect(await (await adult.get("/api/house/task-devices")).json()).toMatchObject({ devices: [], status: "not_configured" });
    const { client: kid } = await child(adult);
    expect((await kid.get("/api/house/task-devices")).status).toBe(403);
    expect((await (await import("@/app")).app.request("/api/house/task-devices")).status).toBe(401);
  });
});

describe("the picker uses the step's full-registry rule", () => {
  test("a name shared with a lock this adult cannot see is not listed, because the step checks the whole registry", async () => {
    const { client: head } = await owner();
    const created = await head.post("/api/people", { displayName: "Marlow", role: "adult", secret: "0000" });
    const { id } = (await created.json()) as { id: string };
    const adult = new TestClient();
    await adult.post("/api/auth/verify-secret", { personId: id, secret: "0000" });
    const grantsFor = (names: string[]) => names.flatMap((entityId) => ["see", "control"].map((level) => ({ action: `house.${level}:entity:${entityId}`, effect: "allow" as const })));
    configure({ permissionsOf: (personId) => personId === id ? grantsFor(["light.porch", "light.x1"]) : [] });
    const response = await adult.get("/api/house/task-devices");
    expect([response.status, created.status]).toEqual([200, 201]);
    const body = await response.json() as { devices: { name: string }[] };
    expect(body.devices.map((device) => device.name)).toEqual(["Porch light"]);
  });
});

describe("POST /api/errands/:id/house-grants with a device", () => {
  test("a bad errand id is a 404 before any device is looked at", async () => {
    configure({ loadRegistry: async () => { throw new Error("must not be read"); } });
    const { client } = await owner();
    const response = await client.post("/api/errands/errand-nope/house-grants", { scenes: ["device: Front door"] });
    expect(response.status).toBe(404);
  });
  test("a listed device is stored; a lock, an ambiguous name or an unknown name is refused with the plain sentence and nothing is stored", async () => {
    configure();
    const { client } = await owner();
    const sage = db.select().from(people).where(eq(people.role, "owner")).get()!;
    const errand = (await createErrand(sage.id, "Porch light at dusk")) as ErrandRow;
    const url = `/api/errands/${errand.id}/house-grants`;
    const ok = await client.post(url, { scenes: ["device: Porch light"] });
    expect(ok.status).toBe(201);
    expect(((await ok.json()) as { scope: string[] }).scope).toEqual(["device: Porch light"]);
    for (const name of ["Front door", "Twin", "Nothing here", "Driveway camera"]) {
      const refused = await client.post(url, { scenes: [`device: ${name}`] });
      expect(refused.status).toBe(400);
      const text = ((await refused.json()) as { error: string }).error;
      expect(text).toContain(name);
      expect(text).toMatch(/light or a switch/);
    }
    const detail = (await (await client.get(`/api/errands/${errand.id}`)).json()) as { house_grants: unknown[] };
    expect(detail.house_grants).toHaveLength(1);
  });
  test("a device grant while the house is down says so plainly and stores nothing; a scene-only grant is unaffected", async () => {
    configure({ loadRegistry: async () => ({ ok: false as const, kind: "unreachable" as const }) });
    const { client } = await owner();
    const sage = db.select().from(people).where(eq(people.role, "owner")).get()!;
    const errand = (await createErrand(sage.id, "Porch light at dusk")) as ErrandRow;
    const down = await client.post(`/api/errands/${errand.id}/house-grants`, { scenes: ["device: Porch light"] });
    expect(down.status).toBe(400);
    expect(((await down.json()) as { error: string }).error).toMatch(/reach your home/i);
    expect((await client.post(`/api/errands/${errand.id}/house-grants`, { scenes: ["Movie night"] })).status).toBe(201);
    configure({ connection: () => ({ ok: false, reason: "not_set", message: "x" }) as never });
    const unset = await client.post(`/api/errands/${errand.id}/house-grants`, { scenes: ["device: Porch light"] });
    expect(((await unset.json()) as { error: string }).error).toMatch(/not connected to your devices/i);
  });
});
