// OPS-03: the Updates page asks the root keeper to update or roll back Home. Everything here is a temp folder; nothing is installed.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { appUpdateState, people } from "@/db/schema";
import { invalidateSessionCacheForPerson } from "@/middleware/auth";
import { __setInstalledTagPathForTests, __setPreviousTagPathForTests } from "@/lib/updates";
import { __setSelfUpdatePathsForTests } from "@/lib/homeSelfUpdate";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

let dir = "";
const file = (name: string) => join(dir, name);
const keeper = (extra: Record<string, unknown> = {}) =>
  writeFileSync(file("status.json"), JSON.stringify({ heartbeat: Math.floor(Date.now() / 1000), updater: 1, state: "ok", ...extra }));
const release = (tag: string) =>
  db.insert(appUpdateState).values({ id: "app", checkedAt: new Date().toISOString(), latestVersion: tag, latestUrl: null, latestSummary: null, error: null }).run();

beforeEach(() => {
  resetDb();
  dir = mkdtempSync(join(tmpdir(), "self-update-"));
  writeFileSync(file("installed"), "v0.1.5\n");
  writeFileSync(file("previous"), "v0.1.4\n");
  keeper();
  release("v0.1.6");
  __setInstalledTagPathForTests(file("installed"));
  __setPreviousTagPathForTests(file("previous"));
  __setSelfUpdatePathsForTests({ status: file("status.json"), request: file("request") });
});
afterEach(() => {
  __setInstalledTagPathForTests(null);
  __setPreviousTagPathForTests(null);
  __setSelfUpdatePathsForTests(null);
  rmSync(dir, { recursive: true, force: true });
});

async function owner() {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  return { client, actor: db.select().from(people).where(eq(people.displayName, "Sage")).get()! };
}
const APPLY = "/api/updates/app/apply";
const BACK = "/api/updates/app/rollback";
type Self = { self_update: { available: boolean; reason: string | null; can_rollback: boolean; pending: { action: string; tag: string } | null; last: { result: string } | null } | null };
const self = async (client: TestClient) => ((await (await client.get("/api/updates")).json()) as Self).self_update;

describe("Home self-update routes", () => {
  test("signed out is 401 and every role below admin is 403, and nothing is requested", async () => {
    const { client, actor } = await owner();
    for (const path of [APPLY, BACK]) expect((await new TestClient().post(path, { tag: "v0.1.6" })).status).toBe(401);
    for (const role of ["adult", "teen", "child", "guest"] as const) {
      db.update(people).set({ role }).where(eq(people.id, actor.id)).run();
      invalidateSessionCacheForPerson(actor.id);
      expect((await client.post(APPLY, { tag: "v0.1.6" })).status).toBe(403);
      expect((await client.post(BACK, { tag: "v0.1.4" })).status).toBe(403);
      expect(await self(client)).toBeNull();
    }
    expect(existsSync(file("request"))).toBe(false);
  });

  test("an owner and an admin can ask for the newest release; the request names it", async () => {
    const { client, actor } = await owner();
    db.update(people).set({ role: "admin" }).where(eq(people.id, actor.id)).run();
    invalidateSessionCacheForPerson(actor.id);
    expect(await self(client)).toMatchObject({ available: true, can_rollback: true, pending: null, last: null });
    expect((await client.post(APPLY, { tag: "v0.1.6" })).status).toBe(202);
    expect(readFileSync(file("request"), "utf8")).toMatch(/^update v0\.1\.6 \d+\n$/);
    expect((await self(client))!.pending).toMatchObject({ action: "update", tag: "v0.1.6" });
    expect((await client.post(BACK, { tag: "v0.1.4" })).status).toBe(409);
  });

  test("only the newest release, when it is newer, can be asked for", async () => {
    const { client } = await owner();
    for (const tag of ["v0.1.4", "v0.1.7", "main", "v0.1.6 ; reboot"]) expect((await client.post(APPLY, { tag })).status).toBeGreaterThanOrEqual(400);
    writeFileSync(file("installed"), "v0.1.6\n");
    expect((await client.post(APPLY, { tag: "v0.1.6" })).status).toBe(409);
    expect(existsSync(file("request"))).toBe(false);
  });

  test("go back asks for the recorded previous version only, never a newer one", async () => {
    const { client } = await owner();
    expect((await client.post(BACK, { tag: "v0.1.3" })).status).toBe(409);
    writeFileSync(file("previous"), "v0.1.6\n");
    expect((await client.post(BACK, { tag: "v0.1.6" })).status).toBe(409);
    expect((await self(client))!.can_rollback).toBe(false);
    writeFileSync(file("previous"), "v0.1.4\n");
    expect((await client.post(BACK, { tag: "v0.1.4" })).status).toBe(202);
    expect(readFileSync(file("request"), "utf8")).toMatch(/^rollback v0\.1\.4 \d+\n$/);
  });

  test("a build with no release number is offered only after this page updated away from it", async () => {
    const { client } = await owner();
    writeFileSync(file("previous"), "sha-0123abc\n");
    expect((await self(client))!.can_rollback).toBe(false);
    writeFileSync(file("update-result.json"), JSON.stringify({ action: "update", from: "sha-0123abc", to: "v0.1.5", result: "ok", at: 1000 }));
    expect((await self(client))!.can_rollback).toBe(true);
    writeFileSync(file("installed"), "sha-0123abc\n");
    writeFileSync(file("previous"), "v0.1.5\n");
    expect((await self(client))!.can_rollback).toBe(false);
    expect((await client.post(BACK, { tag: "v0.1.5" })).status).toBe(409);
  });

  test("without a keeper that can update, nothing is requested and the page is told why", async () => {
    const { client } = await owner();
    for (const bad of [{ updater: undefined }, { heartbeat: 5 }]) {
      keeper(bad);
      expect(await self(client)).toMatchObject({ available: false, can_rollback: false });
      expect((await self(client))!.reason).toBeTruthy();
      expect((await client.post(APPLY, { tag: "v0.1.6" })).status).toBe(503);
    }
    expect(existsSync(file("request"))).toBe(false);
  });

  test("the keeper's last result is shown", async () => {
    const { client } = await owner();
    writeFileSync(file("update-result.json"), JSON.stringify({ action: "update", from: "v0.1.4", to: "v0.1.5", result: "rolled_back", at: 1000 }));
    expect((await self(client))!.last).toMatchObject({ result: "rolled_back" });
  });
});
