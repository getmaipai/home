// PREP-47: a provider the person set up is never hidden without a reason. The options route answers 200 with a state and a plain line, and logs both.
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { __setLoginProbeForTests, loginReadyFor } from "@/lib/codingAccounts";
import { setOutsideCredentialCheck, setOutsideFenceCheck } from "@/lib/codingOutside";
import { accountsCredentialCheck } from "@/lib/codingOutsideCredentials";
import { __resetClaudeOffersForTests } from "@/lib/codingWorkers/claudeCodeOffer";
import { __setClaudeOfferSourceForTests } from "@/routes/codingClaudeCode";
import type { PersonRow } from "@/types";
import { TestClient } from "./client";
import { startRig } from "./codingRig";
import { REPLAY, fixturePath, useTestHomes } from "./codingClaudeCodeHarness";

const URL = "/api/code/workers/claude-code/options";
let base: ReturnType<typeof startRig>; let client: TestClient; let sage: PersonRow;

beforeEach(async () => {
  base = startRig(); useTestHomes(); __resetClaudeOffersForTests();
  client = new TestClient(); await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  sage = db.select().from(people).where(eq(people.displayName, "Sage")).get() as PersonRow;
  const dir = mkdtempSync(join(tmpdir(), "offer-setup-"));
  __setClaudeOfferSourceForTests({ cwd: dir, launch: () => ({ cmd: process.execPath, args: [REPLAY, fixturePath("start")], env: { REPLAY_LOG: join(dir, "sent"), REPLAY_PID: join(dir, "pid"), REPLAY_ENV: join(dir, "env") } }) });
  __setLoginProbeForTests(async () => ({ ran: true, exit: 0, out: '{"loggedIn":true}' }));
  setOutsideCredentialCheck(accountsCredentialCheck);
});
afterEach(() => { __setClaudeOfferSourceForTests(null); __setLoginProbeForTests(null); setOutsideCredentialCheck(null); setOutsideFenceCheck(null); __resetClaudeOffersForTests(); base.restore(); });

describe("a set-up provider is not hidden", () => {
  test("the first ask after a restart waits for the sign-in check instead of refusing", async () => {
    const res = await client.get(URL);
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).state).toBe("ready");
  });
  test("when the fence cannot run, the answer carries the reason and the hub log has it", async () => {
    await loginReadyFor(sage.id, "claude_code");
    setOutsideFenceCheck(() => "The safety fence cannot run on this computer. Ask an admin to check it.");
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const res = await client.get(URL);
      expect(res.status).toBe(200);
      const body = (await res.json()) as any;
      expect(body.state).toBe("not_installed"); expect(body.line).toMatch(/fence cannot run/); expect(body.models).toEqual([]);
      expect(warn.mock.calls.flat().join(" ")).toMatch(/claude-code options.*not_installed.*fence cannot run/);
    } finally { warn.mockRestore(); }
  });
});
