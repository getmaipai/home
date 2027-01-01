// The demo hub (replay agent serving, dev only) shows made-up usage readings for the outside workers, so the usage screens can be looked at with no account.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { setOutsideCredentialCheck } from "@/lib/codingOutside";
import { markReplayServing } from "@/lib/codingReplay";
import { invalidateSessionCacheForPerson } from "@/middleware/auth";
import type { PersonRow } from "@/types";
import { TestClient } from "./client";
import { startRig } from "./codingRig";
import { useTestHomes } from "./codingClaudeCodeHarness";

const URLS = { claude: "/api/code/workers/claude-code/options", codex: "/api/code/workers/codex/options" };
let base: ReturnType<typeof startRig>; let client: TestClient; let sage: PersonRow;
beforeEach(async () => {
  base = startRig(); useTestHomes();
  client = new TestClient(); await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  sage = db.select().from(people).where(eq(people.displayName, "Sage")).get() as PersonRow;
  setOutsideCredentialCheck(() => false); markReplayServing(true);
});
afterEach(() => { markReplayServing(false); setOutsideCredentialCheck(null); base.restore(); });

describe("demo usage readings", () => {
  test("an adult on the demo hub sees ready outside workers with limit windows", async () => {
    for (const url of Object.values(URLS)) {
      const res = await client.get(url);
      expect(res.status).toBe(200);
      const body = await res.json() as any;
      expect(body.state).toBe("ready");
      expect(body.limits.windows.length).toBeGreaterThan(0);
      for (const w of body.limits.windows) expect(w.used_percent).toBeGreaterThan(0);
    }
  });
  test("a child is still refused on the demo hub", async () => {
    db.update(people).set({ role: "child", controls: null }).where(eq(people.id, sage.id)).run(); invalidateSessionCacheForPerson(sage.id);
    for (const url of Object.values(URLS)) expect((await client.get(url)).status).toBe(403);
  });
  test("off the demo hub a person with no account is refused as before", async () => {
    markReplayServing(false);
    for (const url of Object.values(URLS)) expect((await client.get(url)).status).toBe(403);
  });
});
