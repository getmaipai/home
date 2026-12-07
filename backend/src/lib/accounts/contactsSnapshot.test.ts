// CONTACTS-CLEANUP-01: address book snapshot and restore through the shared change journal.
// The fake below stands in for tsdav's DAVClient; every call is recorded and the store is a plain map of cards.
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { changeJournal, people } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { newPersonId } from "@/lib/id";
import { resetDb } from "../../../tests/reset-db";
import { JournalError, readJournalEntry } from "./changeJournal";
import type { RunTaint } from "./taint";
import {
  CONTACTS_BOOK_RESTORE,
  contactsBookRestoreRunner,
  exportAddressBook,
  journaledContactsWrite,
  restoreContactsBook,
  vcardExportText,
  type DavCardLike,
  type DavContactsWriteLike,
  type DavWriteResultLike,
  type BookSnapshot,
} from "./contactsSnapshot";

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
const BOOK_B = "https://dav.example.com/books/work/";
const A1 = BOOK_A + "sage.vcf";
const A2 = BOOK_A + "marlow.vcf";
const B1 = BOOK_B + "nova.vcf";
const A1_TEXT = "BEGIN:VCARD\r\nFN:sage\r\nEND:VCARD";
const A2_TEXT = "BEGIN:VCARD\r\nFN:marlow\r\nEND:VCARD";
const B1_TEXT = "BEGIN:VCARD\r\nFN:nova\r\nEND:VCARD";

const encode = (text: string): Uint8Array => new TextEncoder().encode(text);
const decode = (data: unknown): string | undefined => (typeof data === "string" ? data : data instanceof Uint8Array ? new TextDecoder().decode(data) : undefined);

/** The in-memory DAV store: book url -> card url -> card. Every call lands in `calls`. */
interface FakeCard { data: string | Uint8Array; etag?: string }

function fakeClient(seed: Record<string, Record<string, string | Uint8Array>> = { [BOOK_A]: { [A1]: A1_TEXT, [A2]: A2_TEXT }, [BOOK_B]: { [B1]: encode(B1_TEXT) } }) {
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
    failUpdate: false,
    failDelete: false,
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
          if (api.failUpdate) return { ok: false, status: 412 };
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
          if (api.failDelete) return { ok: false, status: 403 };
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

beforeEach(() => {
  // reset-db.ts predates change_journal and cannot list it, so this file clears its own rows; people is cleared there.
  db.delete(changeJournal).run();
});

afterAll(() => { db.delete(changeJournal).run(); });

describe("contacts snapshot and restore", () => {
  test("(1) exportAddressBook returns every card of two books and vcardExportText contains them", async () => {
    const client = fakeClient();
    const snap = await exportAddressBook(client);
    expect(snap.books.map((b) => b.url)).toEqual([BOOK_A, BOOK_B]);
    expect(snap.books[0]!.cards.map((c) => c.url)).toEqual([A1, A2]);
    // Bytes come back decoded as UTF-8.
    expect(snap.books[1]!.cards[0]!.vcard).toBe(B1_TEXT);
    const text = vcardExportText(snap);
    expect(text).toBe([A1_TEXT, A2_TEXT, B1_TEXT].join("\r\n"));
  });

  test("(2) journaledContactsWrite stores the vCards in the snapshot and only a count in the recipe", async () => {
    const client = fakeClient();
    const made = await journaledContactsWrite({
      personId: SAGE.id,
      actionId: "act-cs-2",
      taint: TAINT,
      client,
      what: "edit contact sage",
      apply: async () => { await client.updateVCard({ vCard: { url: A1, data: "BEGIN:VCARD\r\nFN:Sage Updated\r\nEND:VCARD" } }); return "done"; },
    });
    expect(made.result).toBe("done");
    const body = readJournalEntry(SAGE.id, made.entryId);
    expect(body).not.toBeNull();
    expect(body!.tool).toBe("contacts");
    expect(body!.what).toBe("edit contact sage (3 cards saved)");
    expect(body!.restore).toEqual({ kind: CONTACTS_BOOK_RESTORE, cards: 3 });
    // The recipe never carries contact text; the snapshot holds the original vCards verbatim.
    expect(JSON.stringify(body!.restore)).not.toInclude("FN:sage");
    const snap = body!.snapshot as BookSnapshot;
    const saved = new Map(snap.books.flatMap((b) => b.cards.map((c) => [c.url, c.vcard] as const)));
    expect(saved.get(A1)).toBe(A1_TEXT);
    expect(saved.get(A2)).toBe(A2_TEXT);
    expect(saved.get(B1)).toBe(B1_TEXT);
  });

  test("(3) when fetchVCards throws, apply never runs and the error is snapshot_failed", async () => {
    const client = fakeClient();
    client.fetchThrows = true;
    let applied = 0;
    let err: unknown;
    try {
      await journaledContactsWrite({
        personId: SAGE.id, actionId: "act-cs-3", taint: TAINT, client, what: "edit contact sage",
        apply: async () => { applied += 1; return "done"; },
      });
    } catch (caught) {
      err = caught;
    }
    expect(err).toBeInstanceOf(JournalError);
    expect((err as JournalError).kind).toBe("snapshot_failed");
    expect(applied).toBe(0);
    expect(db.select().from(changeJournal).all()).toHaveLength(0);
  });

  test("(4) restore puts an edited, a deleted and a created card back to the original state", async () => {
    const client = fakeClient();
    const before = storeText(client);
    const made = await journaledContactsWrite({
      personId: SAGE.id, actionId: "act-cs-4", taint: TAINT, client, what: "clean up contacts",
      apply: async () => {
        await client.updateVCard({ vCard: { url: A1, data: "BEGIN:VCARD\r\nFN:Sage Rewritten\r\nEND:VCARD" } });
        await client.deleteVCard({ vCard: { url: A2 } });
        await client.createVCard({ addressBook: { url: BOOK_B }, filename: "temp.vcf", vCardString: "BEGIN:VCARD\r\nFN:temp\r\nEND:VCARD" });
        return "written";
      },
    });
    expect(storeText(client).get(A2)).toBeUndefined();
    const undone = await restoreContactsBook({ personId: SAGE.id, entryId: made.entryId, client });
    expect(undone).toEqual({ ok: true });
    // Same urls, same texts as before the write.
    const after = storeText(client);
    expect([...after.entries()].sort()).toEqual([...before.entries()].sort());
  });

  test("(5) a second restore of the same entry returns 409", async () => {
    const client = fakeClient();
    const made = await journaledContactsWrite({
      personId: SAGE.id, actionId: "act-cs-5", taint: TAINT, client, what: "edit contact sage",
      apply: async () => { await client.updateVCard({ vCard: { url: A1, data: "BEGIN:VCARD\r\nFN:Changed\r\nEND:VCARD" } }); return "written"; },
    });
    expect(await restoreContactsBook({ personId: SAGE.id, entryId: made.entryId, client })).toEqual({ ok: true });
    const again = await restoreContactsBook({ personId: SAGE.id, entryId: made.entryId, client });
    expect(again).toMatchObject({ ok: false, status: 409 });
  });

  test("(6) a non-ok write during restore throws and the entry becomes usable again", async () => {
    const client = fakeClient();
    const made = await journaledContactsWrite({
      personId: SAGE.id, actionId: "act-cs-6", taint: TAINT, client, what: "clean up contacts",
      apply: async () => {
        await client.deleteVCard({ vCard: { url: A2 } });
        await client.createVCard({ addressBook: { url: BOOK_B }, filename: "temp.vcf", vCardString: "BEGIN:VCARD\r\nFN:temp\r\nEND:VCARD" });
        return "written";
      },
    });
    // The re-create of the deleted card is refused: the runner throws and the entry is handed back unused.
    client.failCreate = true;
    let err: unknown;
    try {
      await restoreContactsBook({ personId: SAGE.id, entryId: made.entryId, client });
    } catch (caught) {
      err = caught;
    }
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe("contacts restore failed with status 403");
    expect(db.select().from(changeJournal).where(eq(changeJournal.id, made.entryId)).get()?.usedAt).toBeNull();
    // With the refusal lifted the same entry restores cleanly.
    client.failCreate = false;
    expect(await restoreContactsBook({ personId: SAGE.id, entryId: made.entryId, client })).toEqual({ ok: true });
    expect(storeText(client).get(A2)).toBe(A2_TEXT);
    // The update path fails the same way: refuse an update and the runner throws.
    const second = await journaledContactsWrite({
      personId: SAGE.id, actionId: "act-cs-6b", taint: TAINT, client, what: "edit contact sage",
      apply: async () => { await client.updateVCard({ vCard: { url: A1, data: "BEGIN:VCARD\r\nFN:Changed\r\nEND:VCARD" } }); return "written"; },
    });
    client.failUpdate = true;
    let err2: unknown;
    try {
      await restoreContactsBook({ personId: SAGE.id, entryId: second.entryId, client });
    } catch (caught) {
      err2 = caught;
    }
    expect((err2 as Error).message).toBe("contacts restore failed with status 412");
    expect(db.select().from(changeJournal).where(eq(changeJournal.id, second.entryId)).get()?.usedAt).toBeNull();
  });

  test("(7) the runner refuses a snapshot without books", async () => {
    const client = fakeClient();
    const runner = contactsBookRestoreRunner(client);
    let err: unknown;
    try {
      await runner({ kind: CONTACTS_BOOK_RESTORE }, { takenAt: "2026-01-01T00:00:00.000Z" });
    } catch (caught) {
      err = caught;
    }
    expect((err as Error).message).toBe("restore snapshot is missing the address book");
  });
});
