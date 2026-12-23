import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { eq } from "drizzle-orm";
import { OpenAPIHono } from "@hono/zod-openapi";
import { db } from "@/db";
import { people, scheduledJobs, sessions } from "@/db/schema";
import { runBackup } from "@/lib/backup";
import { ensureCoreJob, runDueJobs } from "@/lib/scheduler";
import { runPlugin } from "@/lib/plugins";
import { getRestoreCheck, restoreCheckConcern, runRestoreCheck } from "@/lib/restoreCheck";
import { listIssues } from "@/lib/issues";
import { acquireTurnLease, __resetTurnActivityForTests } from "@/lib/turnActivity";
import { ensureSetupState, replaceSetupStep } from "@/lib/setupState";
import { settingsRoutes } from "@/routes/settings";
import { backupsRoutes } from "@/routes/backups";
import { resetDb } from "./reset-db";

const app = new OpenAPIHono();
app.route("/api/settings", settingsRoutes);
app.route("/api/backups", backupsRoutes);
const now = new Date().toISOString();
function addPerson(id: string, role: string) {
  db.insert(people).values({ id, displayName: id, role, avatarSeed: id, source: "local", createdAt: now, updatedAt: now, hlc: "1:0:test" }).run();
  const token = `token-${id}`;
  db.insert(sessions).values({ id: `session-${id}`, personId: id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 60_000).toISOString(), createdAt: now }).run();
  return token;
}
async function attention(token: string) {
  const res = await app.request("http://localhost/api/settings/attention", { headers: { cookie: `session=${token}` } });
  expect(res.status).toBe(200);
  return (await res.json() as { items: Array<{ id: string; title: string; line: string }> }).items.filter((i) => i.id === "restore-check");
}
const tempLeftovers = () => readdirSync(tmpdir()).filter((n) => n.startsWith("maipai-restore-check-"));

beforeEach(() => { resetDb(); ensureSetupState(); replaceSetupStep("done", { status: "done", completed_at: now }); });
afterEach(() => resetDb());

describe("weekly restore check", () => {
  test("is scheduled weekly in index.ts and waits while a person is active", async () => {
    expect(await Bun.file(`${import.meta.dir}/../src/index.ts`).text()).toContain('ensureCoreJob("backup.restore_check", "every:7d")');
    ensureCoreJob("backup.restore_check", "every:7d");
    db.update(scheduledJobs).set({ nextRunAt: new Date(0).toISOString() }).where(eq(scheduledJobs.job, "backup.restore_check")).run();
    const lease = acquireTurnLease();
    const held = await runDueJobs(runPlugin);
    expect(held.ran).toBe(0);
    expect(getRestoreCheck()).toBeNull();
    lease.release();
    __resetTurnActivityForTests();
  });
  test("a real backup passes, is recorded with its id, and leaves no temp folder", async () => {
    addPerson("person-restoreowner", "owner");
    const backup = await runBackup();
    const before = tempLeftovers().length;
    const result = await runRestoreCheck();
    expect(result?.ok).toBe(true);
    const last = getRestoreCheck()!;
    expect(last).toMatchObject({ ok: true, backup: backup.filename, reason: "Passed" });
    expect(tempLeftovers().length).toBe(before);
    expect(restoreCheckConcern()).toBeNull();
  });
  test("a failing drill is recorded as failed with one plain reason and a warning, and does not throw", async () => {
    addPerson("person-restorefail", "owner");
    await runBackup();
    const result = await runRestoreCheck(async () => { throw new Error("The backup has no record of its database upgrades."); });
    expect(result?.ok).toBe(false);
    expect(getRestoreCheck()).toMatchObject({ ok: false, reason: "The backup has no record of its database upgrades." });
    expect(listIssues().some((i) => i.source === "backup" && i.key === "restore_check")).toBe(true);
    expect(tempLeftovers().length).toBe(0);
    // A later pass clears the warning.
    await runRestoreCheck(async () => {});
    expect(getRestoreCheck()?.ok).toBe(true);
    expect(listIssues().some((i) => i.source === "backup" && i.key === "restore_check")).toBe(false);
  });
  test("canary: the scheduled job survives a broken drill and the hub keeps running", async () => {
    addPerson("person-restorecanary", "owner");
    await runBackup();
    const { backupDir } = await import("@/lib/paths");
    await Bun.write(`${backupDir}/${(await runBackup()).filename}`, "garbage");
    ensureCoreJob("backup.restore_check", "every:7d");
    db.update(scheduledJobs).set({ nextRunAt: new Date(0).toISOString() }).where(eq(scheduledJobs.job, "backup.restore_check")).run();
    const out = await runDueJobs(runPlugin);
    expect(out.errors).toBe(0);
    expect(getRestoreCheck()).toMatchObject({ ok: false, reason: "The newest backup could not be read back." });
  });
  test("a stale or failed check shows one item to an admin and nothing to anyone else", async () => {
    addPerson("person-restoreadm", "owner");
    await runBackup();
    expect(await attention(`token-person-restoreadm`)).toEqual([]);
    await runRestoreCheck(async () => { throw new Error("The backup opened but the database inside it is damaged."); });
    const failed = await attention("token-person-restoreadm");
    expect(failed).toHaveLength(1);
    expect(failed[0]!.title).toBe("The last restore check failed.");
    expect(failed[0]!.line).toContain("damaged");
    for (const role of ["adult", "teen", "child", "guest"]) expect(await attention(addPerson(`person-restore${role}`, role))).toEqual([]);
    // A pass 20 days ago reads as stale.
    await runRestoreCheck(async () => {});
    expect(restoreCheckConcern(new Date(Date.now() + 20 * 86_400_000))).toMatchObject({ kind: "stale", days: 20 });
    expect(restoreCheckConcern(new Date(Date.now() + 3 * 86_400_000))).toBeNull();
  });
  test("never run for 14 days with a backup present is an item; a young hub is not", async () => {
    addPerson("person-restorenever", "owner");
    await runBackup();
    ensureCoreJob("backup.restore_check", "every:7d");
    expect(restoreCheckConcern()).toBeNull();
    db.update(scheduledJobs).set({ createdAt: new Date(Date.now() - 15 * 86_400_000).toISOString() }).where(eq(scheduledJobs.job, "backup.restore_check")).run();
    expect(restoreCheckConcern()).toMatchObject({ kind: "stale", days: null });
    expect((await attention("token-person-restorenever"))).toHaveLength(1);
  });
  test("the backups route reports the last result to owner and admin only, and null before any run", async () => {
    const token = addPerson("person-restoreroute", "owner");
    const adult = addPerson("person-restoreadult", "adult");
    const get = (t: string) => app.request("http://localhost/api/backups/restore-check", { headers: { cookie: `session=${t}` } });
    expect(await (await get(token)).json()).toEqual({ last: null });
    expect((await get(adult)).status).toBe(403);
    await runBackup();
    await runRestoreCheck(async () => {});
    expect(((await (await get(token)).json()) as { last: { ok: boolean } }).last.ok).toBe(true);
  });
});
