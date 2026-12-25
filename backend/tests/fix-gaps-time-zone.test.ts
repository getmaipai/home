import { beforeEach, expect, test } from "bun:test";
import { getRegistry } from "@/lib/settingsRegistry";
import { getSettingValueForPerson } from "@/lib/settings";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

beforeEach(() => resetDb());

test("time.time_zone is a registered person key that readers can rely on", () => {
  const entry = getRegistry().find((k) => k.key === "time.time_zone");
  expect(entry).toMatchObject({ key: "time.time_zone", scope: "person", level: "basic", lives_in: "person.clock", honoured_by: ["home"] });
});

test("a person sets their own time zone through the route; it reads back for them only; a bad zone is refused", async () => {
  const owner = new TestClient();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  const made = async (name: string) => {
    const { id } = (await (await owner.post("/api/people", { displayName: name, role: "adult", secret: "0000" })).json()) as { id: string };
    const client = new TestClient();
    await client.post("/api/auth/verify-secret", { personId: id, secret: "0000" });
    return { id, client };
  };
  const a = await made("Willow");
  const b = await made("Atlas");
  const put = (c: TestClient, id: string, value: unknown) => c.put("/api/settings", { scope: `person:${id}`, key: "time.time_zone", value });
  expect((await put(a.client, a.id, "Pacific/Auckland")).status).toBe(200);
  expect(getSettingValueForPerson(a.id, "time.time_zone")).toBe("Pacific/Auckland");
  expect(getSettingValueForPerson(b.id, "time.time_zone")).not.toBe("Pacific/Auckland");
  const bad = await put(a.client, a.id, "Mars/Olympus");
  expect(bad.status).toBe(400);
  expect(getSettingValueForPerson(a.id, "time.time_zone")).toBe("Pacific/Auckland");
});

test("a teen and a child write their own zone like any person key; empty means the home zone; every band refuses a bad zone", async () => {
  const owner = new TestClient();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  for (const [name, role] of [["Marlow", "teen"], ["Pippa", "child"], ["Willow", "adult"]] as const) {
    const { id } = (await (await owner.post("/api/people", { displayName: name, role, ...(role === "adult" ? { secret: "0000" } : {}) })).json()) as { id: string };
    const c = new TestClient();
    if (role === "adult") await c.post("/api/auth/verify-secret", { personId: id, secret: "0000" }); else await c.post("/api/auth/select", { personId: id });
    const put = (value: unknown) => c.put("/api/settings", { scope: `person:${id}`, key: "time.time_zone", value });
    expect((await put("America/Chicago")).status, `${role} sets own zone`).toBe(200);
    expect(getSettingValueForPerson(id, "time.time_zone")).toBe("America/Chicago");
    expect((await put("")).status, `${role} clears to the home zone`).toBe(200);
    expect((await put("Mars/Olympus")).status, `${role} bad zone`).toBe(400);
  }
});
