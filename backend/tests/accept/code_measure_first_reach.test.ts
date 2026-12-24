// CODE-14 reach: a person can switch a session to measure-first (no second yes), and a finish with nothing measured is flagged.
import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { setHouseholdSettingValue } from "@/lib/settings";
import { resetDb } from "../reset-db";
import { TestClient } from "../client";
import { invalidateSessionCacheForPerson } from "@/middleware/auth";
import { measureFirstClosing } from "@/lib/codingInstructions";
import { addEntry, emptyLedger, parseLedgerLines } from "@/lib/codingLedger";
import type { PersonRow } from "@/types";

beforeEach(() => { resetDb(); setHouseholdSettingValue("coding.enabled", true); setHouseholdSettingValue("coding.adults_by_default", true); });

describe("CODE-14 reach", () => {
  test("PUT mode measure_first is accepted without a confirm and sticks", async () => {
    const client = new TestClient();
    await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const owner = db.select().from(people).where(eq(people.displayName, "Sage")).get() as PersonRow;
    invalidateSessionCacheForPerson(owner.id);
    const created = await client.post("/api/code/sessions", { title: "Switch", repo: { kind: "none", base_branch: "main", work_branch: "code/switch" }, environment_id: "cenv-default", mode: "ask", network: { policy: "none", hosts: [] }, mounts: [] });
    const session = await created.json() as { id: string };
    const put = await client.put(`/api/code/sessions/${session.id}/mode`, { mode: "measure_first" });
    expect(put.status).toBe(200);
    expect(await put.json()).toMatchObject({ mode: "measure_first" });
  });

  test("a finish with an empty ledger is flagged, not passed silently", () => {
    expect(measureFirstClosing("Done.", emptyLedger())).toContain("Nothing was measured");
  });

  test("canary: an unknown verb is rejected, a valid one is stored", () => {
    expect(() => addEntry(emptyLedger(), { verb: "guess" as never, text: "x" })).toThrow("unknown verb");
    expect(addEntry(emptyLedger(), { verb: "measure", text: "baseline" }).entries).toHaveLength(1);
    expect(parseLedgerLines("LEDGER guess: x\nLEDGER measure: y")).toMatchObject({ unknown: 1, entries: [{ verb: "measure" }] });
  });
});

describe("CODE-14 fix links", () => {
  test("the instruction says rows are numbered across all verbs, with an example", async () => {
    const { MEASURE_FIRST_INSTRUCTIONS } = await import("@/lib/codingInstructions");
    expect(MEASURE_FIRST_INSTRUCTIONS).toContain("across all verbs");
    expect(MEASURE_FIRST_INSTRUCTIONS).toContain("(fixes 2)");
  });

  async function run(verify: string) {
    const { createCodingSession, getSessionRow } = await import("@/lib/codingSessions");
    const { setCodingRuntime, submitTurn, turnFinished, __resetCodingTurnsForTests } = await import("@/lib/codingTurns");
    const { notVerified } = await import("@/lib/codingLedger");
    const { newPersonId } = await import("@/lib/id");
    const { nextHlc } = await import("@/lib/hlc");
    const id = newPersonId(); const at = new Date().toISOString();
    const person = db.insert(people).values({ id, displayName: "Sage", role: "owner", avatarSeed: id, source: "hub", createdAt: at, updatedAt: at, hlc: nextHlc() }).returning().get() as PersonRow;
    setCodingRuntime({ agent: { async runTurn({ host }) { host.emit({ kind: "text", text: `LEDGER measure: baseline\nLEDGER fix: guard null\n${verify}\n` }); return {}; } }, sandbox: { start: async () => undefined, stop: async () => undefined, destroy: async () => undefined } });
    const session = createCodingSession(person, { title: "Links", repo: { kind: "none", base_branch: "main", work_branch: "code/links" }, environment_id: "cenv-default", mode: "measure_first" });
    const { turn_id } = submitTurn(person, session.id, "go"); await turnFinished(turn_id);
    __resetCodingTurnsForTests(); setCodingRuntime(null);
    return notVerified(getSessionRow(person.id, session.id)!.ledger);
  }
  test("(fix entry 1) after one fix at row 2 links to that fix", async () => { expect(await run("LEDGER verify: passes [exit 0] (fix entry 1)")).toEqual([]); });
  test("(fixes 2) still links by row number", async () => { expect(await run("LEDGER verify: passes (fixes 2)")).toEqual([]); });
  test("(fixes 9) and (fix entry 5) link nothing", async () => {
    expect(await run("LEDGER verify: passes (fixes 9)")).toHaveLength(1);
    expect(await run("LEDGER verify: passes (fix entry 5)")).toHaveLength(1);
  });
});

test("the instruction forbids several entries on one line", async () => {
  const { MEASURE_FIRST_INSTRUCTIONS } = await import("@/lib/codingInstructions");
  expect(MEASURE_FIRST_INSTRUCTIONS).toContain("one LEDGER entry per line");
});
