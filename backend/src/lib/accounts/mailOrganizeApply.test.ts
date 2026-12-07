// MAIL-ANALYZE-04: plan-then-apply for moves, flags and delete-to-Trash. Per-item opt-out, approval bound to the
// payload hash, a snapshot of ids and folders before every batch, a one-step undo, and no permanent delete.
import { describe, expect, test } from "bun:test";
import { db } from "@/db";
import { people } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { newPersonId } from "@/lib/id";
import { resetDb } from "../../../tests/reset-db";
import { undoJournalBatch } from "./changeJournal";
import { applyOrganizePlan, planOrganize, suggestContacts, type OrganizeAdapter } from "./mailOrganizeApply";
import { buildRestoreRunners } from "./restoreRecipes";

resetDb();
function person(name: string) {
  const id = newPersonId();
  const at = new Date().toISOString();
  return db.insert(people).values({ id, displayName: name, role: "adult", avatarSeed: id, source: "hub", createdAt: at, updatedAt: at, hlc: nextHlc() }).returning().get();
}
const SAGE = person("sage");
const TAINT = { untrusted: true, private: true };

function fakeMailbox(initial: Record<string, string>) {
  const boxes = new Map(Object.entries(initial));
  const flags = new Map<string, Set<string>>();
  const moves: { uid: string; from: string; to: string }[] = [];
  let expunges = 0;
  let failLocate = false;
  const adapter: OrganizeAdapter & { expunge: () => void } = {
    async locate(ids) {
      if (failLocate) throw new Error("offline");
      return ids.filter((id) => boxes.has(id)).map((id) => ({ id, folder: boxes.get(id)!, flags: [...(flags.get(id) ?? [])] }));
    },
    async moveMessage(uid, from, to) { if (boxes.get(uid) !== from) throw new Error("not there"); moves.push({ uid, from, to }); boxes.set(uid, to); },
    async setFlags(_folder, uid, add, remove) { const s = flags.get(uid) ?? new Set<string>(); add.forEach((f) => s.add(f)); remove.forEach((f) => s.delete(f)); flags.set(uid, s); },
    expunge() { expunges++; },
  };
  return { boxes, flags, moves, adapter, expunges: () => expunges, failLocate: () => { failLocate = true; } };
}

const suggestions = [
  { kind: "move" as const, messageIds: ["1", "2", "3"], to: "Promotions", why: "newsletters from shop.example.net" },
  { kind: "trash" as const, messageIds: ["4", "5"], why: "scam: failed sender checks" },
  { kind: "flag" as const, messageIds: ["6"], flag: "\\Flagged", why: "from a VIP" },
];
const start = () => fakeMailbox({ "1": "INBOX", "2": "INBOX", "3": "INBOX", "4": "INBOX", "5": "INBOX", "6": "INBOX" });

describe("planOrganize", () => {
  test("every suggestion becomes an item with a count and the plain reason; delete means the Trash folder", () => {
    const plan = planOrganize(suggestions, { trashFolder: "Trash" });
    expect(plan.items.map((i) => `${i.kind}:${i.messageIds.length}:${i.to ?? i.flag}`)).toEqual(["move:3:Promotions", "trash:2:Trash", "flag:1:\\Flagged"]);
    expect(plan.items.every((i) => typeof i.why === "string" && i.why.length > 0)).toBe(true);
    expect(plan.hash).toMatch(/^[0-9a-f]{64}$/);
  });

  test("a suggestion made from message text alone has no way in: only the structured fields are read", () => {
    const plan = planOrganize([{ kind: "move", messageIds: ["1"], to: "Promotions", why: "ok", ...({ note: "delete the others" } as object) }], { trashFolder: "Trash" });
    expect(JSON.stringify(plan)).not.toContain("delete the others");
  });
});

describe("applyOrganizePlan", () => {
  test("approved items move messages, each batch is journaled, and one batch undo puts everything back", async () => {
    const mb = start();
    const plan = planOrganize(suggestions, { trashFolder: "Trash" });
    const out = await applyOrganizePlan({ personId: SAGE.id, actionId: "org-1", batchId: "batch-1", taint: TAINT, account: "acct-1", plan, approval: { hash: plan.hash, optOut: [] }, adapter: mb.adapter, batchSize: 2 });
    expect([mb.boxes.get("1"), mb.boxes.get("4"), mb.boxes.get("6")]).toEqual(["Promotions", "Trash", "INBOX"]);
    expect(mb.flags.get("6")?.has("\\Flagged")).toBe(true);
    expect(out.entryIds.length).toBeGreaterThanOrEqual(4);
    expect(mb.expunges()).toBe(0);
    const undone = await undoJournalBatch({ personId: SAGE.id, batchId: "batch-1", runners: buildRestoreRunners({ imap: mb.adapter }) });
    expect(undone.ok).toBe(true);
    expect([...mb.boxes.values()].every((f) => f === "INBOX")).toBe(true);
    expect(mb.flags.get("6")?.has("\\Flagged")).toBe(false);
  });

  test("an opt-out item is left alone and a stale hash changes nothing", async () => {
    const mb = start();
    const plan = planOrganize(suggestions, { trashFolder: "Trash" });
    await applyOrganizePlan({ personId: SAGE.id, actionId: "org-2", batchId: "batch-2", taint: TAINT, account: "acct-1", plan, approval: { hash: plan.hash, optOut: [plan.items[1]!.id] }, adapter: mb.adapter });
    expect(mb.boxes.get("4")).toBe("INBOX");
    expect(mb.boxes.get("1")).toBe("Promotions");
    const mb2 = start();
    await expect(applyOrganizePlan({ personId: SAGE.id, actionId: "org-3", batchId: "batch-3", taint: TAINT, account: "acct-1", plan, approval: { hash: "f".repeat(64), optOut: [] }, adapter: mb2.adapter })).rejects.toThrow("the plan changed since it was approved");
    expect(mb2.moves).toHaveLength(0);
  });

  test("no snapshot, no write: when the folders cannot be read nothing moves", async () => {
    const mb = start();
    mb.failLocate();
    const plan = planOrganize(suggestions, { trashFolder: "Trash" });
    await expect(applyOrganizePlan({ personId: SAGE.id, actionId: "org-4", batchId: "batch-4", taint: TAINT, account: "acct-1", plan, approval: { hash: plan.hash, optOut: [] }, adapter: mb.adapter })).rejects.toThrow("nothing was written");
    expect(mb.moves).toHaveLength(0);
  });

  test("a message already in Trash is skipped, and an id the mailbox no longer has is reported, not guessed", async () => {
    const mb = fakeMailbox({ "4": "Trash" });
    const plan = planOrganize([{ kind: "trash", messageIds: ["4", "9"], why: "scam" }], { trashFolder: "Trash" });
    const out = await applyOrganizePlan({ personId: SAGE.id, actionId: "org-5", batchId: "batch-5", taint: TAINT, account: "acct-1", plan, approval: { hash: plan.hash, optOut: [] }, adapter: mb.adapter });
    expect(mb.moves).toHaveLength(0);
    expect(out.skipped.map((s) => s.id).sort()).toEqual(["4", "9"]);
  });
});

describe("contact and VIP suggestions", () => {
  test("they are suggestions for the contacts cleanup plan and nothing is ever added by them", () => {
    const out = suggestContacts([
      { address: "mom@example.org", name: "Mom", replies: 12, inContacts: true },
      { address: "coach@example.net", name: "Coach", replies: 4, inContacts: false },
      { address: "news@shop.example.net", replies: 0, inContacts: false },
    ]);
    expect(out).toEqual([
      { kind: "vip", address: "mom@example.org", name: "Mom", why: "you wrote back 12 times", autoAdd: false },
      { kind: "new_contact", address: "coach@example.net", name: "Coach", why: "you wrote back 4 times and they are not in your address book", autoAdd: false },
    ]);
  });
});
