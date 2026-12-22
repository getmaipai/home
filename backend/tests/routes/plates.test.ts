import { beforeEach, describe, expect, test } from "bun:test";
import { resetDb } from "../reset-db";
import { TestClient } from "../client";
import { recordPlateVisit } from "@/lib/perception/plateMemory";

beforeEach(() => resetDb());
async function owner() { const c = new TestClient(); await c.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" }); return c; }

describe("plate admin routes", () => {
  test("owner lists, labels, and forgets plates", async () => {
    const c = await owner(); const plate = recordPlateVisit("ZX9123", "cam", "evt", Date.now());
    expect((await c.get("/api/perception/plates")).status).toBe(200);
    expect((await c.request(`/api/perception/plates/${plate!.id}`, { method: "PATCH", body: { label: "Willow's car", kind: "household", owner_id: null } })).status).toBe(200);
    expect((await c.delete(`/api/perception/plates/${plate!.id}`)).status).toBe(204);
  });
  test("adult and child cannot see plates", async () => {
    const c = await owner();
    const adultRow = await c.post("/api/people", { displayName: "Alex", role: "adult", secret: "1234" }); const adult = await adultRow.json() as { id: string };
    const childRow = await c.post("/api/people", { displayName: "Kit", role: "child" }); const child = await childRow.json() as { id: string };
    const adultClient = new TestClient(); await adultClient.post("/api/auth/verify-secret", { personId: adult.id, secret: "1234" });
    const childClient = new TestClient(); await childClient.post("/api/auth/select", { personId: child.id });
    for (const other of [adultClient, childClient]) { const res = await other.get("/api/perception/plates"); expect(res.status).toBe(403); expect((await res.json() as { error: string }).error.toLowerCase()).toContain("only an admin can see plates"); }
  });
});
