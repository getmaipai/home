// CONTACTS-CLEANUP-02c: Google group memberships and Graph contact categories/notes run inside the shared journal.
// Each write snapshots the prior state first (no snapshot, no write), patches only its own field, and stores a recipe
// an undo replays: google_groups_restore for Google, the existing graph_restore runner for Graph.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { changeJournal, people } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { newPersonId } from "@/lib/id";
import { resetDb } from "../../../tests/reset-db";
import { JournalError, readJournalEntry, undoJournalEntry } from "./changeJournal";
import { buildRestoreRunners, type GraphRestoreLike } from "./restoreRecipes";
import {
  GOOGLE_GROUPS_RESTORE,
  googleGroupsRestoreRunner,
  setGoogleContactGroups,
  setGraphContactCategories,
  setGraphContactNote,
  type GraphContactState,
  type GraphContactsWriteLike,
} from "./contactsWriteCloud";
import type { RunTaint } from "./taint";

resetDb();

function person(displayName: string): { id: string } {
  const id = newPersonId();
  const at = new Date().toISOString();
  return db.insert(people).values({ id, displayName, role: "adult", avatarSeed: id, source: "hub", createdAt: at, updatedAt: at, hlc: nextHlc() }).returning({ id: people.id }).get();
}

// Made after resetDb(), the same order every accounts test uses: the reset wipes people, so these must outlive it.
const SAGE = person("sage");

const TAINT: RunTaint = { untrusted: false, private: true };
const RESOURCE = "people/c1";

/** The Google-side fake: named groups resolve to ids (creating one when the name is unknown), memberships are stored per resource. */
function fakeGoogle(seed: { groups: Record<string, string>; memberships?: Record<string, string[]> } = { groups: {} }) {
  const ids = new Map(Object.entries(seed.groups));
  const memberships = new Map<string, string[]>(Object.entries(seed.memberships ?? {}).map(([k, v]) => [k, [...v]]));
  const created: string[] = [];
  const calls: string[] = [];
  return {
    ids,
    created,
    calls,
    membershipOf: (resourceName: string): string[] => memberships.get(resourceName) ?? [],
    groupIdsFor: async (resourceName: string): Promise<string[]> => {
      calls.push(`groupIdsFor:${resourceName}`);
      return [...(memberships.get(resourceName) ?? [])];
    },
    ensureGroup: async (name: string): Promise<string> => {
      let id = ids.get(name);
      if (id === undefined) {
        id = `group/${name.toLowerCase()}`;
        ids.set(name, id);
        created.push(name);
      }
      return id;
    },
    setGroupIds: async (resourceName: string, groupIds: string[]): Promise<void> => {
      calls.push(`setGroupIds:${resourceName}:${groupIds.join(",")}`);
      memberships.set(resourceName, [...groupIds]);
    },
  };
}

type FakeGoogle = ReturnType<typeof fakeGoogle>;

const googleRunners = (client: FakeGoogle) => ({ [GOOGLE_GROUPS_RESTORE]: googleGroupsRestoreRunner(client) });

/** The Graph-side fake: one contact record, the patch bodies it received, and the restore requests it received. */
function fakeGraph(seed: Record<string, GraphContactState>) {
  const contacts = new Map<string, GraphContactState>(Object.entries(seed).map(([k, v]) => [k, { categories: [...v.categories], personalNotes: v.personalNotes }]));
  const patches: { id: string; body: { categories?: string[]; personalNotes?: string } }[] = [];
  const requests: { method: string; path: string; body?: unknown }[] = [];
  const client: GraphContactsWriteLike & GraphRestoreLike = {
    getContact: async (id): Promise<GraphContactState> => {
      const c = contacts.get(id);
      if (!c) throw new Error(`no such contact ${id}`);
      return { categories: [...c.categories], personalNotes: c.personalNotes };
    },
    patchContact: async (id, body): Promise<void> => {
      const c = contacts.get(id);
      if (!c) throw new Error(`no such contact ${id}`);
      patches.push({ id, body });
      contacts.set(id, { categories: body.categories ?? c.categories, personalNotes: body.personalNotes ?? c.personalNotes });
    },
    request: async (method, path, body): Promise<void> => {
      requests.push({ method, path, body });
      const id = path.split("/").pop() ?? "";
      const c = contacts.get(id);
      if (!c) throw new Error(`no such contact ${id}`);
      const b = (body ?? {}) as Partial<GraphContactState>;
      contacts.set(id, { categories: b.categories ?? c.categories, personalNotes: b.personalNotes ?? c.personalNotes });
    },
  };
  return { client, contacts, patches, requests, state: (id: string): GraphContactState => contacts.get(id)! };
}

beforeEach(() => {
  // reset-db.ts predates change_journal and cannot list it, so this file clears its own rows; people is cleared there.
  db.delete(changeJournal).run();
});

afterEach(() => { db.delete(changeJournal).run(); });

describe("Google contact groups through the journal", () => {
  test("(1) setting groups writes the ids and an undo puts the old ids back", async () => {
    const client = fakeGoogle({ groups: { Work: "group/work" }, memberships: { [RESOURCE]: ["group/old"] } });
    const made = await setGoogleContactGroups({
      personId: SAGE.id, actionId: "act-g1", taint: TAINT, client, resourceName: RESOURCE, groupNames: ["Work"],
    });
    expect(made.groupIds).toEqual(["group/work"]);
    expect(client.membershipOf(RESOURCE)).toEqual(["group/work"]);
    const body = readJournalEntry(SAGE.id, made.entryId);
    expect(body!.tool).toBe("contacts");
    expect(body!.restore).toEqual({ kind: GOOGLE_GROUPS_RESTORE, resourceName: RESOURCE, groupIds: ["group/old"] });
    expect((await undoJournalEntry({ personId: SAGE.id, entryId: made.entryId, runners: googleRunners(client) })).ok).toBe(true);
    expect(client.membershipOf(RESOURCE)).toEqual(["group/old"]);
  });

  test("(2) an unknown group name is created through ensureGroup", async () => {
    const client = fakeGoogle({ groups: { Work: "group/work" }, memberships: { [RESOURCE]: [] } });
    const made = await setGoogleContactGroups({
      personId: SAGE.id, actionId: "act-g2", taint: TAINT, client, resourceName: RESOURCE, groupNames: ["Work", "Schoolmate"],
    });
    expect(client.created).toEqual(["Schoolmate"]);
    // Order kept and duplicates folded: the same id never appears twice.
    expect(made.groupIds).toEqual(["group/work", "group/schoolmate"]);
    expect(client.membershipOf(RESOURCE)).toEqual(["group/work", "group/schoolmate"]);
  });

  test("(3) the recipe holds no group name and a missing resourceName fails the runner", async () => {
    const client = fakeGoogle({ groups: { Work: "group/work" }, memberships: { [RESOURCE]: ["group/old"] } });
    const made = await setGoogleContactGroups({ personId: SAGE.id, actionId: "act-g3", taint: TAINT, client, resourceName: RESOURCE, groupNames: ["Work"] });
    const body = readJournalEntry(SAGE.id, made.entryId)!;
    expect(JSON.stringify(body.restore)).not.toInclude("Work");
    await expect(googleGroupsRestoreRunner(client)({ kind: GOOGLE_GROUPS_RESTORE, groupIds: [] }, null)).rejects.toThrow("restore recipe is missing the google_groups_restore resourceName");
  });
});

describe("Graph contact fields through the journal", () => {
  test("(4) categories patch only {categories} and an undo restores the old list", async () => {
    const g = fakeGraph({ "c-1": { categories: ["family"], personalNotes: "keeps the old note" } });
    const made = await setGraphContactCategories({ personId: SAGE.id, actionId: "act-c1", taint: TAINT, client: g.client, contactId: "c-1", categories: ["friend", "neighbor"] });
    expect(g.patches).toEqual([{ id: "c-1", body: { categories: ["friend", "neighbor"] } }]);
    expect(g.state("c-1")).toEqual({ categories: ["friend", "neighbor"], personalNotes: "keeps the old note" });
    const body = readJournalEntry(SAGE.id, made.entryId)!;
    expect(body.restore).toEqual({ kind: "graph_restore", resource: "contact", id: "c-1", method: "PATCH", path: "/me/contacts/c-1", body: { categories: ["family"] } });
    const runners = buildRestoreRunners({ graph: g.client });
    expect((await undoJournalEntry({ personId: SAGE.id, entryId: made.entryId, runners })).ok).toBe(true);
    expect(g.requests).toEqual([{ method: "PATCH", path: "/me/contacts/c-1", body: { categories: ["family"] } }]);
    expect(g.state("c-1").categories).toEqual(["family"]);
  });

  test("(5) the note patch body holds only personalNotes, and its undo restores the previous note", async () => {
    const g = fakeGraph({ "c-2": { categories: ["friend"], personalNotes: "prior note" } });
    const made = await setGraphContactNote({ personId: SAGE.id, actionId: "act-n1", taint: TAINT, client: g.client, contactId: "c-2", note: "prefers quiet cafes" });
    expect(g.patches).toEqual([{ id: "c-2", body: { personalNotes: "prefers quiet cafes" } }]);
    expect(g.state("c-2")).toEqual({ categories: ["friend"], personalNotes: "prefers quiet cafes" });
    const body = readJournalEntry(SAGE.id, made.entryId)!;
    expect(body.restore).toEqual({ kind: "graph_restore", resource: "contact", id: "c-2", method: "PATCH", path: "/me/contacts/c-2", body: { personalNotes: "prior note" } });
    expect((await undoJournalEntry({ personId: SAGE.id, entryId: made.entryId, runners: buildRestoreRunners({ graph: g.client }) })).ok).toBe(true);
    expect(g.state("c-2").personalNotes).toBe("prior note");
  });

  test("(6) a failing getContact blocks the patch with a snapshot_failed JournalError", async () => {
    const g = fakeGraph({ "c-3": { categories: ["family"], personalNotes: "n" } });
    const broken: GraphContactsWriteLike = {
      getContact: async (): Promise<GraphContactState> => { throw new Error("graph unreachable"); },
      patchContact: async (): Promise<void> => { g.patches.push({ id: "c-3", body: {} }); },
    };
    let err: unknown;
    try {
      await setGraphContactCategories({ personId: SAGE.id, actionId: "act-c2", taint: TAINT, client: broken, contactId: "c-3", categories: ["friend"] });
    } catch (caught) {
      err = caught;
    }
    expect(err).toBeInstanceOf(JournalError);
    expect((err as JournalError).kind).toBe("snapshot_failed");
    expect(g.patches).toHaveLength(0);
    expect(db.select().from(changeJournal).where(eq(changeJournal.actionId, "act-c2")).all()).toHaveLength(0);
  });
});

describe("the journal line never carries the text", () => {
  test("(7) each what names the effect only, with no name, category, group or note text", async () => {
    const client = fakeGoogle({ groups: {}, memberships: { [RESOURCE]: [] } });
    const g = fakeGraph({ "c-4": { categories: [], personalNotes: "" } });
    const entries = [
      (await setGoogleContactGroups({ personId: SAGE.id, actionId: "act-w1", taint: TAINT, client, resourceName: RESOURCE, groupNames: ["Childhood friend"] })).entryId,
      (await setGraphContactCategories({ personId: SAGE.id, actionId: "act-w2", taint: TAINT, client: g.client, contactId: "c-4", categories: ["Childhood friend"] })).entryId,
      (await setGraphContactNote({ personId: SAGE.id, actionId: "act-w3", taint: TAINT, client: g.client, contactId: "c-4", note: "met at the bookshop" })).entryId,
    ];
    const TEXT = ["sage", "Childhood friend", "bookshop", "work"];
    for (const entryId of entries) {
      const body = readJournalEntry(SAGE.id, entryId)!;
      expect(body.what.length).toBeGreaterThan(0);
      for (const text of TEXT) expect(body.what.toLowerCase()).not.toInclude(text.toLowerCase());
    }
  });
});
