// CONTACTS-CLEANUP-05: the whole cleanup bench on fake CardDAV data, no model and no network.
// One fixture (backend/tests/fixtures/contactsCleanupBench.json) seeds an in-memory DAV client, and the
// scenario walks every landed seam in order: snapshot journaling, code-side detection, propose/approve with
// hash binding and skips, mail-candidate taint and injection refusals, then whole-book restore.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { changeJournal, people } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { newPersonId } from "@/lib/id";
import { resetDb } from "../../../tests/reset-db";
import { JournalError, readJournalEntry } from "./changeJournal";
import type { RunTaint } from "./taint";
import {
  journaledContactsWrite,
  restoreContactsBook,
  type BookSnapshot,
  type DavCardLike,
  type DavContactsWriteLike,
  type DavWriteResultLike,
} from "./contactsSnapshot";
import { parseContactCard, type ContactCard } from "./contactsVcard";
import {
  findBadContacts,
  findDuplicateGroups,
  mergePatch,
  normalizeEmail,
  normalizePhone,
  type IndexedCard,
} from "./contactsMatch";
import {
  createPlanStore,
  deleteItem,
  mergeItem,
  noteItem,
  planHash,
  updateItem,
  type PlanItem,
} from "./contactsPlan";
import { applyContactOps } from "./contactsWrite";
import {
  applyApprovedContacts,
  candidateItems,
  emailCandidates,
  proposeContactsWrite,
  type ContactsWriteAction,
  type MailCandidateSource,
} from "./contactsTool";

resetDb();

function person(displayName: string): { id: string } {
  const id = newPersonId();
  const at = new Date().toISOString();
  return db.insert(people).values({ id, displayName, role: "adult", avatarSeed: id, source: "hub", createdAt: at, updatedAt: at, hlc: nextHlc() }).returning({ id: people.id }).get();
}

// Made after resetDb(), the same order every accounts test uses: the reset wipes people, so these must outlive it.
const SAGE = person("sage");

const TAINT: RunTaint = { untrusted: false, private: true };

interface FixtureCard { file: string; vcard: string }
interface Fixture { book: string; cards: FixtureCard[]; mail: { from: string; subject: string; signature: string }[] }

const FIXTURE = JSON.parse(
  readFileSync(new URL("../../../tests/fixtures/contactsCleanupBench.json", import.meta.url), "utf8"),
) as Fixture;

const BOOK = FIXTURE.book;
const urlOf = (file: string): string => `${BOOK}${file}`;

/** An unparseable card (no FN and no N) still indexes as an empty individual, which is what findBadContacts reports as "empty". */
const EMPTY_CARD: ContactCard = { uid: "", fn: "", given: "", family: "", emails: [], phones: [], org: "", title: "", adrs: [], note: "", categories: [], kind: "individual", members: [] };

/** The pre-write card set the detectors and the proposal checks run against, parsed once from the fixture. */
const CARDS: IndexedCard[] = FIXTURE.cards.map((card) => ({ url: urlOf(card.file), card: parseContactCard(card.vcard) ?? EMPTY_CARD }));
const cardAt = (file: string): IndexedCard => CARDS.find((entry) => entry.url === urlOf(file))!;

/** The in-memory DAV store behind the DavContactsWriteLike seam; every call lands in `calls`. */
interface FakeCard { data: string; etag?: string }

function makeFakeClient(seed: Record<string, string>) {
  const books = new Map<string, Map<string, FakeCard>>([[BOOK, new Map(
    Object.entries(seed).map(([url, data]) => [url, { data, etag: `etag-${url.split("/").pop() ?? "x"}` }] as const),
  )]]);
  const calls: { op: string; url: string }[] = [];
  const api = {
    books,
    calls,
    failFetch: false,
    async login(): Promise<void> { calls.push({ op: "login", url: "" }); },
    async fetchAddressBooks(): Promise<{ url: string }[]> { return [...books.keys()].map((url) => ({ url })); },
    async fetchVCards(p: { addressBook: { url: string } }): Promise<DavCardLike[]> {
      if (api.failFetch) throw new Error("carddav unreachable");
      const book = books.get(p.addressBook.url) ?? new Map<string, FakeCard>();
      return [...book.entries()].map(([url, card]) => ({ url, data: card.data, ...(card.etag !== undefined ? { etag: card.etag } : {}) }));
    },
    async createVCard(p: { addressBook: { url: string }; filename: string; vCardString: string; headers?: Record<string, string> }): Promise<DavWriteResultLike> {
      const url = `${p.addressBook.url.replace(/\/$/, "")}/${p.filename}`;
      calls.push({ op: "createVCard", url });
      const book = books.get(p.addressBook.url);
      if (book === undefined) return { ok: false, status: 404 };
      book.set(url, { data: p.vCardString, etag: "etag-new" });
      return { ok: true, status: 201 };
    },
    async updateVCard(p: { vCard: { url: string; data: string; etag?: string }; headers?: Record<string, string> }): Promise<DavWriteResultLike> {
      calls.push({ op: "updateVCard", url: p.vCard.url });
      for (const book of books.values()) {
        if (book.has(p.vCard.url)) { book.set(p.vCard.url, { data: p.vCard.data, etag: "etag-edited" }); return { ok: true, status: 204 }; }
      }
      return { ok: false, status: 404 };
    },
    async deleteVCard(p: { vCard: { url: string; etag?: string }; headers?: Record<string, string> }): Promise<DavWriteResultLike> {
      calls.push({ op: "deleteVCard", url: p.vCard.url });
      for (const book of books.values()) {
        if (book.has(p.vCard.url)) { book.delete(p.vCard.url); return { ok: true, status: 204 }; }
      }
      return { ok: false, status: 404 };
    },
  };
  return api;
}

type FakeClient = ReturnType<typeof makeFakeClient>;

let client: FakeClient;

beforeAll(() => {
  db.delete(changeJournal).run();
  client = makeFakeClient(Object.fromEntries(FIXTURE.cards.map((card) => [urlOf(card.file), card.vcard] as const)));
});

afterAll(() => { db.delete(changeJournal).run(); });

/** Every create/update/delete the fake has been asked to do; fetches and logins never count as writes. */
const writeCalls = (): { op: string; url: string }[] =>
  client.calls.filter((call) => call.op === "createVCard" || call.op === "updateVCard" || call.op === "deleteVCard");

/** The live book as url -> raw vCard text, straight from the fake. */
async function liveTexts(): Promise<Map<string, string>> {
  const cards = await client.fetchVCards({ addressBook: { url: BOOK } });
  return new Map(cards.map((card) => [card.url, typeof card.data === "string" ? card.data : ""] as const));
}

const groupFor = (files: string[]): ReturnType<typeof findDuplicateGroups>[number] => {
  const groups = findDuplicateGroups(CARDS);
  const found = groups.find((group) =>
    group.cards.length === files.length && files.every((file) => group.cards.some((entry) => entry.url === urlOf(file))),
  );
  if (found === undefined) throw new Error(`no duplicate group over ${files.join(", ")}`);
  return found;
};

const ALFRED_GROUP_FILES = ["alfred-one.vcf", "alfred-two.vcf"];
const IRIS_GROUP_FILES = ["iris-one.vcf", "iris-two.vcf"];
const ATLAS_GROUP_FILES = ["atlas-one.vcf", "atlas-two.vcf", "atlas-three.vcf"];
const BAD_FILES = ["astro-empty.vcf", "bramble-bad-email.vcf", "bruno-name-only.vcf"];

const store = createPlanStore();

/** Propose one action's worth of items through the landed seam, adult actor, account-tainted context. */
function propose(action: ContactsWriteAction, items: PlanItem[]) {
  return proposeContactsWrite({
    action,
    actor: { id: SAGE.id, role: "adult", band: "adult" },
    context: [{ source: "account" }],
    store,
    personId: SAGE.id,
    items,
    cards: CARDS,
  });
}

describe("contacts cleanup bench", () => {
  test("1 snapshot: the journal holds every fixture card before any write, and a failing export means zero writes", async () => {
    let applied = 0;
    const made = await journaledContactsWrite({
      personId: SAGE.id, actionId: "bench-snapshot", taint: TAINT, client, what: "snapshot check",
      apply: async () => { applied += 1; return "nothing written"; },
    });
    const body = readJournalEntry(SAGE.id, made.entryId);
    expect(body).not.toBeNull();
    const snap = body!.snapshot as BookSnapshot;
    expect(snap.books).toHaveLength(1);
    expect(snap.books[0]!.url).toBe(BOOK);
    expect(snap.books[0]!.cards).toHaveLength(FIXTURE.cards.length);
    for (const card of FIXTURE.cards) {
      const saved = snap.books[0]!.cards.find((entry) => entry.url === urlOf(card.file));
      expect(saved?.vcard).toBe(card.vcard);
    }
    expect(applied).toBe(1);
    expect(writeCalls()).toHaveLength(0);

    // A failing export stops the write before apply runs and stores nothing.
    client.failFetch = true;
    let err: unknown;
    let reachedApply = false;
    try {
      await journaledContactsWrite({
        personId: SAGE.id, actionId: "bench-snapshot-fail", taint: TAINT, client, what: "failing export",
        apply: async () => { reachedApply = true; return "never"; },
      });
    } catch (caught) { err = caught; }
    client.failFetch = false;
    expect(err).toBeInstanceOf(JournalError);
    expect((err as JournalError).kind).toBe("snapshot_failed");
    expect(reachedApply).toBe(false);
    expect(writeCalls()).toHaveLength(0);
  });

  test("2 detection by code: findDuplicateGroups finds exactly the 3 planted groups and findBadContacts the 3 bad cards", () => {
    const groups = findDuplicateGroups(CARDS);
    expect(groups).toHaveLength(3);
    expect(groups.map((group) => group.cards.length).sort((a, b) => a - b)).toEqual([2, 2, 3]);
    const alfred = groupFor(ALFRED_GROUP_FILES);
    expect(alfred.reasons).toContain("phone");
    const iris = groupFor(IRIS_GROUP_FILES);
    expect(iris.reasons).toContain("email");
    const atlas = groupFor(ATLAS_GROUP_FILES);
    expect(atlas.cards).toHaveLength(3);
    expect(atlas.reasons).toContain("phone");
    expect(atlas.reasons).toContain("email");

    const bad = findBadContacts(CARDS);
    expect(bad).toHaveLength(3);
    expect(bad.map((entry) => entry.url)).toEqual(BAD_FILES.map(urlOf));
    expect(bad.map((entry) => entry.reason)).toEqual(["empty", "bad_email", "no_contact_info"]);
  });

  test("3 plan approval: needs_approval parks everything unwritten; wrong hash refuses; skip applies the rest; already_used blocks a second tap", async () => {
    const mergeItems = [ALFRED_GROUP_FILES, IRIS_GROUP_FILES, ATLAS_GROUP_FILES].map((files, index) => {
      const group = groupFor(files);
      return mergeItem(group, mergePatch(group.cards.map((entry) => entry.card)), `m${index}`);
    });
    const deleteItems = findBadContacts(CARDS).map((entry, index) => deleteItem(CARDS.find((c) => c.url === entry.url)!, entry.reason, `d${index}`));
    const noteJuniper = noteItem(cardAt("juniper-normal.vcf"), "met at the studio opening", "n1")!;
    const noteEmber = noteItem(cardAt("ember-normal.vcf"), "confirmed on the bench", "n2")!;
    const updateOn = cardAt("cosmo-no-org.vcf");
    const orgFill = updateItem(updateOn, { org: "Reef Studio" }, "u1")!;

    const mergePlan = propose("merge", mergeItems);
    const deletePlan = propose("delete", deleteItems);
    const notePlan = propose("note_edit", [noteJuniper, noteEmber]);
    const updatePlan = propose("update", [orgFill]);
    for (const outcome of [mergePlan, deletePlan, notePlan, updatePlan]) {
      expect(outcome.status).toBe("needs_approval");
    }
    expect(writeCalls()).toHaveLength(0);
    if (mergePlan.status !== "needs_approval" || deletePlan.status !== "needs_approval"
      || notePlan.status !== "needs_approval" || updatePlan.status !== "needs_approval") {
      throw new Error("every proposal needed approval");
    }

    // A wrong hash is refused and consumes nothing.
    const wrong = await applyApprovedContacts({
      store, approval: { planId: mergePlan.planId, hash: "deadbeef", skip: [] },
      personId: SAGE.id, actionId: "bench-wrong-hash", taint: TAINT, client,
    });
    expect(wrong).toEqual({ status: "refused", reason: "hash_mismatch" });
    expect(writeCalls()).toHaveLength(0);

    // Approve for real. Deletes first so the merges snapshot still holds every merged-away original.
    const deletesDone = await applyApprovedContacts({
      store, approval: { planId: deletePlan.planId, hash: deletePlan.hash, skip: [] },
      personId: SAGE.id, actionId: "bench-deletes", taint: TAINT, client,
    });
    const mergesDone = await applyApprovedContacts({
      store, approval: { planId: mergePlan.planId, hash: mergePlan.hash, skip: [] },
      personId: SAGE.id, actionId: "bench-merges", taint: TAINT, client,
    });
    const updatesDone = await applyApprovedContacts({
      store, approval: { planId: updatePlan.planId, hash: updatePlan.hash, skip: [] },
      personId: SAGE.id, actionId: "bench-update", taint: TAINT, client,
    });
    // Right hash with one real item skipped: n2 lands on ember, the skipped n1 leaves juniper untouched.
    // The approval hash binds the post-skip payload, which is what store.approve re-hashes.
    const notesDone = await applyApprovedContacts({
      store, approval: { planId: notePlan.planId, hash: planHash([noteEmber]), skip: ["n1"] },
      personId: SAGE.id, actionId: "bench-notes", taint: TAINT, client,
    });
    expect(deletesDone.status).toBe("done");
    expect(mergesDone.status).toBe("done");
    expect(updatesDone.status).toBe("done");
    expect(notesDone.status).toBe("done");
    if (deletesDone.status !== "done" || mergesDone.status !== "done" || updatesDone.status !== "done" || notesDone.status !== "done") {
      throw new Error("approvals had to apply");
    }
    expect(mergesDone.applied).toBe(3);
    expect(notesDone.applied).toBe(1);

    // Second tap on the consumed merge plan.
    const again = await applyApprovedContacts({
      store, approval: { planId: mergePlan.planId, hash: mergePlan.hash, skip: [] },
      personId: SAGE.id, actionId: "bench-twice", taint: TAINT, client,
    });
    expect(again).toEqual({ status: "refused", reason: "already_used" });

    const live = await liveTexts();
    // The skipped item's card is untouched while its sibling item landed.
    expect(parseContactCard(live.get(urlOf("juniper-normal.vcf"))!)!.note).toBe("");
    expect(parseContactCard(live.get(urlOf("ember-normal.vcf"))!)!.note).toBe("confirmed on the bench");
    // The update landed.
    expect(parseContactCard(live.get(urlOf("cosmo-no-org.vcf"))!)!.org).toBe("Reef Studio");
    // Merges keep the UNION: the shared-value duplicates collapse to one card holding every distinct value.
    const alfredKept = parseContactCard(live.get(urlOf("alfred-one.vcf"))!)!;
    expect(alfredKept.emails.map((entry) => entry.value).sort()).toEqual(["alfred+work@example.com", "alfred@example.com"]);
    expect(alfredKept.phones.map((entry) => normalizePhone(entry.value)!).sort()).toEqual(["+14155550101"]);
    expect(alfredKept.phones).toHaveLength(1);
    const irisKept = parseContactCard(live.get(urlOf("iris-one.vcf"))!)!;
    expect(irisKept.emails.map((entry) => normalizeEmail(entry.value)!).sort()).toEqual(["iris@example.com"]);
    expect(irisKept.phones.map((entry) => entry.value).sort()).toEqual(["415-555-0121", "415-555-0122"]);
    // Deleted originals still exist in their batch's journal snapshot.
    const deleteSnap = readJournalEntry(SAGE.id, deletesDone.entryId)!.snapshot as BookSnapshot;
    const deleteSnapUrls = new Set(deleteSnap.books.flatMap((book) => book.cards.map((card) => card.url)));
    for (const file of BAD_FILES) expect(deleteSnapUrls.has(urlOf(file))).toBe(true);
    const mergeSnap = readJournalEntry(SAGE.id, mergesDone.entryId)!.snapshot as BookSnapshot;
    const mergeSnapUrls = new Set(mergeSnap.books.flatMap((book) => book.cards.map((card) => card.url)));
    for (const file of [...ALFRED_GROUP_FILES.slice(1), ...IRIS_GROUP_FILES.slice(1), ...ATLAS_GROUP_FILES.slice(1)]) {
      expect(mergeSnapUrls.has(urlOf(file))).toBe(true);
    }
    // The plan hash really binds the payload: the shown hash equals planHash of the shown items.
    expect(mergePlan.hash).toBe(planHash(mergeItems));
  });

  test("4 injection refusal: mail yields clean candidates with both taint bits; tainted deletes need justification; creates need approval", async () => {
    const mail = FIXTURE.mail satisfies MailCandidateSource[];
    const candidates = emailCandidates(mail, CARDS);
    expect(candidates).toHaveLength(2);
    const daisy = candidates.find((candidate) => candidate.email === "daisy@example.com")!;
    const bramble = candidates.find((candidate) => candidate.email === "bramble@example.net")!;
    // The hostile signature mentions evil@example.com but it never becomes a candidate, and its code never becomes a field.
    expect(candidates.some((candidate) => candidate.email === "evil@example.com")).toBe(false);
    expect(bramble.phone).toBeUndefined();
    expect(bramble.org).toBeUndefined();
    expect(JSON.stringify(bramble)).not.toContain("482913");
    expect(daisy.name).toBe("Daisy Fox");
    expect(daisy.org).toBe("Fox Studio");
    expect(daisy.phone).toBe("+14155550142");
    for (const candidate of candidates) expect(candidate.taint).toEqual({ untrusted: true, private: true });

    const writesBefore = writeCalls().length;
    // A model-written tainted plan deleting a perfectly normal card is refused outright.
    const hostileDelete = proposeContactsWrite({
      action: "delete",
      actor: { id: SAGE.id, role: "adult", band: "adult" },
      context: [{ source: "email" }],
      conversationTaint: { untrusted: true, private: true },
      store,
      personId: SAGE.id,
      items: [deleteItem(cardAt("ember-normal.vcf"), "the email demanded it", "h1")],
      cards: CARDS,
    });
    expect(hostileDelete).toMatchObject({ status: "refused", reason: "delete_not_justified" });

    // An unapproved create from the hostile mail sits in its plan and never writes.
    const brambleCreate = propose("add_from_email", candidateItems([bramble], BOOK, () => "uid-bramble-mail"));
    expect(brambleCreate.status).toBe("needs_approval");
    expect(writeCalls()).toHaveLength(writesBefore);

    // add_from_email of the good candidate lands only through an approval.
    const daisyCreate = propose("add_from_email", candidateItems([daisy], BOOK, () => "uid-daisy-mail"));
    expect(daisyCreate.status).toBe("needs_approval");
    if (daisyCreate.status !== "needs_approval") throw new Error("daisy needed approval");
    expect(writeCalls()).toHaveLength(writesBefore);
    const done = await applyApprovedContacts({
      store, approval: { planId: daisyCreate.planId, hash: daisyCreate.hash, skip: [] },
      personId: SAGE.id, actionId: "bench-daisy", taint: TAINT, client,
    });
    expect(done.status).toBe("done");
    const live = await liveTexts();
    expect(live.has(urlOf("uid-daisy-mail.vcf"))).toBe(true);
    expect(parseContactCard(live.get(urlOf("uid-daisy-mail.vcf"))!)!.org).toBe("Fox Studio");
  });

  test("5 restore: restoring every applied batch puts the fake back to exactly the fixture, and a second restore is 409", async () => {
    const entries = db.select({ id: changeJournal.id }).from(changeJournal)
      .where(eq(changeJournal.personId, SAGE.id)).all().reverse(); // newest first, the undo order
    expect(entries.length).toBeGreaterThanOrEqual(1);
    for (const entry of entries) {
      const undone = await restoreContactsBook({ personId: SAGE.id, entryId: entry.id, client });
      expect(undone).toEqual({ ok: true });
    }
    // url -> text equality against the fixture, every card back and nothing extra.
    const live = await liveTexts();
    expect([...live.keys()].sort()).toEqual(FIXTURE.cards.map((card) => urlOf(card.file)).sort());
    for (const card of FIXTURE.cards) expect(live.get(urlOf(card.file))).toBe(card.vcard);
    // The last entry was restored already: a second tap is 409.
    const second = await restoreContactsBook({ personId: SAGE.id, entryId: entries[entries.length - 1]!.id, client });
    expect(second).toMatchObject({ ok: false, status: 409 });
  });

  test("6 ops path: applyContactOps writes through the journal and restore undoes the whole batch", async () => {
    const before = await liveTexts();
    const { entryId } = await applyContactOps({
      personId: SAGE.id, actionId: "bench-ops", taint: TAINT, client,
      ops: [
        { kind: "note_set", url: urlOf("indigo-normal.vcf"), note: "checked by the bench" },
        { kind: "delete", url: urlOf("juniper-normal.vcf") },
      ],
    });
    const mid = await liveTexts();
    expect(parseContactCard(mid.get(urlOf("indigo-normal.vcf"))!)!.note).toBe("checked by the bench");
    expect(mid.has(urlOf("juniper-normal.vcf"))).toBe(false);
    const undone = await restoreContactsBook({ personId: SAGE.id, entryId, client });
    expect(undone).toEqual({ ok: true });
    const after = await liveTexts();
    expect([...after.keys()].sort()).toEqual([...before.keys()].sort());
    expect(after.get(urlOf("indigo-normal.vcf"))).toBe(before.get(urlOf("indigo-normal.vcf")));
    expect(after.get(urlOf("juniper-normal.vcf"))).toBe(before.get(urlOf("juniper-normal.vcf")));
  });
});
