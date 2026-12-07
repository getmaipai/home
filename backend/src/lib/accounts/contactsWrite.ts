// CONTACTS-CLEANUP-02b: card writes through the journal. One whole-book snapshot per batch of ops
// (journaledContactsWrite), then the ops run in order against the live books. A refused write throws
// with only its status in the message; the journal entry stays so restoreContactsBook can put the
// whole book back. The recipe line (describeOps) carries counts per kind, never contact text.
import type { RunTaint } from "./taint";
import { applyPatch, buildGroupVcard, buildVcard, parseContactCard, type ContactPatch } from "./contactsVcard";
import { journaledContactsWrite, type DavCardLike, type DavContactsWriteLike, type DavWriteResultLike } from "./contactsSnapshot";

export type ContactOp =
  | { kind: "create"; addressBook: string; uid: string; patch: ContactPatch }
  | { kind: "update"; url: string; patch: ContactPatch }
  /** NOTE-only edit: touches only the NOTE property. */
  | { kind: "note_set"; url: string; note: string }
  | { kind: "delete"; url: string }
  /** vCard group card; untested against iCloud. */
  | { kind: "group_set"; addressBook: string; uid: string; name: string; memberUids: string[] }
  /** Update keepUrl with the union patch, then delete the others. */
  | { kind: "merge"; keepUrl: string; patch: ContactPatch; deleteUrls: string[] };

export interface ContactOpResult { op: ContactOp["kind"]; url: string; ok: true }

/** The one-line "what" for the journal: counts per kind, e.g. "2 updates, 1 merge, 1 delete".
 * Never contains a name, email, phone or note text. */
export function describeOps(ops: ContactOp[]): string {
  const counts: [kind: string, n: number][] = [];
  for (const op of ops) {
    const found = counts.find((entry) => entry[0] === op.kind);
    if (found) found[1] += 1;
    else counts.push([op.kind, 1]);
  }
  return counts.map(([kind, n]) => `${n} ${kind}${n === 1 ? "" : "s"}`).join(", ");
}

/** The address book url for a card url: everything before the last path segment. */
function bookOf(url: string): string {
  const cut = url.lastIndexOf("/");
  return cut > 0 ? url.slice(0, cut + 1) : url;
}

/** Card url inside a book url, adding the "/" when the book url lacks one. */
function joinUrl(bookUrl: string, filename: string): string {
  return `${bookUrl.replace(/\/$/, "")}/${filename}`;
}

/** Decode card data to text; a card with no text counts as not found. */
function cardText(card: DavCardLike): string {
  if (typeof card.data === "string") return card.data;
  if (card.data instanceof Uint8Array) return new TextDecoder().decode(card.data);
  throw new Error("contact not found");
}

/** Fail loudly on a refused write; the message names only the status, never card text. */
function ensureOk(res: DavWriteResultLike): void {
  if (!res.ok) throw new Error(`contact write failed with status ${res.status}`);
}

/** Fetch the book this card url lives in and find the card; throws "contact not found" when missing. */
async function findCard(client: DavContactsWriteLike, url: string): Promise<DavCardLike> {
  const cards = await client.fetchVCards({ addressBook: { url: bookOf(url) } });
  const card = cards.find((c) => c.url === url);
  if (card === undefined) throw new Error("contact not found");
  return card;
}

/** update/note_set path: read the card, patch its text, write it back with If-Match when an etag is known. */
async function rewriteCard(client: DavContactsWriteLike, url: string, patch: ContactPatch): Promise<void> {
  const card = await findCard(client, url);
  const data = applyPatch(cardText(card), patch);
  ensureOk(await client.updateVCard({
    vCard: { url, data, ...(card.etag !== undefined ? { etag: card.etag } : {}) },
    ...(card.etag !== undefined ? { headers: { "If-Match": card.etag } } : {}),
  }));
}

/** Run one op against the live books. */
async function runOp(client: DavContactsWriteLike, op: ContactOp): Promise<ContactOpResult> {
  if (op.kind === "create") {
    const filename = `${op.uid}.vcf`;
    ensureOk(await client.createVCard({
      addressBook: { url: op.addressBook },
      filename,
      vCardString: buildVcard({ uid: op.uid, ...op.patch }),
      headers: { "If-None-Match": "*" },
    }));
    return { op: op.kind, url: joinUrl(op.addressBook, filename), ok: true };
  }
  if (op.kind === "update") {
    await rewriteCard(client, op.url, op.patch);
    return { op: op.kind, url: op.url, ok: true };
  }
  if (op.kind === "note_set") {
    await rewriteCard(client, op.url, { note: op.note });
    return { op: op.kind, url: op.url, ok: true };
  }
  if (op.kind === "delete") {
    const card = await findCard(client, op.url);
    ensureOk(await client.deleteVCard({ vCard: { url: op.url, ...(card.etag !== undefined ? { etag: card.etag } : {}) } }));
    return { op: op.kind, url: op.url, ok: true };
  }
  if (op.kind === "group_set") {
    const cards = await client.fetchVCards({ addressBook: { url: op.addressBook } });
    const existing = cards.find((card) => parseContactCard(cardText(card))?.uid === op.uid);
    const text = buildGroupVcard({ uid: op.uid, name: op.name, memberUids: op.memberUids });
    if (existing !== undefined) {
      ensureOk(await client.updateVCard({
        vCard: { url: existing.url, data: text, ...(existing.etag !== undefined ? { etag: existing.etag } : {}) },
        ...(existing.etag !== undefined ? { headers: { "If-Match": existing.etag } } : {}),
      }));
      return { op: op.kind, url: existing.url, ok: true };
    }
    const filename = `${op.uid}.vcf`;
    ensureOk(await client.createVCard({
      addressBook: { url: op.addressBook },
      filename,
      vCardString: text,
      headers: { "If-None-Match": "*" },
    }));
    return { op: op.kind, url: joinUrl(op.addressBook, filename), ok: true };
  }
  // merge: the kept card takes the union patch, then the merged-away cards go away.
  await rewriteCard(client, op.keepUrl, op.patch);
  for (const dead of op.deleteUrls) {
    if (dead === op.keepUrl) continue;
    const card = await findCard(client, dead);
    ensureOk(await client.deleteVCard({ vCard: { url: dead, ...(card.etag !== undefined ? { etag: card.etag } : {}) } }));
  }
  return { op: op.kind, url: op.keepUrl, ok: true };
}

/** Apply a batch of contact ops as one journaled write: one whole-book snapshot for the batch,
 * then the ops in order. A failing op stops the batch but keeps the journal entry (the failure is
 * captured inside apply, so withJournal marks the entry applied), letting restoreContactsBook put
 * back whatever already landed. */
export async function applyContactOps(i: {
  personId: string;
  actionId: string;
  batchId?: string;
  taint: RunTaint;
  client: DavContactsWriteLike;
  ops: ContactOp[];
  now?: Date;
}): Promise<{ results: ContactOpResult[]; entryId: string }> {
  const { result, entryId } = await journaledContactsWrite({
    personId: i.personId,
    actionId: i.actionId,
    ...(i.batchId !== undefined ? { batchId: i.batchId } : {}),
    taint: i.taint,
    client: i.client,
    what: describeOps(i.ops),
    apply: async () => {
      const results: ContactOpResult[] = [];
      let failure: unknown;
      for (const op of i.ops) {
        try {
          results.push(await runOp(i.client, op));
        } catch (err) {
          failure = err;
          break;
        }
      }
      return { results, failure };
    },
    ...(i.now !== undefined ? { now: i.now } : {}),
  });
  if (result.failure !== undefined) throw result.failure;
  return { results: result.results, entryId };
}
