// An API key saved while the person's Claude API switch was never set turns the switch on the next time Home is asked, with no re-save (the key was
// saved on a build that did not do it at save time). A switch an admin turned off stays off.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people, sessions, settingsChanges } from "@/db/schema";
import { invalidateSessionCacheForPerson } from "@/middleware/auth";
import { setApiKey } from "@/lib/codingAccounts";
import { __setAnthropicBaseForTests } from "@/lib/codingClaudeApi";
import { setOutsideCredentialCheck, setOutsidePolicyCheck } from "@/lib/codingOutside";
import { accountsCredentialCheck } from "@/lib/codingOutsideCredentials";
import { outsideRefusalLine, outsideWorkerAllowed } from "@/lib/codingOutsideAdmin";
import { setHouseholdSettingValue, writeLayerRow } from "@/lib/settings";
import { TestClient } from "./client";
import { person, startRig } from "./codingRig";
import type { PersonRow } from "@/types";

const ANT = "sk-ant-api03-TESTONLYabcdefghijklmnopqrstuvwxyz0123456789";
const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => Response.json({ data: [{ id: "claude-test-big", display_name: "Claude Test" }], has_more: false }) });
beforeAll(() => __setAnthropicBaseForTests(`http://127.0.0.1:${server.port}`));
afterAll(() => { __setAnthropicBaseForTests(null); server.stop(true); });
let rig: ReturnType<typeof startRig>;
beforeEach(() => { rig = startRig(); setOutsideCredentialCheck(accountsCredentialCheck); setOutsidePolicyCheck(outsideRefusalLine); });
afterEach(() => { setOutsideCredentialCheck(null); setOutsidePolicyCheck(null); rig.restore(); });

function clientFor(who: PersonRow) {
  const client = new TestClient(); const token = `token-${who.id}`;
  db.insert(sessions).values({ id: `auth-${who.id}`, personId: who.id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 60_000).toISOString(), createdAt: new Date().toISOString() }).run();
  invalidateSessionCacheForPerson(who.id); client.setCookieForTests(token);
  return client;
}
/** A key saved the old way: stored, with no switch turned on. `row` is what another agent's sign-in had already written. */
function savedKey(role: "owner" | "adult" = "adult", row: string[] = ["claude-code"]) {
  const who = person(role);
  writeLayerRow(who.id, "coding.person.outside_workers", JSON.stringify(row), "self");
  expect(setApiKey(who, "anthropic", ANT).ok).toBe(true);
  return who;
}
const options = (c: TestClient) => c.get("/api/code/workers/claude-api/options");
const adminSets = (c: TestClient, who: PersonRow, workers: string[]) => c.put(`/api/code/admin/outside/${who.id}`, { workers }, { origin: "https://localhost" });

describe("a key already saved", () => {
  test("shows on the next options read and the accounts page, with no re-save", async () => {
    for (const role of ["owner", "adult"] as const) {
      const who = savedKey(role);
      const res = await options(clientFor(who));
      expect([res.status, ((await res.json()) as { state?: string }).state]).toEqual([200, "ready"]);
      expect(outsideWorkerAllowed(who.id, "claude-api")).toBe(true);
      expect(outsideWorkerAllowed(who.id, "claude-code")).toBe(true);
      db.delete(sessions).run();
    }
    const other = savedKey("adult", []);
    const status = (await (await clientFor(other).get("/api/code/accounts")).json()) as { agents: { id: string; turned_off?: boolean }[] };
    expect(status.agents.find((a) => a.id === "claude_api")!.turned_off).toBeUndefined();
  });
  test("an admin who switched it off is not overridden, by reading or by saving the key again; turning it on again works", async () => {
    const boss = person("owner"); const admin = clientFor(boss);
    const who = person("adult");
    expect((await adminSets(admin, who, ["claude-api"])).status).toBe(200);
    expect((await adminSets(admin, who, [])).status).toBe(200);
    const mine = clientFor(who);
    expect((await mine.put("/api/code/accounts/anthropic/key", { key: ANT })).status).toBe(200);
    const res = await options(mine);
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: string }).error).toContain("not turned on for you");
    expect(outsideWorkerAllowed(who.id, "claude-api")).toBe(false);
    expect((await adminSets(admin, who, ["claude-api"])).status).toBe(200);
    expect((await options(mine)).status).toBe(200);
  });
  test("a switch-off recorded before Home kept it per person is not overridden", async () => {
    const who = savedKey();
    db.insert(settingsChanges).values({ id: "schg-aaaaaaaa", key: "coding.person.outside_workers", scope: "person", actorRole: "owner", value: "[]", previous: JSON.stringify(["claude-api"]), direction: "changes", changedAt: new Date().toISOString(), hlc: "0" }).run();
    expect((await options(clientFor(who))).status).toBe(403);
    expect(outsideWorkerAllowed(who.id, "claude-api")).toBe(false);
  });
  test("the adult and coding gates still stand", async () => {
    const teen = savedKey(); db.update(people).set({ role: "teen" }).where(eq(people.id, teen.id)).run();
    expect((await options(clientFor({ ...teen, role: "teen" }))).status).toBe(403);
    expect(outsideWorkerAllowed(teen.id, "claude-api")).toBe(false);
    const who = savedKey(); setHouseholdSettingValue("coding.enabled", false);
    const c = clientFor(who); await options(c); await c.get("/api/code/accounts");
    expect(outsideWorkerAllowed(who.id, "claude-api")).toBe(false);
  });
});
