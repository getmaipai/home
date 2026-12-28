import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { OpenAPIHono } from "@hono/zod-openapi";
import { db } from "@/db";
import { people, sessions } from "@/db/schema";
import { removeSmbTarget } from "@/lib/backupTargets";
import { ensureSetupState, replaceSetupStep } from "@/lib/setupState";
import { settingsRoutes } from "@/routes/settings";
import { resetDb } from "./reset-db";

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
beforeEach(() => { resetDb(); removeSmbTarget(); ensureSetupState(); replaceSetupStep("done", { status: "done", completed_at: now }); });
afterEach(() => { resetDb(); removeSmbTarget(); });

describe("SAFE-04: only one backup card", () => {
  test("a hub with no backup anywhere shows the off-machine card and not a second 'no backups' row", async () => {
    const list = await items(addPerson("person-offsite-one", "owner"));
    expect(list.filter((item) => item.id === "backup-offmachine" || item.id === "backups-empty").map((item) => item.id)).toEqual(["backup-offmachine"]);
  });
  test("before setup is finished the 'no backups' row still shows", async () => {
    replaceSetupStep("done", { status: "pending" });
    const ids = (await items(addPerson("person-offsite-setup", "owner"))).map((item) => item.id);
    expect(ids).toContain("backups-empty");
    expect(ids).not.toContain("backup-offmachine");
  });
});
