// MAIL-ANALYZE-04: the mail undo recipes (imap_move_back, imap_flags_back, graph_restore, rules_restore) are wired into
// journalRunnersFor through injected adapters. Without an adapter the old fixed sentence still comes back.
import { describe, expect, test } from "bun:test";
import { db } from "@/db";
import { people } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { newPersonId } from "@/lib/id";
import { resetDb } from "../../../tests/reset-db";
import { undoJournalEntry } from "./changeJournal";
import { journalRunnersFor } from "./journalRunners";
import { applyOrganizePlan, planOrganize, type OrganizeAdapter } from "./mailOrganizeApply";
import { applyRulePlan, memoryRuleStore, planRules } from "./mailRules";

resetDb();
const SAGE = (() => {
  const id = newPersonId();
  const at = new Date().toISOString();
  return db.insert(people).values({ id, displayName: "sage", role: "adult", avatarSeed: id, source: "hub", createdAt: at, updatedAt: at, hlc: nextHlc() }).returning().get();
})();
const TAINT = { untrusted: true, private: true };

describe("mail undo wiring", () => {
  test("imap_move_back runs through journalRunnersFor with an injected IMAP adapter", async () => {
    const boxes = new Map([["1", "INBOX"]]);
    const adapter: OrganizeAdapter = {
      locate: async (ids) => ids.map((id) => ({ id, folder: boxes.get(id)!, flags: [] })),
      moveMessage: async (uid, _from, to) => { boxes.set(uid, to); },
      setFlags: async () => {},
    };
    const plan = planOrganize([{ kind: "trash", messageIds: ["1"], why: "scam" }], { trashFolder: "Trash" });
    const out = await applyOrganizePlan({ personId: SAGE.id, actionId: "w-1", batchId: "w-b1", taint: TAINT, account: "a1", plan, approval: { hash: plan.hash, optOut: [] }, adapter });
    expect(boxes.get("1")).toBe("Trash");
    const runners = journalRunnersFor(SAGE as never, { openImapRestore: async () => adapter });
    const res = await undoJournalEntry({ personId: SAGE.id, entryId: out.entryIds[0]!, runners });
    expect(res.ok).toBe(true);
    expect(boxes.get("1")).toBe("INBOX");
  });

  test("rules_restore runs through journalRunnersFor with an injected rules adapter", async () => {
    const store = memoryRuleStore([]);
    const rule = { id: "r1", name: "Shop", when: { from: "news@shop.example.net" }, then: { moveTo: "Promotions" } };
    const plan = planRules([rule], "icloud");
    const out = await applyRulePlan({ personId: SAGE.id, actionId: "w-2", taint: TAINT, account: "a1", plan, approval: { hash: plan.hash, optOut: [] }, adapter: store });
    expect(store.rules()).toHaveLength(1);
    const runners = journalRunnersFor(SAGE as never, { openRulesRestore: async () => store });
    expect((await undoJournalEntry({ personId: SAGE.id, entryId: out.entryId, runners })).ok).toBe(true);
    expect(store.rules()).toHaveLength(0);
  });

  test("with no adapter the runner keeps the fixed not-connected sentence", async () => {
    const runners = journalRunnersFor(SAGE as never);
    for (const kind of ["imap_move_back", "imap_flags_back", "graph_restore", "rules_restore"]) {
      await expect(runners[kind]!({ kind }, {})).rejects.toThrow("this kind of undo is not connected yet");
    }
  });
});
