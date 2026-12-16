// AGENT-SVC-01: an admin adds, lists, tests and removes an outside service; nobody else can, and no secret is involved.
import { beforeEach, expect, test } from "bun:test";
import { listInstances } from "@/lib/connectors/instances";
import { resetDb } from "./reset-db";
import { TestClient } from "./client";

let client: TestClient;
const body = { label: "Main server", address: "http://192.168.1.20:3001", status_page: "home" };
beforeEach(async () => {
  resetDb();
  client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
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
