// CONTACTS-CLEANUP-02c: the cloud contact writes that go through the shared change journal.
// Google contact group memberships and Graph contact categories/personal notes each run inside withJournal, so a
// snapshot failure blocks the write and every applied write leaves an undo recipe. The seams are narrow on purpose:
// no HTTP here, the later wiring implements them against the Google People and Graph clients.
import { withJournal, type JournalRestore } from "./changeJournal";
import type { RunTaint } from "./taint";

/** The Google-side seam for one contact's group memberships. resourceName is the People API resource name. */
export interface GoogleGroupsLike {
  /** The contact's current group ids. */
  groupIdsFor(resourceName: string): Promise<string[]>;
  /** The id of the group with this name, created when missing. */
  ensureGroup(name: string): Promise<string>;
  /** Replace the contact's memberships. */
  setGroupIds(resourceName: string, groupIds: string[]): Promise<void>;
}

/** The restore kind for a group-membership write: put the previous membership list back wholesale. */
export const GOOGLE_GROUPS_RESTORE = "google_groups_restore";

/** Set one Google contact's groups from names, creating any group that does not exist yet.
 * The snapshot holds the previous group ids, so the undo never has to guess what the contact belonged to. */
export async function setGoogleContactGroups(i: {
  personId: string;
  actionId: string;
  batchId?: string;
  taint: RunTaint;
  client: GoogleGroupsLike;
  resourceName: string;
  groupNames: string[];
  now?: Date;
}): Promise<{ entryId: string; groupIds: string[] }> {
  // Read once in the snapshot and reused by the apply step: the recipe restores exactly what was there before the write.
  let before: string[] = [];
  const { result, entryId } = await withJournal(
    {
      personId: i.personId,
      actionId: i.actionId,
      tool: "contacts",
      ...(i.batchId !== undefined ? { batchId: i.batchId } : {}),
      taint: i.taint,
      ...(i.now !== undefined ? { now: i.now } : {}),
    },
    async () => {
      before = await i.client.groupIdsFor(i.resourceName);
      return { snapshot: { resourceName: i.resourceName, groupIds: before }, what: "set groups on 1 contact" };
    },
    async () => {
      // Names resolve in the order given, and a name already claimed by an earlier entry keeps its single id.
      const ids: string[] = [];
      for (const name of i.groupNames) {
        const id = await i.client.ensureGroup(name);
        if (!ids.includes(id)) ids.push(id);
      }
      await i.client.setGroupIds(i.resourceName, ids);
      return {
        result: ids,
        restore: { kind: GOOGLE_GROUPS_RESTORE, resourceName: i.resourceName, groupIds: before } satisfies JournalRestore,
      };
    },
  );
  return { entryId, groupIds: result };
}

/** The undo runner for google_groups_restore: put the stored membership list back on the same contact. */
export function googleGroupsRestoreRunner(client: GoogleGroupsLike): (restore: JournalRestore, snapshot: unknown) => Promise<void> {
  return async (restore): Promise<void> => {
    const resourceName = restore["resourceName"];
    if (typeof resourceName !== "string" || resourceName.length === 0) {
      throw new Error("restore recipe is missing the google_groups_restore resourceName");
    }
    const groupIds = Array.isArray(restore["groupIds"]) ? restore["groupIds"].filter((g): g is string => typeof g === "string") : [];
    await client.setGroupIds(resourceName, groupIds);
  };
}

/** What a Graph contact read returns for the fields Home writes: the category labels and the personal note. */
export interface GraphContactState {
  categories: string[];
  personalNotes: string;
}

/** The Graph-side seam for the two writable contact fields. One call per field, PATCH only. */
export interface GraphContactsWriteLike {
  getContact(id: string): Promise<GraphContactState>;
  patchContact(id: string, body: { categories?: string[]; personalNotes?: string }): Promise<void>;
}

/** The graph_restore recipe both Graph writes store: the previous field goes back in the body, nothing else. */
const graphContactRestore = (contactId: string, body: Record<string, unknown>): JournalRestore => ({
  kind: "graph_restore",
  resource: "contact",
  id: contactId,
  method: "PATCH",
  path: "/me/contacts/" + contactId,
  body,
});

/** One journaled Graph contact write: the snapshot is the whole prior state, the patch body holds only this field. */
async function patchGraphContactField(i: {
  personId: string;
  actionId: string;
  batchId?: string;
  taint: RunTaint;
  client: GraphContactsWriteLike;
  contactId: string;
  what: string;
  body: { categories?: string[]; personalNotes?: string };
  restoreBody: (before: GraphContactState) => Record<string, unknown>;
  now?: Date;
}): Promise<{ entryId: string }> {
  // The snapshot's prior state is reused by the apply step, so the recipe restores it without a second read.
  let before: GraphContactState | undefined;
  const { entryId } = await withJournal(
    {
      personId: i.personId,
      actionId: i.actionId,
      tool: "contacts",
      ...(i.batchId !== undefined ? { batchId: i.batchId } : {}),
      taint: i.taint,
      ...(i.now !== undefined ? { now: i.now } : {}),
    },
    async () => {
      before = await i.client.getContact(i.contactId);
      return { snapshot: before, what: i.what };
    },
    async () => {
      if (!before) throw new Error("the graph contact snapshot did not run");
      await i.client.patchContact(i.contactId, i.body);
      return { result: null, restore: graphContactRestore(i.contactId, i.restoreBody(before)) };
    },
  );
  return { entryId };
}

export async function setGraphContactCategories(i: {
  personId: string;
  actionId: string;
  batchId?: string;
  taint: RunTaint;
  client: GraphContactsWriteLike;
  contactId: string;
  categories: string[];
  now?: Date;
}): Promise<{ entryId: string }> {
  return patchGraphContactField({
    ...i,
    what: "set categories on 1 contact",
    body: { categories: i.categories },
    restoreBody: (before) => ({ categories: before.categories }),
  });
}

export async function setGraphContactNote(i: {
  personId: string;
  actionId: string;
  batchId?: string;
  taint: RunTaint;
  client: GraphContactsWriteLike;
  contactId: string;
  note: string;
  now?: Date;
}): Promise<{ entryId: string }> {
  return patchGraphContactField({
    ...i,
    what: "set note on 1 contact",
    body: { personalNotes: i.note },
    restoreBody: (before) => ({ personalNotes: before.personalNotes }),
  });
}
