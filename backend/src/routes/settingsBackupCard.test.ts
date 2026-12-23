import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { OpenAPIHono } from "@hono/zod-openapi";
import { db } from "@/db";
import { backupHealth, people, sessions } from "@/db/schema";
import { removeSmbTarget, setSmbTarget } from "@/lib/backupTargets";
import { ensureSetupState, replaceSetupStep } from "@/lib/setupState";
import { settingsRoutes } from "@/routes/settings";
import { resetDb } from "../../tests/reset-db";

const app = new OpenAPIHono();
app.route("/api/settings", settingsRoutes);
const now = new Date().toISOString();
function addPerson(id: string, role: string) {
  db.insert(people).values({ id, displayName: id, role, avatarSeed: id, source: "local", createdAt: now, updatedAt: now, hlc: "1:0:test" }).run();
  const token = `token-${id}`;
  db.insert(sessions).values({ id: `session-${id}`, personId: id, tokenHash: createHash("sha256").update(token).digest("hex").toString(), expiresAt: new Date(Date.now() + 60_000).toISOString(), createdAt: now }).run();
  expect(db.select().from(people).where(eq(people.id, id)).get()).toBeTruthy();
  return token;
}
async function items(token: string) {
  const response = await app.request("http://localhost/api/settings/attention", { headers: { cookie: `session=${token}` } });
  expect(response.status).toBe(200);
  return (await response.json() as { items: Array<{ id: string; title: string; line: string; action: { label: string; href: string } }> }).items;
}
function smbSucceededDaysAgo(days: number) {
  setSmbTarget("/tmp", true);
  const at = new Date(Date.now() - days * 86_400_000).toISOString();
  db.insert(backupHealth).values({ id: "smb", consecutiveFailures: 0, lastFailureAt: null, lastFailureMessage: null, lastSuccessAt: at }).onConflictDoUpdate({ target: backupHealth.id, set: { lastSuccessAt: at } }).run();
}
beforeEach(() => { resetDb(); removeSmbTarget(); ensureSetupState(); replaceSetupStep("done", { status: "done", completed_at: now }); });
afterEach(() => { resetDb(); removeSmbTarget(); });

describe("off-machine backup card on /api/settings/attention", () => {
  test("no off-machine destination shows one card with the next step", async () => {
    const list = (await items(addPerson("person-cardnone", "owner"))).filter((item) => item.id === "backup-offmachine");
    expect(list).toHaveLength(1);
    expect(list[0]!.title).toBe("Your backups are only on this computer.");
    expect(list[0]!.action.href).toBe("/settings/backups?tab=storage");
  });
  test("a fresh off-machine backup shows no card", async () => {
    smbSucceededDaysAgo(2);
    expect((await items(addPerson("person-cardfresh", "admin"))).some((item) => item.id === "backup-offmachine")).toBe(false);
  });
  test("an overdue one shows the age in days and a Run a backup now button", async () => {
    smbSucceededDaysAgo(9);
    const card = (await items(addPerson("person-cardold", "owner"))).find((item) => item.id === "backup-offmachine");
    expect(card?.title).toBe("Your newest backup that is not on this computer is 9 days old.");
    expect(card?.action.label).toBe("Run a backup now");
  });
  test("the 36 hour repair does not repeat it as a second row", async () => {
    smbSucceededDaysAgo(9);
    const { evaluateBackupFreshness } = await import("@/lib/backupFreshness");
    await evaluateBackupFreshness();
    const list = await items(addPerson("person-cardrepair", "owner"));
    expect(list.filter((item) => /backup/i.test(item.title) && item.id !== "backup-key" && item.id !== "backups-empty")).toHaveLength(1);
  });
  test("people who are not admins see nothing", async () => {
    for (const role of ["adult", "teen", "child", "guest"]) expect(await items(addPerson(`person-card${role}`, role))).toEqual([]);
  });
});
