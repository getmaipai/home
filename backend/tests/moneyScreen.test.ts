// MONEY-02: the money screen's budgets: an adult adds and edits their own with a plain form, only while the household has money on.
import { beforeEach, expect, test } from "bun:test";
import { setHouseholdSettingValue } from "@/lib/settings";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

beforeEach(() => resetDb());

async function setup() {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  return client;
}
async function signedIn(client: TestClient, role: string, name: string) {
  const made = await (await client.post("/api/people", { displayName: name, role, secret: "0000" })).json() as { id: string };
  const other = new TestClient();
  await other.post("/api/auth/verify-secret", { personId: made.id, secret: "0000" });
  return other;
}
const on = () => expect(setHouseholdSettingValue("tools.money.enabled", true).ok).toBe(true);

test("off until the household turns money on", async () => {
  const client = await setup();
  expect((await client.get("/api/money/budgets")).status).toBe(403);
  expect((await client.post("/api/money/budgets", { category: "Groceries", amount: 400 })).status).toBe(403);
});

test("add, list and edit; one budget per category", async () => {
  const client = await setup();
  on();
  const made = await client.post("/api/money/budgets", { category: "Groceries", amount: 400 });
  expect(made.status).toBe(201);
  const row = await made.json() as { id: string };
  expect((await client.post("/api/money/budgets", { category: "groceries", amount: 1 })).status).toBe(409);
  expect((await client.put(`/api/money/budgets/${row.id}`, { category: "Food", amount: 450.5 })).status).toBe(200);
  expect(await (await client.get("/api/money/budgets")).json()).toEqual([{ id: row.id, category: "Food", amount: 450.5, spent: 0, currency: "USD" }]);
  expect((await client.post("/api/money/budgets", { category: "Fuel", amount: 0 })).status).toBe(400);
});

test("a teen and a child are refused, and another adult sees and edits nothing of mine", async () => {
  const client = await setup();
  on();
  const row = await (await client.post("/api/money/budgets", { category: "Fuel", amount: 80 })).json() as { id: string };
  for (const [role, name] of [["teen", "Marlow"], ["child", "Pippa"]] as const) {
    const minor = await signedIn(client, role, name);
    expect((await minor.get("/api/money/budgets")).status).toBe(403);
  }
  const nova = await signedIn(client, "adult", "Nova");
  expect(await (await nova.get("/api/money/budgets")).json()).toEqual([]);
  expect((await nova.put(`/api/money/budgets/${row.id}`, { category: "Fuel", amount: 1 })).status).toBe(404);
});
