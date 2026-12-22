import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { TestClient } from "../client";
import { resetDb } from "../reset-db";
import { __setRecentFrigateRecognitionsForTests } from "@/lib/perception/frigateMqtt";
import { db } from "@/db";
import { notificationDeliveries as notifications } from "@/db/schema";

beforeEach(() => resetDb());
afterEach(() => __setRecentFrigateRecognitionsForTests(null));

async function owner(): Promise<{ client: TestClient; id: string }> {
  const client = new TestClient();
  const res = await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  expect(res.status).toBe(201);
  const me = (await (await client.request("/api/auth/me")).json()) as { id?: string; person?: { id: string } };
  return { client, id: me.person?.id ?? me.id! };
}
async function person(ownerClient: TestClient, name: string, role: "adult" | "child"): Promise<{ id: string; client: TestClient }> {
  const res = await ownerClient.post("/api/people", role === "adult" ? { displayName: name, role, secret: "0000" } : { displayName: name, role });
  const { id } = (await res.json()) as { id: string };
  const client = new TestClient();
  if (role === "adult") await client.post("/api/auth/verify-secret", { personId: id, secret: "0000" });
  else await client.post("/api/auth/select", { personId: id });
  return { id, client };
}
const rule = (recipients: string[]) => ({
  id: "alert-rule-deliveries", name: "Deliveries", enabled: true, cameras: ["source-frigate-front"], match: { kind: "carrier", carriers: [] }, zones: ["porch"],
  when: { windows: [], home_mode: "any" }, min_confidence: 0.5, cooldown: { seconds: 600, scope: "camera" }, recipients, channels: ["in_app"], wording: "narration",
});
const seen = (zones: string[]) => ({ source_id: "source-frigate-front", model: "test", confidence: 0.8, narration: "A UPS driver is at the porch.", carriers: [{ brand: "ups", on: "uniform", score: 0.8 }], people: [{ box: [0, 0, 1, 1], score: 0.9 }], zones });

describe("camera alert rules admin API", () => {
  test("signed out is 401 and a non-admin adult is 403", async () => {
    expect((await new TestClient().request("/api/camera-alert-rules")).status).toBe(401);
    const { client } = await owner();
    const adult = await person(client, "Willow", "adult");
    expect((await adult.client.request("/api/camera-alert-rules")).status).toBe(403);
  });

  test("a child recipient is refused with a reason that says what to do", async () => {
    const { client, id } = await owner();
    const child = await person(client, "Pippa", "child");
    const res = await client.post("/api/camera-alert-rules", rule([id, child.id]));
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toContain("only go to adults");
  });

  test("create, list, update and delete round-trip", async () => {
    const { client, id } = await owner();
    expect((await client.post("/api/camera-alert-rules", rule([id]))).status).toBe(201);
    expect(((await (await client.request("/api/camera-alert-rules")).json()) as unknown[]).length).toBe(1);
    const changed = { ...rule([id]), name: "Parcels" };
    const put = await client.request("/api/camera-alert-rules/alert-rule-deliveries", { method: "PUT", body: changed });
    expect(put.status).toBe(200);
    expect(((await (await client.request("/api/camera-alert-rules")).json()) as { name: string }[])[0]!.name).toBe("Parcels");
    expect((await client.request("/api/camera-alert-rules/alert-rule-deliveries", { method: "DELETE" })).status).toBe(204);
    expect(((await (await client.request("/api/camera-alert-rules")).json()) as unknown[]).length).toBe(0);
  });

  test("preview gives a verdict per recent result, honors zones, and sends nothing", async () => {
    const { client, id } = await owner();
    __setRecentFrigateRecognitionsForTests([seen(["porch"]), seen(["driveway"])] as never);
    const before = db.select().from(notifications).all().length;
    const res = await client.post("/api/camera-alert-rules/preview", { rule: rule([id]) });
    expect(res.status).toBe(200);
    const verdicts = (await res.json()) as { send: boolean; reason: string }[];
    expect(verdicts.map((v) => v.send)).toEqual([true, false]);
    expect(verdicts[1]!.reason).toContain("Zone");
    expect(db.select().from(notifications).all().length).toBe(before);
  });
});
