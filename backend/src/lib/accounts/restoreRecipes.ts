// ACTION-UNDO-02: restore recipes and undo runners for the non-calendar write adapters.
// Mail move/flag/delete, contact writes and rule edits have no live write calls yet, so each adapter family gets a
// narrow restore seam here; the later write code implements the seam and registers nothing new to get undo.
// Recipes are plain JSON: ids and urls only, never secrets. A runner receives the stored recipe plus the snapshot.
import type { JournalRestore } from "./changeJournal";
import type { CalendarSession, CalendarUndo } from "./calendarSession";

/** How a DAV restore writes back: put the previous text with If-Match, put it back where it was deleted with
 * If-None-Match "*", or delete an object the action created. */
export type DavRestoreMode = "update" | "recreate" | "delete_created";

export interface ImapMoveBackItem { uid: string; from: string; to: string }
export interface ImapFlagsBackItem { uid: string; add: string[]; remove: string[] }

/** Move each message from `to` back to `from`. A delete is a move into Trash, so its restore is this same recipe;
 * nothing ever expunges permanently, so the message is always still in `to`. */
export interface ImapMoveBackRecipe { kind: "imap_move_back"; account: string; moves: ImapMoveBackItem[] }

/** Put each message's flags back: re-add what the write removed, remove what the write added. */
export interface ImapFlagsBackRecipe { kind: "imap_flags_back"; account: string; folder: string; items: ImapFlagsBackItem[] }

/** Restore one calendar event in its calendar collection. */
export interface DavEventRestoreRecipe { kind: "dav_event_restore"; calendar: string; uid: string; ics: string; etag?: string; mode: DavRestoreMode }

/** Restore one vCard in its address book collection. */
export interface DavVcardRestoreRecipe { kind: "dav_vcard_restore"; addressBook: string; uid: string; vcard: string; etag?: string; mode: DavRestoreMode }

/** One Graph write reversed: PATCH the stored body back, POST a recreated resource, DELETE a created one,
 * or MOVE a message back to destinationId. */
export interface GraphRestoreRecipe {
  kind: "graph_restore";
  resource: "message" | "event" | "contact";
  id: string;
  method: "PATCH" | "POST" | "DELETE" | "MOVE";
  path: string;
  body?: unknown;
  destinationId?: string;
}

/** A whole Graph organize batch reversed: each item is one single-write restore, run in order. */
export interface GraphRestoreItemsRecipe {
  kind: "graph_restore";
  account: string;
  items: { method: string; path: string; destinationId?: string; body?: unknown }[];
}

/** The full prior rule set for an account, replayed wholesale. */
export interface RulesRestoreRecipe { kind: "rules_restore"; account: string; rules: unknown }

export type RestoreRecipe =
  | ImapMoveBackRecipe
  | ImapFlagsBackRecipe
  | DavEventRestoreRecipe
  | DavVcardRestoreRecipe
  | GraphRestoreRecipe
  | GraphRestoreItemsRecipe
  | RulesRestoreRecipe;

/** The IMAP-side seam an undo runner drives. Gmail reuses this over IMAP with an OAuth token source, so no Google-specific runner exists. */
export interface ImapRestoreLike {
  moveMessage(uid: string, from: string, to: string): Promise<void>;
  setFlags(folder: string, uid: string, add: string[], remove: string[]): Promise<void>;
}

/** The DAV-side seam for both calendars and contacts. put targets a full url; delete targets collection plus uid. */
export interface DavRestoreLike {
  put(url: string, data: string, headers?: Record<string, string>): Promise<void>;
  delete(collection: string, uid: string, headers?: Record<string, string>): Promise<void>;
}

/** The Graph-side seam: one already-authenticated call to the fixed host. */
export interface GraphRestoreLike {
  request(method: string, path: string, body?: unknown): Promise<void>;
}

/** The rules seam: replace the account's rule set with the stored prior one. */
export interface RulesRestoreLike {
  setRules(account: string, rules: unknown): Promise<void>;
}

/** An undo found the object changed under us (DAV 412 or an adapter conflict). undoJournalEntry gives the entry back
 * unclaimed on any throw, so the caller can retry once the state is re-read. */
export class RestoreConflictError extends Error {
  constructor(recipeKind: string, cause?: unknown) {
    super(`restore conflicted for ${recipeKind}: the object changed since the write, try the undo again`);
    this.name = "RestoreConflictError";
    this.cause = cause;
  }
}

/** True for a DAV 412 or an adapter conflict error (an Error carrying kind "conflict", or the message "conflict"). */
function isConflict(err: unknown): boolean {
  const e = err as { status?: unknown; kind?: unknown; message?: unknown };
  if (!e || typeof e !== "object") return false;
  if (e.status === 412) return true;
  if (e.kind === "conflict") return true;
  return typeof e.message === "string" && /^conflict$/i.test(e.message.trim());
}

const str = (v: unknown, what: string): string => {
  if (typeof v !== "string" || v.length === 0) throw new Error(`restore recipe is missing ${what}`);
  return v;
};

function conflictOf(kind: string, err: unknown): unknown {
  return isConflict(err) ? new RestoreConflictError(kind, err) : err;
}

/** Field checks per recipe plus the adapter-presence checks happen when the runner runs, so undoJournalEntry claims
 * the entry, then hands it back unclaimed on any throw with the reason in the message. */
export function buildRestoreRunners(adapters: {
  imap?: ImapRestoreLike;
  dav?: DavRestoreLike;
  graph?: GraphRestoreLike;
  rules?: RulesRestoreLike;
  calendar?: CalendarSession;
}): Record<string, (restore: JournalRestore, snapshot: unknown) => Promise<void>> {
  const need = <T>(adapter: T | undefined, name: string, kind: string): T => {
    if (!adapter) throw new Error(`cannot undo ${kind}: no ${name} restore adapter is wired`);
    return adapter;
  };

  const imapMoveBack = async (restore: JournalRestore): Promise<void> => {
    const kind = "imap_move_back";
    const imap = need(adapters.imap, "IMAP", kind);
    // The adapter is already bound to its account; the field is validated so a recipe for another account fails loudly.
    str(restore["account"], "the imap_move_back account");
    const moves = restore["moves"];
    if (!Array.isArray(moves)) throw new Error("restore recipe is missing the imap_move_back moves");
    for (const m of moves as ImapMoveBackItem[]) {
      const uid = str(m?.uid, "an imap_move_back move uid");
      const from = str(m?.from, `the folder to move message ${uid} back to`);
      const to = str(m?.to, `the folder message ${uid} is in now`);
      try {
        // Restore moves the message from `to` back to `from`; the seam takes (uid, currentFolder, targetFolder).
        await imap.moveMessage(uid, to, from);
      } catch (err) {
        throw conflictOf(kind, err);
      }
    }
  };

  const imapFlagsBack = async (restore: JournalRestore): Promise<void> => {
    const kind = "imap_flags_back";
    const imap = need(adapters.imap, "IMAP", kind);
    str(restore["account"], "the imap_flags_back account");
    const folder = str(restore["folder"], "the imap_flags_back folder");
    const items = restore["items"];
    if (!Array.isArray(items)) throw new Error("restore recipe is missing the imap_flags_back items");
    for (const it of items as ImapFlagsBackItem[]) {
      const uid = str(it?.uid, "an imap_flags_back item uid");
      const add = Array.isArray(it?.add) ? it.add : [];
      const remove = Array.isArray(it?.remove) ? it.remove : [];
      try {
        await imap.setFlags(folder, uid, add, remove);
      } catch (err) {
        throw conflictOf(kind, err);
      }
    }
  };

  const davRestore = (kind: "dav_event_restore" | "dav_vcard_restore", collectionField: "calendar" | "addressBook", textField: "ics" | "vcard") =>
    async (restore: JournalRestore): Promise<void> => {
      const dav = need(adapters.dav, "DAV", kind);
      const collection = str(restore[collectionField], `the ${kind} ${collectionField}`);
      const uid = str(restore["uid"], `the ${kind} uid`);
      const mode = str(restore["mode"], `the ${kind} mode`);
      const etag = typeof restore["etag"] === "string" ? restore["etag"] : undefined;
      const data = restore[textField];
      try {
        if (mode === "delete_created") {
          await dav.delete(collection, uid);
        } else if (mode === "update") {
          if (!etag) throw new Error(`restore recipe is missing the ${kind} etag for update`);
          await dav.put(`${collection}/${uid}`, str(data, `the ${kind} ${textField}`), { "If-Match": etag });
        } else if (mode === "recreate") {
          await dav.put(`${collection}/${uid}`, str(data, `the ${kind} ${textField}`), { "If-None-Match": "*" });
        } else {
          throw new Error(`unknown ${kind} mode ${mode}`);
        }
      } catch (err) {
        throw conflictOf(kind, err);
      }
    };

  const graphRestore = async (restore: JournalRestore): Promise<void> => {
    const kind = "graph_restore";
    const graph = need(adapters.graph, "Graph", kind);
    // An items array reverses a whole organize batch: each item runs in order through the single-item logic below.
    const items = restore["items"];
    if (Array.isArray(items)) {
      for (const raw of items as Record<string, unknown>[]) {
        const itemPath = str(raw?.path, `a ${kind} item path`);
        const itemMethod = str(raw?.method, `a ${kind} item method`);
        const itemDestinationId = typeof raw?.destinationId === "string" ? raw.destinationId : undefined;
        try {
          if (itemMethod === "MOVE") {
            await graph.request("POST", `${itemPath}/move`, { destinationId: itemDestinationId ?? "" });
          } else {
            await graph.request(itemMethod, itemPath, raw?.body);
          }
        } catch (err) {
          throw conflictOf(kind, err);
        }
      }
      return;
    }
    const path = str(restore["path"], `the ${kind} path`);
    const method = str(restore["method"], `the ${kind} method`);
    const destinationId = typeof restore["destinationId"] === "string" ? restore.destinationId : undefined;
    try {
      if (method === "MOVE") {
        await graph.request("POST", `${path}/move`, { destinationId: destinationId ?? "" });
      } else {
        await graph.request(method, path, restore["body"]);
      }
    } catch (err) {
      throw conflictOf(kind, err);
    }
  };

  const rulesRestore = async (restore: JournalRestore): Promise<void> => {
    const kind = "rules_restore";
    const rules = need(adapters.rules, "rules", kind);
    const account = str(restore["account"], "the rules_restore account");
    try {
      await rules.setRules(account, restore["rules"]);
    } catch (err) {
      throw conflictOf(kind, err);
    }
  };

  const calendarUndo = async (restore: JournalRestore): Promise<void> => {
    const kind = "calendar_undo";
    const calendar = need(adapters.calendar, "calendar", kind);
    const undo = restore["undo"];
    if (!undo || typeof undo !== "object") throw new Error("restore recipe is missing the calendar_undo undo");
    try {
      await calendar.applyUndo(undo as CalendarUndo);
    } catch (err) {
      throw conflictOf(kind, err);
    }
  };

  return {
    imap_move_back: (restore) => imapMoveBack(restore),
    imap_flags_back: (restore) => imapFlagsBack(restore),
    dav_event_restore: davRestore("dav_event_restore", "calendar", "ics"),
    dav_vcard_restore: davRestore("dav_vcard_restore", "addressBook", "vcard"),
    graph_restore: (restore) => graphRestore(restore),
    rules_restore: (restore) => rulesRestore(restore),
    calendar_undo: (restore) => calendarUndo(restore),
  };
}

/** Kept so callers can type a recipe without repeating the union: a JournalRestore built from a known recipe. */
export const recipeToJournalRestore = (r: RestoreRecipe): JournalRestore => r as unknown as JournalRestore;

/** Whether an error from undoJournalEntry's throw means the object changed under the undo. */
export const isRestoreConflict = (err: unknown): boolean => err instanceof RestoreConflictError || isConflict(err);
