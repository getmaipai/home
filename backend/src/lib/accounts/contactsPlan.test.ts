import { expect, test } from "bun:test";
import { buildVcard, parseContactCard, type ContactPatch } from "./contactsVcard";
import type { IndexedCard, DuplicateGroup } from "./contactsMatch";
import {
  cardView,
  createPlanStore,
  deleteItem,
  diffPatch,
  mergeItem,
  noteItem,
  planHash,
  planToOps,
  updateItem,
  type ChangePlan,
  type PlanItem,
} from "./contactsPlan";

/** Build an IndexedCard from vcard fields; url defaults to a fake dav path. */
function indexed(name: string, extra?: ContactPatch, url = "/books/b1/x.vcf"): IndexedCard {
  const text = buildVcard({ uid: `uid-${name.toLowerCase().replace(/\s+/g, "-")}`, fn: name, ...extra });
  const card = parseContactCard(text);
  if (card === null) throw new Error("test fixture did not parse");
  return { url, card };
}

function planOf(items: PlanItem[]): ChangePlan {
  return { id: "plan-1", personId: "p1", createdAt: "2025-01-01T00:00:00Z", items };
}

test("diffPatch shows before and after and omits unchanged fields", () => {
  const c = indexed("Sage Marlow", {
    emails: [{ value: "sage@example.com" }],
    org: "Nova Labs",
  });
  const changes = diffPatch(c.card, { fn: "Sage M.", org: "Nova Labs" });
  expect(changes).toEqual([{ field: "name", before: "Sage Marlow", after: "Sage M." }]);
});

test("diffPatch joins lists with a comma space", () => {
  const c = indexed("Sage Marlow", { emails: [{ value: "a@example.com" }] });
  const changes = diffPatch(c.card, { emails: [{ value: "a@example.com" }, { value: "b@example.com" }] });
  expect(changes).toEqual([
    { field: "emails", before: "a@example.com", after: "a@example.com, b@example.com" },
  ]);
});

test("updateItem returns null when the patch changes nothing", () => {
  const c = indexed("Sage Marlow", { org: "Nova Labs" });
  expect(updateItem(c, { org: "Nova Labs" }, "u1")).toBeNull();
  expect(updateItem(c, { title: "Analyst" }, "u1")).not.toBeNull();
});

test("noteItem returns null when the note is already there", () => {
  const c = indexed("Sage Marlow", { note: "kept" });
  expect(noteItem(c, "kept", "n1")).toBeNull();
  const item = noteItem(c, "new note", "n1");
  expect(item).not.toBeNull();
});

test("mergeItem lists both cards and keepUrl is first", () => {
  const a = indexed("Sage Marlow", { emails: [{ value: "sage@example.com" }] }, "/books/b1/a.vcf");
  const b = indexed("Sage Marlow", { phones: [{ value: "+15550001111", type: "CELL" }] }, "/books/b1/b.vcf");
  const group: DuplicateGroup = { cards: [a, b], reasons: ["email"] };
  const item = mergeItem(group, { emails: [{ value: "sage@example.com" }] }, "m1");
  expect(item.kind).toBe("merge");
  if (item.kind !== "merge") return;
  expect(item.keepUrl).toBe("/books/b1/a.vcf");
  expect(item.deleteUrls).toEqual(["/books/b1/b.vcf"]);
  expect(item.cards.map((v) => v.url)).toEqual(["/books/b1/a.vcf", "/books/b1/b.vcf"]);
  expect(item.cards[1]!.phones).toEqual(["+15550001111"]);
  expect(item.reasons).toEqual(["email"]);
});

test("deleteItem carries the card view and reason", () => {
  const c = indexed("Marlow", { emails: [{ value: "bad" }] }, "/books/b1/d.vcf");
  const item = deleteItem(c, "bad_email", "d1");
  if (item.kind !== "delete") throw new Error("expected delete");
  expect(item.label).toBe("Marlow");
  expect(item.card.emails).toEqual(["bad"]);
  expect(item.reason).toBe("bad_email");
});

test("planHash is stable for key order and changes when a patch value changes", () => {
  const c = indexed("Sage Marlow", { org: "Nova Labs" });
  const one = updateItem(c, { org: "Nova Studio" }, "u1");
  const two = updateItem(c, { org: "Nova Studio" }, "u1");
  expect(one).not.toBeNull();
  expect(two).not.toBeNull();
  // Same content built with different key insertion order hashes the same.
  const reordered = { patch: { org: "Nova Studio" }, changes: [{ after: "Nova Studio", before: "Nova Labs", field: "org" }], label: "Sage Marlow", url: c.url, kind: "update", id: "u1" } as PlanItem;
  expect(planHash([one!])).toBe(planHash([reordered]));
  expect(planHash([two!])).toBe(planHash([one!]));
  const changed = updateItem(c, { org: "Other Studio" }, "u1");
  expect(planHash([changed!])).not.toBe(planHash([one!]));
  // Item order moves the hash too.
  const other = deleteItem(indexed("Marlow"), "empty", "d1");
  expect(planHash([one!, other])).not.toBe(planHash([other, one!]));
});

test("approve with the right hash and no skip returns every op", () => {
  const store = createPlanStore();
  const c = indexed("Sage Marlow", { org: "Nova Labs" }, "/books/b1/a.vcf");
  const d = deleteItem(indexed("Marlow", {}, "/books/b1/z.vcf"), "empty", "d1");
  const u = updateItem(c, { title: "Analyst" }, "u1")!;
  const parked = store.park(planOf([u, d]));
  const res = store.approve({ planId: parked.planId, hash: parked.hash, skip: [] });
  expect(res.ok).toBe(true);
  if (!res.ok) return;
  expect(res.items.length).toBe(2);
  expect(res.ops.map((op) => op.kind)).toEqual(["update", "delete"]);
});

test("approve with a skip and the hash of the remaining items returns only those", () => {
  const store = createPlanStore();
  const c = indexed("Sage Marlow", { org: "Nova Labs" }, "/books/b1/a.vcf");
  const u = updateItem(c, { title: "Analyst" }, "u1")!;
  const d = deleteItem(indexed("Marlow", {}, "/books/b1/z.vcf"), "empty", "d1");
  const parked = store.park(planOf([u, d]));
  const res = store.approve({ planId: parked.planId, hash: planHash([u]), skip: ["d1"] });
  expect(res.ok).toBe(true);
  if (!res.ok) return;
  expect(res.items).toEqual([u]);
  expect(res.ops).toEqual([{ kind: "update", url: c.url, patch: { title: "Analyst" } }]);
});

test("full-plan hash with a skip is hash_mismatch and the plan stays usable", () => {
  const store = createPlanStore();
  const c = indexed("Sage Marlow", { org: "Nova Labs" }, "/books/b1/a.vcf");
  const u = updateItem(c, { title: "Analyst" }, "u1")!;
  const d = deleteItem(indexed("Marlow", {}, "/books/b1/z.vcf"), "empty", "d1");
  const parked = store.park(planOf([u, d]));
  const bad = store.approve({ planId: parked.planId, hash: parked.hash, skip: ["d1"] });
  expect(bad).toEqual({ ok: false, reason: "hash_mismatch" });
  const good = store.approve({ planId: parked.planId, hash: planHash([u]), skip: ["d1"] });
  expect(good.ok).toBe(true);
});

test("a second approve is already_used even with a skip", () => {
  const store = createPlanStore();
  const c = indexed("Sage Marlow", { org: "Nova Labs" }, "/books/b1/a.vcf");
  const u = updateItem(c, { title: "Analyst" }, "u1")!;
  const d = deleteItem(indexed("Marlow", {}, "/books/b1/z.vcf"), "empty", "d1");
  const parked = store.park(planOf([u, d]));
  expect(store.approve({ planId: parked.planId, hash: parked.hash, skip: [] }).ok).toBe(true);
  expect(store.approve({ planId: parked.planId, hash: planHash([u]), skip: ["d1"] })).toEqual({
    ok: false,
    reason: "already_used",
  });
});

test("unknown plan id", () => {
  const store = createPlanStore();
  expect(store.approve({ planId: "nope", hash: "abc", skip: [] })).toEqual({
    ok: false,
    reason: "unknown_plan",
  });
});

test("expired with a ttl of 1000 and now + 2000", () => {
  const store = createPlanStore(1000);
  const c = indexed("Sage Marlow", { org: "Nova Labs" }, "/books/b1/a.vcf");
  const u = updateItem(c, { title: "Analyst" }, "u1")!;
  const parked = store.park(planOf([u]), 10_000);
  expect(store.approve({ planId: parked.planId, hash: parked.hash, skip: [] }, 12_000)).toEqual({
    ok: false,
    reason: "expired",
  });
});

test("all-skipped approve is empty", () => {
  const store = createPlanStore();
  const c = indexed("Sage Marlow", { org: "Nova Labs" }, "/books/b1/a.vcf");
  const u = updateItem(c, { title: "Analyst" }, "u1")!;
  const parked = store.park(planOf([u]));
  expect(store.approve({ planId: parked.planId, hash: parked.hash, skip: ["u1"] })).toEqual({
    ok: false,
    reason: "empty",
  });
});

test("planToOps maps a merge to a merge op with deleteUrls", () => {
  const a = indexed("Sage Marlow", { emails: [{ value: "sage@example.com" }] }, "/books/b1/a.vcf");
  const b = indexed("Sage Marlow", { emails: [{ value: "sage@example.com" }] }, "/books/b1/b.vcf");
  const group: DuplicateGroup = { cards: [a, b], reasons: ["email"] };
  const patch = { fn: "Sage Marlow", emails: [{ value: "sage@example.com" }] };
  const ops = planToOps([mergeItem(group, patch, "m1")]);
  expect(ops).toEqual([{ kind: "merge", keepUrl: "/books/b1/a.vcf", patch, deleteUrls: ["/books/b1/b.vcf"] }]);
});

test("planToOps maps every item kind onto its op", () => {
  const c = indexed("Sage Marlow", { org: "Nova Labs" }, "/books/b1/a.vcf");
  const items: PlanItem[] = [
    updateItem(c, { title: "Analyst" }, "u1")!,
    noteItem(c, "field note", "n1")!,
    deleteItem(c, "empty", "d1"),
    { id: "c1", kind: "create", addressBook: "/books/b1/", uid: "uid-new", label: "Nova", patch: { fn: "Nova" }, source: "email" },
    { id: "g1", kind: "group_set", addressBook: "/books/b1/", uid: "uid-g", name: "Crew", memberUids: ["uid-new"] },
  ];
  expect(planToOps(items)).toEqual([
    { kind: "update", url: c.url, patch: { title: "Analyst" } },
    { kind: "note_set", url: c.url, note: "field note" },
    { kind: "delete", url: c.url },
    { kind: "create", addressBook: "/books/b1/", uid: "uid-new", patch: { fn: "Nova" } },
    { kind: "group_set", addressBook: "/books/b1/", uid: "uid-g", name: "Crew", memberUids: ["uid-new"] },
  ]);
});
