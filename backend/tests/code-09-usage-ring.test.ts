// CODE-09 usage ring: GET /api/code/storage tells the signed-in person how much of their own storage cap their coding workspaces hold.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { setStorageCapBytes } from "@/lib/codingImport";
import { codingWorkspace } from "@/lib/codingShare";
import { invalidateSessionCacheForPerson } from "@/middleware/auth";
import { TestClient } from "./client";
import { startRig } from "./codingRig";

let rig: ReturnType<typeof startRig>; let client: TestClient; let actor: { id: string };
beforeEach(async () => {
  rig = startRig(); client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  actor = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
});
afterEach(() => { rig.restore(); setStorageCapBytes(null); });
const put = (personId: string, sessionId: string, bytes: number): void => { const dir = codingWorkspace(personId, sessionId); mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, "f.txt"), "x".repeat(bytes)); };

describe("code-09 usage ring", () => {
  test("a signed-out request is refused", async () => {
    expect((await new TestClient().get("/api/code/storage")).status).toBe(401);
  });
  test("the person sees the bytes their own session workspaces hold and the cap, never another person's", async () => {
    setStorageCapBytes(10_000);
    put(actor.id, "csess-ringaaaa0001", 3000); put(actor.id, "csess-ringaaaa0002", 1500);
    put("person-someoneelse1", "csess-ringbbbb0001", 7000);
    const res = await client.get("/api/code/storage");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ held_bytes: 4500, cap_bytes: 10_000 });
  });
  test("a person with nothing held reads zero, and a guest or teen without Code access is refused", async () => {
    setStorageCapBytes(10_000);
    expect(await (await client.get("/api/code/storage")).json()).toEqual({ held_bytes: 0, cap_bytes: 10_000 });
    for (const role of ["guest", "teen", "child"] as const) {
      db.update(people).set({ role }).where(eq(people.id, actor.id)).run(); invalidateSessionCacheForPerson(actor.id);
      expect((await client.get("/api/code/storage")).status).toBe(403);
    }
  });
});
