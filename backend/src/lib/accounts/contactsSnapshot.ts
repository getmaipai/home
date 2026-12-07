// CONTACTS-CLEANUP-01: address book snapshot and restore through the shared change journal.
// This module is a thin consumer of changeJournal: no second snapshot store. Every journaled contact write snapshots
// the full address books (raw vCard text) before applying, and the undo replays that snapshot book by book: recreate
// what vanished, put back what changed, remove what the action created. The recipe holds only counts, never card text.
import { undoJournalEntry, withJournal } from "./changeJournal";
import type { JournalRestore } from "./changeJournal";
import type { RunTaint } from "./taint";

/** One fetched vCard as the DAV client hands it back; data arrives as text or raw UTF-8 bytes. */
export interface DavCardLike { url: string; etag?: string; data?: unknown }

/** What a DAV write reports back: whether it landed and with which HTTP status. */
export interface DavWriteResultLike { ok: boolean; status: number }

/** The tsdav surface the contact writes use; tests inject a fake. Same shapes tsdav's DAVClient has. */
export interface DavContactsWriteLike {
  login(): Promise<void>;
  fetchAddressBooks(): Promise<{ url: string }[]>;
  fetchVCards(p: { addressBook: { url: string } }): Promise<DavCardLike[]>;
  createVCard(p: { addressBook: { url: string }; filename: string; vCardString: string; headers?: Record<string, string> }): Promise<DavWriteResultLike>;
  updateVCard(p: { vCard: { url: string; data: string; etag?: string }; headers?: Record<string, string> }): Promise<DavWriteResultLike>;
  deleteVCard(p: { vCard: { url: string; etag?: string }; headers?: Record<string, string> }): Promise<DavWriteResultLike>;
}

/** One saved card: where it lives, the etag it had when saved, and its full vCard text. */
export interface BookSnapshotCard { url: string; etag?: string; vcard: string }

/** Every address book with every card's raw text, taken at one moment. */
export interface BookSnapshot { takenAt: string; books: { url: string; cards: BookSnapshotCard[] }[] }

/** The restore kind these writes register: the whole-book snapshot restore below. */
export const CONTACTS_BOOK_RESTORE = "contacts_book_restore";

/** Decode card data to text: strings pass through, bytes decode as UTF-8, anything else has no text.
 * contactsDav.ts keeps its own copy private, so this seam does its own small decode. */
function cardDataToText(data: unknown): string | undefined {
  if (typeof data === "string") return data;
  if (data instanceof Uint8Array) return new TextDecoder().decode(data);
  return undefined;
}

/** Read every book and every card right now. Does not log in; callers log in first. Cards with no data are skipped. */
async function fetchSnapshot(client: DavContactsWriteLike, now: Date): Promise<BookSnapshot> {
  const books: BookSnapshot["books"] = [];
  for (const book of await client.fetchAddressBooks()) {
    const cards: BookSnapshotCard[] = [];
    for (const card of await client.fetchVCards({ addressBook: { url: book.url } })) {
      const text = cardDataToText(card.data);
      if (text === undefined) continue;
      cards.push({ url: card.url, ...(card.etag !== undefined ? { etag: card.etag } : {}), vcard: text });
    }
    books.push({ url: book.url, cards });
  }
  return { takenAt: now.toISOString(), books };
}

/** Snapshot every address book: every card's raw vCard text (bytes decoded as UTF-8), cards with no data skipped. */
export async function exportAddressBook(client: DavContactsWriteLike, now: Date = new Date()): Promise<BookSnapshot> {
  return fetchSnapshot(client, now);
}

/** All cards' vCard text joined into one .vcf file text, books in snapshot order. */
export function vcardExportText(snap: BookSnapshot): string {
  return snap.books.flatMap((book) => book.cards.map((card) => card.vcard)).join("\r\n");
}

/** Run one contact write inside the journal: the snapshot is the full address book state taken after login,
 * the recipe names only the card count. A failing export becomes a snapshot_failed JournalError with nothing applied. */
export async function journaledContactsWrite<T>(i: {
  personId: string;
  actionId: string;
  batchId?: string;
  taint: RunTaint;
  client: DavContactsWriteLike;
  what: string;
  apply: () => Promise<T>;
  now?: Date;
}): Promise<{ result: T; entryId: string }> {
  let cardCount = 0;
  return withJournal<T>(
    {
      personId: i.personId,
      actionId: i.actionId,
      tool: "contacts",
      ...(i.batchId !== undefined ? { batchId: i.batchId } : {}),
      taint: i.taint,
      ...(i.now !== undefined ? { now: i.now } : {}),
    },
    async () => {
      await i.client.login();
      const snapshot = await exportAddressBook(i.client, i.now ?? new Date());
      cardCount = snapshot.books.reduce((n, book) => n + book.cards.length, 0);
      return { snapshot, what: `${i.what} (${cardCount} cards saved)` };
    },
    async () => {
      const result = await i.apply();
      const restore: JournalRestore = { kind: CONTACTS_BOOK_RESTORE, cards: cardCount };
      return { result, restore };
    },
  );
}

/** The last path segment of a card url, used as the filename when re-creating it. */
function filenameOf(url: string): string {
  const seg = url.split("/").filter(Boolean).pop();
  return seg !== undefined && seg !== "" ? seg : "card.vcf";
}

/** Fail loudly on a write the server refused; the message names the status, the entry gives the undo back. */
function ensureOk(res: DavWriteResultLike): void {
  if (!res.ok) throw new Error(`contacts restore failed with status ${res.status}`);
}

/** The runner registered for CONTACTS_BOOK_RESTORE: put each snapshot book back exactly as saved.
 * Missing cards are re-created (If-None-Match "*"), changed cards are put back with the saved text winning over
 * whatever is there now (no If-Match), cards absent from the snapshot are deleted. Unchanged cards are left alone,
 * and books outside the snapshot are never touched. */
export function contactsBookRestoreRunner(client: DavContactsWriteLike): (restore: JournalRestore, snapshot: unknown) => Promise<void> {
  return async (_restore, snapshot) => {
    const snap = snapshot as { books?: unknown } | null;
    if (snap === null || typeof snap !== "object" || !Array.isArray(snap.books)) {
      throw new Error("restore snapshot is missing the address book");
    }
    await client.login();
    for (const book of snap.books as BookSnapshot["books"]) {
      const current = await client.fetchVCards({ addressBook: { url: book.url } });
      const currentByUrl = new Map(current.map((card) => [card.url, card] as const));
      const savedUrls = new Set(book.cards.map((card) => card.url));
      for (const saved of book.cards) {
        const now = currentByUrl.get(saved.url);
        if (now === undefined) {
          ensureOk(await client.createVCard({
            addressBook: { url: book.url },
            filename: filenameOf(saved.url),
            vCardString: saved.vcard,
            headers: { "If-None-Match": "*" },
          }));
        } else if (cardDataToText(now.data) !== saved.vcard) {
          // No If-Match: the saved text wins over whatever the card holds now.
          ensureOk(await client.updateVCard({ vCard: { url: saved.url, data: saved.vcard } }));
        }
      }
      for (const card of current) {
        if (!savedUrls.has(card.url)) {
          ensureOk(await client.deleteVCard({ vCard: { url: card.url, ...(card.etag !== undefined ? { etag: card.etag } : {}) } }));
        }
      }
    }
  };
}

/** Undo one journaled contact write: the entry's own snapshot restored through the contacts_book_restore runner. */
export async function restoreContactsBook(i: {
  personId: string;
  entryId: string;
  client: DavContactsWriteLike;
}): ReturnType<typeof undoJournalEntry> {
  return undoJournalEntry({
    personId: i.personId,
    entryId: i.entryId,
    runners: { [CONTACTS_BOOK_RESTORE]: contactsBookRestoreRunner(i.client) },
  });
}