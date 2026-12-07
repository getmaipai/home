// CONTACTS-UNDO-WIRE-01: the contacts and Google-group undo runners are live in journalRunnersFor, and the
// contacts_write verb exists so a person can grant it. Every undo runs through the real journal.
import { describe, expect, test } from "bun:test";
import { db } from "@/db";
import { people } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { newPersonId } from "@/lib/id";
import { resetDb } from "../../../tests/reset-db";
import { undoJournalEntry } from "./changeJournal";
import { journaledContactsWrite, type DavContactsWriteLike } from "./contactsSnapshot";
import { setGoogleContactGroups, type GoogleGroupsLike } from "./contactsWriteCloud";
import { journalRunnersFor } from "./journalRunners";
import { googleScopes, microsoftScopes } from "./oauthRoutes";
import { linkAccount } from "./store";

resetDb();

function person(displayName: string) {
  const id = newPersonId();
  const at = new Date().toISOString();
  return db.insert(people).values({ id, displayName, role: "adult", avatarSeed: id, source: "hub", createdAt: at, updatedAt: at, hlc: nextHlc() }).returning().get();
}
const SAGE = person("sage");
const TAINT = { untrusted: false, private: true };

function fakeBook(cards: Record<string, string>) {
  const store = new Map(Object.entries(cards));
  const client: DavContactsWriteLike = {
    login: async () => {},
    fetchAddressBooks: async () => [{ url: "/book/" }],
    fetchVCards: async () => [...store].map(([url, data]) => ({ url, data })),
    createVCard: async (p) => { store.set(`/book/${p.filename}`, p.vCardString); return { ok: true, status: 201 }; },
    updateVCard: async (p) => { store.set(p.vCard.url, p.vCard.data); return { ok: true, status: 204 }; },
    deleteVCard: async (p) => { store.delete(p.vCard.url); return { ok: true, status: 204 }; },
  };
  return { store, client };
}

function linkContactsWrite() {
  return linkAccount(SAGE.id, { provider: "icloud", account: "sage@example.com", auth: "password", verbs: ["contacts_read", "contacts_write"], secret: "app-pw", provenance: "test" });
}

describe("contacts_write verb", () => {
  test("Google asks for the CardDAV scope and Microsoft for Contacts.ReadWrite", () => {
    expect(googleScopes(["contacts_write"])).toContain("https://www.googleapis.com/auth/carddav");
    expect(microsoftScopes(["contacts_write"])).toContain("Contacts.ReadWrite");
    expect(microsoftScopes(["contacts_read"])).not.toContain("Contacts.ReadWrite");
  });
});

describe("journalRunnersFor contacts undo", () => {
  test("contacts_book_restore puts a deleted card back through the injected write client", async () => {
    linkContactsWrite();
    const { store, client } = fakeBook({ "/book/a.vcf": "BEGIN:VCARD\r\nFN:Ada\r\nEND:VCARD", "/book/b.vcf": "BEGIN:VCARD\r\nFN:Bo\r\nEND:VCARD" });
    const { entryId } = await journaledContactsWrite({
      personId: SAGE.id, actionId: "c-undo-1", taint: TAINT, client, what: "delete 1 contact",
      apply: async () => { store.delete("/book/b.vcf"); },
    });
    expect(store.has("/book/b.vcf")).toBe(false);
    const runners = journalRunnersFor(SAGE as never, { openContactsWrite: async () => client });
    expect(Object.keys(runners)).toContain("contacts_book_restore");
    const out = await undoJournalEntry({ personId: SAGE.id, entryId, runners });
    expect(out.ok).toBe(true);
    expect(store.get("/book/b.vcf")).toContain("FN:Bo");
  });

  test("google_groups_restore puts the old group ids back", async () => {
    linkContactsWrite();
    const groups = new Map<string, string[]>([["people/c1", ["g-old"]]]);
    const client: GoogleGroupsLike = {
      groupIdsFor: async (r) => groups.get(r) ?? [],
      ensureGroup: async (n) => `g-${n}`,
      setGroupIds: async (r, ids) => { groups.set(r, ids); },
    };
    const { entryId } = await setGoogleContactGroups({ personId: SAGE.id, actionId: "c-undo-2", taint: TAINT, client, resourceName: "people/c1", groupNames: ["family"] });
    expect(groups.get("people/c1")).toEqual(["g-family"]);
    const runners = journalRunnersFor(SAGE as never, { openGoogleGroups: async () => client });
    const out = await undoJournalEntry({ personId: SAGE.id, entryId, runners });
    expect(out.ok).toBe(true);
    expect(groups.get("people/c1")).toEqual(["g-old"]);
  });

  test("with no contacts_write account the runner says so in plain words and the entry stays undoable", async () => {
    const other = person("alfred");
    const { client } = fakeBook({ "/book/a.vcf": "BEGIN:VCARD\r\nFN:Ada\r\nEND:VCARD" });
    const { entryId } = await journaledContactsWrite({ personId: other.id, actionId: "c-undo-3", taint: TAINT, client, what: "x", apply: async () => {} });
    const runners = journalRunnersFor(other as never, { openContactsWrite: async () => client });
    await expect(runners["contacts_book_restore"]!({ kind: "contacts_book_restore" }, { books: [] })).rejects.toThrow("no contacts account with edit access");
    expect(entryId.length).toBeGreaterThan(0);
  });
});
