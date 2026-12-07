// CONTACTS-CLEANUP-02b: contact writes through the journal. The fake client from contactsSnapshot.test.ts
// stands in for tsdav; every write is recorded so the tests can assert what ran.
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { changeJournal, people } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { newPersonId } from "@/lib/id";
import { resetDb } from "../../../tests/reset-db";
import { readJournalEntry } from "./changeJournal";
import type { RunTaint } from "./taint";
import { CONTACTS_BOOK_RESTORE, restoreContactsBook, type DavCardLike, type DavContactsWriteLike, type DavWriteResultLike } from "./contactsSnapshot";
import { parseContactCard } from "./contactsVcard";
import { applyContactOps, describeOps, type ContactOp } from "./contactsWrite";

resetDb();

function person(displayName: string): { id: string } {
  const id = newPersonId();
  const at = new Date().toISOString();
  return db.insert(people).values({ id, displayName, role: "adult", avatarSeed: id, source: "hub", createdAt: at, updatedAt: at, hlc: nextHlc() }).returning({ id: people.id }).get();
}

// Made after resetDb(), the same order every accounts test uses: the reset wipes people, so these must outlive it.
const SAGE = person("sage");

const TAINT: RunTaint = { untrusted: false, private: true };

const BOOK_A = "https://dav.example.com/books/personal/";
const A1 = BOOK_A + "sage.vcf";
const A2 = BOOK_A + "marlow.vcf";
const A3 = BOOK_A + "nova.vcf";

const encode = (text: string): Uint8Array => new TextEncoder().encode(text);
const decode = (data: unknown): string | undefined => (typeof data === "string" ? data : data instanceof Uint8Array ? new TextDecoder().decode(data) : undefined);

/** A card text with an email, a photo and a note, for the patch tests. */
const CARD_TEXT = (fn: string, email: string): string =>
  `BEGIN:VCARD\r\nVERSION:3.0\r\nFN:${fn}\r\nN:${fn};;;;\r\nEMAIL;TYPE=WORK:${email}\r\nPHOTO;ENCODING=b:AAECAw==\r\nNOTE:old note\r\nEND:VCARD\r\n`;

/** The in-memory DAV store: book url -> card url -> card. Every call lands in `calls`. */
interface FakeCard { data: string | Uint8Array; etag?: string }

function fakeClient(seed: Record<string, Record<string, string | Uint8Array>> = {}) {
  const books = new Map<string, Map<string, FakeCard>>(
    Object.entries(seed).map(([bookUrl, cards]) => [
      bookUrl,
      new Map(Object.entries(cards).map(([url, data]) => [url, { data, etag: `etag-${url.split("/").pop() ?? "x"}` }])),
    ]),
  );
  const calls: { op: string; url: string }[] = [];
  const api = {
    books,
    calls,
    failCreate: false,
    fetchThrows: false,
    async login(): Promise<void> { calls.push({ op: "login", url: "" }); },
    async fetchAddressBooks(): Promise<{ url: string }[]> { return [...books.keys()].map((url) => ({ url })); },
    async fetchVCards(p: { addressBook: { url: string } }): Promise<DavCardLike[]> {
      if (api.fetchThrows) throw new Error("carddav unreachable");
      calls.push({ op: "fetchVCards", url: p.addressBook.url });
      const book = books.get(p.addressBook.url) ?? new Map<string, FakeCard>();
      return [...book.entries()].map(([url, card]) => ({ url, data: card.data, ...(card.etag !== undefined ? { etag: card.etag } : {}) }));
    },
    async createVCard(p: { addressBook: { url: string }; filename: string; vCardString: string; headers?: Record<string, string> }): Promise<DavWriteResultLike> {
      const url = `${p.addressBook.url.replace(/\/$/, "")}/${p.filename}`;
      calls.push({ op: "createVCard", url });
      if (api.failCreate) return { ok: false, status: 403 };
      (books.get(p.addressBook.url) ?? new Map()).set(url, { data: p.vCardString, etag: "etag-new" });
      return { ok: true, status: 201 };
    },
    async updateVCard(p: { vCard: { url: string; data: string; etag?: string }; headers?: Record<string, string> }): Promise<DavWriteResultLike> {
      calls.push({ op: "updateVCard", url: p.vCard.url });
      for (const book of books.values()) {
        if (book.has(p.vCard.url)) {
          book.set(p.vCard.url, { data: p.vCard.data, etag: "etag-edited" });
          return { ok: true, status: 204 };
        }
      }
      return { ok: false, status: 404 };
    },
    async deleteVCard(p: { vCard: { url: string; etag?: string }; headers?: Record<string, string> }): Promise<DavWriteResultLike> {
      calls.push({ op: "deleteVCard", url: p.vCard.url });
      for (const book of books.values()) {
        if (book.has(p.vCard.url)) {
          book.delete(p.vCard.url);
          return { ok: true, status: 204 };
        }
      }
      return { ok: false, status: 404 };
    },
  };
  return api;
}

type FakeClient = ReturnType<typeof fakeClient>;

/** Every card the fake store holds right now, as url -> decoded text. */
function storeText(client: FakeClient): Map<string, string> {
  const out = new Map<string, string>();
  for (const book of client.books.values()) {
    for (const [url, card] of book.entries()) out.set(url, decode(card.data) ?? "");
  }
  return out;
}

/** Lines of a card text with any NOTE line removed, for the note_set "everything else identical" check. */
function linesWithoutNote(text: string): string[] {
  return text.split("\r\n").filter((line) => !/^NOTE[;:]/i.test(line));
}

function seedThree(): FakeClient {
  return fakeClient({ [BOOK_A]: { [A1]: CARD_TEXT("sage", "a@example.com"), [A2]: CARD_TEXT("marlow", "b@example.com"), [A3]: CARD_TEXT("nova", "c@example.com") } });
}

beforeEach(() => {
  // reset-db.ts predates change_journal and cannot list it, so this file clears its own rows; people is cleared there.
  db.delete(changeJournal).run();
});

afterAll(() => { db.delete(changeJournal).run(); });

describe("contacts write ops", () => {
  test("(1) create puts the card in the fake and the journal entry has kind contacts_book_restore", async () => {
    const client = fakeClient({ [BOOK_A]: {} });
    const made = await applyContactOps({
      personId: SAGE.id, actionId: "act-cw-1", taint: TAINT, client,
      ops: [{ kind: "create", addressBook: BOOK_A, uid: "newone", patch: { fn: "sage", emails: [{ value: "a@example.com", type: "WORK" }] } }],
    });
    expect(made.results).toEqual([{ op: "create", url: `${BOOK_A}newone.vcf`, ok: true }]);
    const held = storeText(client).get(`${BOOK_A}newone.vcf`);
    expect(held).toBeDefined();
    expect(parseContactCard(held!)?.fn).toBe("sage");
    const body = readJournalEntry(SAGE.id, made.entryId);
    expect(body).not.toBeNull();
    expect(body!.restore).toMatchObject({ kind: CONTACTS_BOOK_RESTORE });
  });

  test("(2) update changes the email and keeps an untouched PHOTO line", async () => {
    const client = seedThree();
    const made = await applyContactOps({
      personId: SAGE.id, actionId: "act-cw-2", taint: TAINT, client,
      ops: [{ kind: "update", url: A1, patch: { emails: [{ value: "new@example.com", type: "HOME" }] } }],
    });
    expect(made.results).toEqual([{ op: "update", url: A1, ok: true }]);
    const text = storeText(client).get(A1)!;
    expect(text).toInclude("EMAIL;TYPE=HOME:new@example.com");
    expect(text).not.toInclude("a@example.com");
    expect(text).toInclude("PHOTO;ENCODING=b:AAECAw==");
  });

  test("(3) note_set changes only the NOTE, every other line stays identical", async () => {
    const client = seedThree();
    const before = storeText(client).get(A1)!;
    const made = await applyContactOps({
      personId: SAGE.id, actionId: "act-cw-3", taint: TAINT, client,
      ops: [{ kind: "note_set", url: A1, note: "fresh note" }],
    });
    expect(made.results).toEqual([{ op: "note_set", url: A1, ok: true }]);
    const after = storeText(client).get(A1)!;
    expect(after).toInclude("NOTE:fresh note");
    expect(after).not.toInclude("old note");
    expect(linesWithoutNote(after)).toEqual(linesWithoutNote(before));
  });

  test("(4) delete removes the card and restoreContactsBook brings it back exactly", async () => {
    const client = seedThree();
    const before = storeText(client).get(A1)!;
    const made = await applyContactOps({
      personId: SAGE.id, actionId: "act-cw-4", taint: TAINT, client,
      ops: [{ kind: "delete", url: A1 }],
    });
    expect(made.results).toEqual([{ op: "delete", url: A1, ok: true }]);
    expect(storeText(client).get(A1)).toBeUndefined();
    expect(await restoreContactsBook({ personId: SAGE.id, entryId: made.entryId, client })).toEqual({ ok: true });
    expect(storeText(client).get(A1)).toBe(before);
  });

  test("(5) merge updates keepUrl with the union patch, deletes the others, one journal entry", async () => {
    const client = seedThree();
    const made = await applyContactOps({
      personId: SAGE.id, actionId: "act-cw-5", taint: TAINT, client,
      ops: [{ kind: "merge", keepUrl: A1, patch: { emails: [{ value: "a@example.com" }, { value: "b@example.com" }], phones: [{ value: "+15550000000", type: "CELL" }] }, deleteUrls: [A2, A3] }],
    });
    expect(made.results).toEqual([{ op: "merge", url: A1, ok: true }]);
    const kept = storeText(client).get(A1)!;
    expect(kept).toInclude("a@example.com");
    expect(kept).toInclude("b@example.com");
    expect(kept).toInclude("+15550000000");
    expect(kept).toInclude("PHOTO;ENCODING=b:AAECAw==");
    const after = storeText(client);
    expect(after.get(A2)).toBeUndefined();
    expect(after.get(A3)).toBeUndefined();
    // One journal entry for the whole batch.
    const rows = db.select().from(changeJournal).where(eq(changeJournal.actionId, "act-cw-5")).all();
    expect(rows).toHaveLength(1);
  });

  test("(6) group_set creates a card that parses as kind group", async () => {
    const client = seedThree();
    const made = await applyContactOps({
      personId: SAGE.id, actionId: "act-cw-6", taint: TAINT, client,
      ops: [{ kind: "group_set", addressBook: BOOK_A, uid: "team-1", name: "crew", memberUids: ["uid-a", "uid-b"] }],
    });
    expect(made.results).toEqual([{ op: "group_set", url: `${BOOK_A}team-1.vcf`, ok: true }]);
    const held = storeText(client).get(`${BOOK_A}team-1.vcf`)!;
    const card = parseContactCard(held)!;
    expect(card.kind).toBe("group");
    expect(card.members).toContain("uid-a");
    // Re-running group_set for the same uid updates that card instead of creating a second one.
    const again = await applyContactOps({
      personId: SAGE.id, actionId: "act-cw-6b", taint: TAINT, client,
      ops: [{ kind: "group_set", addressBook: BOOK_A, uid: "team-1", name: "crew", memberUids: ["uid-a"] }],
    });
    expect(again.results).toEqual([{ op: "group_set", url: `${BOOK_A}team-1.vcf`, ok: true }]);
    expect(storeText(client).get(`${BOOK_A}team-1.vcf`)!.split("\r\n").filter((l) => /^MEMBER/i.test(l))).toHaveLength(1);
  });

  test("(7) an op against a missing url throws contact not found and earlier ops can be restored", async () => {
    const client = seedThree();
    const before = storeText(client).get(A1)!;
    let err: unknown;
    try {
      await applyContactOps({
        personId: SAGE.id, actionId: "act-cw-7", taint: TAINT, client,
        ops: [
          { kind: "update", url: A1, patch: { title: "keeper" } },
          { kind: "delete", url: `${BOOK_A}missing.vcf` },
        ],
      });
    } catch (caught) {
      err = caught;
    }
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe("contact not found");
    // The first op landed, then the batch stopped; the journal entry stays and restores it.
    expect(storeText(client).get(A1)).toInclude("TITLE:keeper");
    const rows = db.select().from(changeJournal).where(eq(changeJournal.actionId, "act-cw-7")).all();
    expect(rows).toHaveLength(1);
    expect(await restoreContactsBook({ personId: SAGE.id, entryId: rows[0]!.id, client })).toEqual({ ok: true });
    expect(storeText(client).get(A1)).toBe(before);
  });

  test("(8) describeOps counts per kind and carries no contact text", async () => {
    const ops: ContactOp[] = [
      { kind: "update", url: "https://dav.example.com/books/personal/x.vcf", patch: { fn: "Willowbridge", emails: [{ value: "willowbridge@example.io" }] } },
      { kind: "update", url: "https://dav.example.com/books/personal/y.vcf", patch: { note: "Cedarwood Lane" } },
      { kind: "merge", keepUrl: "https://dav.example.com/books/personal/y.vcf", patch: { fn: "Willowbridge" }, deleteUrls: [] },
      { kind: "delete", url: "https://dav.example.com/books/personal/z.vcf" },
    ];
    const line = describeOps(ops);
    expect(line).toBe("2 updates, 1 merge, 1 delete");
    expect(line).not.toInclude("Willowbridge");
    expect(line).not.toInclude("willowbridge@example.io");
    expect(line).not.toInclude("Cedarwood Lane");
  });

  test("(9) exportAddressBook throwing means no op ran", async () => {
    const client = fakeClient({ [BOOK_A]: { [A1]: CARD_TEXT("sage", "a@example.com") } });
    client.fetchThrows = true;
    let err: unknown;
    try {
      await applyContactOps({
        personId: SAGE.id, actionId: "act-cw-9", taint: TAINT, client,
        ops: [{ kind: "delete", url: A1 }],
      });
    } catch (caught) {
      err = caught;
    }
    expect(err).toBeInstanceOf(Error);
    // Zero writes ran: the only recorded calls are the snapshot fetches that threw.
    expect(client.calls.filter((c) => c.op === "createVCard" || c.op === "updateVCard" || c.op === "deleteVCard")).toHaveLength(0);
    expect(storeText(client).get(A1)).toBeDefined();
  });
});
