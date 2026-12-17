import { beforeEach, describe, expect, test } from "bun:test";
import { db } from "@/db";
import { people, pictureJobs, videoJobs } from "@/db/schema";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

beforeEach(() => resetDb());

const now = () => new Date().toISOString();
function picture(id: string, personId: string, prompt: string, state: "running" | "failed" = "running") {
  db.insert(pictureJobs).values({ id, personId, kind: "generate", state, percent: 20, phase: "Making", prompt, request: JSON.stringify({ size: "1024x1024", n: 1, seed: null, loras: [], source_file_id: null, audience: "all-ages" }), files: "[]", createdAt: now(), updatedAt: now(), hlc: "h" }).run();
}
function video(id: string, personId: string) {
  db.insert(videoJobs).values({ id, personId, kind: "generate", state: "queued", percent: 0, phase: "queued", position: 1, prompt: "A private title that must not leak", request: JSON.stringify({ size: "832x480", seconds: 5, audience: "all-ages" }), files: "[]", createdAt: now(), updatedAt: now(), hlc: "h" }).run();
}

async function setup() {
  const owner = new TestClient();
  await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correct horse battery staple" });
  const created = await owner.post("/api/people", { displayName: "Nova", role: "child" });
  const child = (await created.json()) as { id: string };
  const adultCreated = await owner.post("/api/people", { displayName: "Riley", role: "adult", secret: "0000" });
  const adult = (await adultCreated.json()) as { id: string };
  const rows = db.select().from(people).all();
  const ownerId = rows.find((row) => row.displayName === "Sage")!.id;
  const childClient = new TestClient();
  await childClient.post("/api/auth/select", { personId: child.id });
  const adultClient = new TestClient();
  await adultClient.post("/api/auth/verify-secret", { personId: adult.id, secret: "0000" });
  return { owner, ownerId, childId: child.id, childClient, adultClient };
}

describe("GET /api/activity/household", () => {
  test("owner receives counts for others without any job text, and own jobs are excluded", async () => {
    const { owner, ownerId, childId } = await setup();
    picture("other-running", childId, "secret prompt phrase");
    picture("other-failed", childId, "private failed title", "failed");
    video("other-waiting", childId);
    picture("own-job", ownerId, "owner job");
    const response = await owner.get("/api/activity/household");
    expect(response.status).toBe(200);
    const body = await response.text();
    expect(JSON.parse(body)).toEqual({ people: [{ person: "Nova", running: 1, waiting: 1, failed: 1 }] });
    expect(body).not.toContain("secret prompt phrase");
    expect(body).not.toContain("private failed title");
    expect(body).not.toContain("A private title");
  });

  test("adult non-admin and child receive 403", async () => {
    const { adultClient, childClient } = await setup();
    for (const client of [adultClient, childClient]) {
      const response = await client.get("/api/activity/household");
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ error: expect.stringContaining("owner") });
    }
  });
});
