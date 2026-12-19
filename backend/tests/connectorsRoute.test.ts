// AGENT-SVC-01: an admin adds, lists, tests and removes an outside service; nobody else can, and no secret is involved.
import { beforeEach, expect, test } from "bun:test";
import { listInstances } from "@/lib/connectors/instances";
import { db } from "@/db";
import { integrations, settingsValues, people } from "@/db/schema";
import { eq } from "drizzle-orm";
import { __resetSettingsCacheForTests, getHouseholdSettingValue } from "@/lib/settings";
import { connectorsRoutes, __setConnectorTestDepsForTests } from "@/routes/connectors";
import { invalidateSessionCacheForPerson } from "@/middleware/auth";
import { __reloadRegistryForTests } from "@/lib/settingsRegistry";
import { resetDb } from "./reset-db";
import { TestClient } from "./client";

let client: TestClient;
const body = { label: "Main server", address: "http://192.168.1.20:3001", status_page: "home" };
beforeEach(async () => {
  resetDb();
  __reloadRegistryForTests();
  __setConnectorTestDepsForTests({});
  __resetSettingsCacheForTests();
  client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
});

test("Paperless token is encrypted in settings only, blank and duplicate tokens are refused, and removal clears it", async () => {
  const request = { type: "paperless", label: "Paperless", address: "http://192.168.1.20:8000", token: "test-token-value" };
  const made = await client.post("/api/connectors", request);
  expect(made.status).toBe(200);
  const response = await made.text();
  expect(response).not.toContain("test-token-value");
  const row = db.select().from(integrations).where(eq(integrations.type, "paperless")).get()!;
  expect(row.credentialRef).toBe("services.paperless.token");
  expect(row.options).not.toContain("test-token-value");
  const setting = db.select().from(settingsValues).where(eq(settingsValues.key, "services.paperless.token")).get()!;
  expect(setting.value).not.toContain("test-token-value");
  expect(getHouseholdSettingValue("services.paperless.token")).toBe("test-token-value");
  expect((await client.post("/api/connectors", { ...request, token: "  " })).status).toBe(400);
  expect((await client.post("/api/connectors", request)).status).toBe(400);
  expect((await client.delete(`/api/connectors/${row.id}`)).status).toBe(200);
  expect(getHouseholdSettingValue("services.paperless.token")).toBe("");
});

test("Paperless test maps unauthorized and non-admin users cannot add", async () => {
  const madeResponse = await client.post("/api/connectors", { type: "paperless", label: "Paperless", address: "http://192.168.1.20:8000", token: "test-token-value" });
  const made = await madeResponse.json() as { id: string };
  __setConnectorTestDepsForTests({ fetch: async () => new Response("", { status: 401 }) });
  const testResponse = await client.post(`/api/connectors/${made.id}/test`, {});
  const result = await testResponse.json() as { ok: boolean; message: string };
  expect(result).toEqual({ ok: false, message: "It refused the token. Check the token and test again." });
  const owner = db.select().from(people).get()!;
  db.update(people).set({ role: "teen" }).where(eq(people.id, owner.id)).run();
  invalidateSessionCacheForPerson(owner.id);
  expect((await client.post("/api/connectors", { type: "mealie", label: "Mealie", address: "http://192.168.1.21:9000", token: "test-token-value" })).status).toBe(403);
});

test("signed out is refused", async () => {
  expect((await new TestClient().get("/api/connectors")).status).toBe(401);
});

test("add, listed, used by the tool's instance list, removed", async () => {
  const made = await client.post("/api/connectors", body);
  expect(made.status).toBe(200);
  const added = await made.json() as { id: string; instance: string };
  expect(added.instance).toBe("main-server");
  expect(listInstances("uptime_kuma").map((row) => row.label)).toEqual(["Main server"]);
  const list = await (await client.get("/api/connectors")).json() as { connectors: { label: string }[] };
  expect(list.connectors.map((row) => row.label)).toEqual(["Main server"]);
  expect((await client.delete(`/api/connectors/${added.id}`)).status).toBe(200);
  expect(listInstances("uptime_kuma")).toEqual([]);
});

test("a removed name is never reused, and a public address is refused in plain words", async () => {
  const first = await (await client.post("/api/connectors", body)).json() as { id: string };
  await client.delete(`/api/connectors/${first.id}`);
  expect(((await (await client.post("/api/connectors", body)).json()) as { instance: string }).instance).toBe("main-server-2");
  const bad = await client.post("/api/connectors", { ...body, address: "http://example.com" });
  expect(bad.status).toBe(400);
  expect(((await bad.json()) as { error: string }).error).toContain("home network");
});
