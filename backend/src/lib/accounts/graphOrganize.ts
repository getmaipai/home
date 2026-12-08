// MAIL-ANALYZE-06 part B: the live Graph organize adapter. One Graph mailbox
// behind the OrganizeAdapter + HeaderSource + GraphRestoreLike seam: header-only
// pages for the sweep, locate/move/flag for the journal-driven writes, and the
// graph_restore request seam for undo. Message ids are Graph ids and stay
// immutable across moves (every request sends Prefer: IdType="ImmutableId"), so
// an undo in a later session still finds the same message. A delete is a move
// into Deleted Items, never a DELETE, so every effect stays undoable. Errors
// crossing the seam carry only a kind: never server text, never the token.
import { GRAPH_BASE } from "./graphMail";
import { MailError, checkAddress, type TokenSource } from "./mailSession";
import type { HeaderRecord, HeaderSource } from "./mailAnalyzeSweep";
import type { OrganizeAdapter } from "./mailOrganizeApply";
import type { GraphRestoreLike } from "./restoreRecipes";
import type { JournalRestore } from "./changeJournal";

/** The organize session: plan-apply writes, header paging for the sweep, the Graph restore seam, and a close. */
export interface GraphOrganizeSession extends OrganizeAdapter, HeaderSource, GraphRestoreLike {
  trashFolder(): Promise<string>;
  close(): Promise<void>;
}

const REQUEST_TIMEOUT_MS = 30_000;
/** Every request asks for immutable ids so a move keeps the message id. */
const PREFER = 'IdType="ImmutableId"';
/** The well-known folder a Graph delete lands in; "Trash" means the same folder. */
const DELETED_ITEMS = "Deleted Items";
const FOLDERS_PATH = "/me/mailFolders?$top=100&$select=id,displayName";
const LOCATE_SELECT = "/me/messages/%s?$select=id,parentFolderId,isRead,flag";

interface GraphFolder {
  id?: unknown;
  displayName?: unknown;
}

interface GraphMessageStub {
  id?: unknown;
  parentFolderId?: unknown;
  isRead?: unknown;
  flag?: { flagStatus?: unknown };
}

interface GraphHeaderRow {
  id?: unknown;
  subject?: unknown;
  from?: { emailAddress?: { address?: unknown; name?: unknown } };
  receivedDateTime?: unknown;
  internetMessageHeaders?: { name?: unknown; value?: unknown }[];
}

const str = (value: unknown): string => (typeof value === "string" ? value : "");

/** internetMessageHeaders name to HeaderRecord key, the seven headers the sweep reads. */
const HEADER_NAMES: [string, keyof HeaderRecord["headers"]][] = [
  ["List-Id", "listId"],
  ["List-Unsubscribe", "listUnsubscribe"],
  ["List-Unsubscribe-Post", "listUnsubscribePost"],
  ["Precedence", "precedence"],
  ["Authentication-Results", "authResults"],
  ["Auto-Submitted", "autoSubmitted"],
  ["Reply-To", "replyTo"],
];

export async function openGraphOrganizeSession(deps: { tokenSource: TokenSource; fetch?: typeof fetch }): Promise<GraphOrganizeSession> {
  const doFetch = deps.fetch ?? globalThis.fetch;
  let closed = false;
  // Folder list fetched once per session on first need; names and ids read from the same list.
  let folders: GraphFolder[] | null = null;

  /** A token failure says the account is not connected; only the kind survives, never the token. */
  async function token(): Promise<string> {
    try {
      return await deps.tokenSource();
    } catch {
      throw new MailError("not_connected");
    }
  }

  /** One Graph call on the fixed origin. The token source is asked every time;
   * a rejected fetch or an abort is a timeout, and no reply text reaches an error. */
  async function call(pathOrUrl: string, method: string, body?: unknown): Promise<{ status: number; json: unknown }> {
    if (closed) throw new MailError("not_connected");
    const bearer = await token();
    const url = pathOrUrl.startsWith(GRAPH_BASE) ? pathOrUrl : `${GRAPH_BASE}${pathOrUrl}`;
    const headers: Record<string, string> = { Authorization: `Bearer ${bearer}`, Prefer: PREFER };
    let payload: string | undefined;
    if (body !== undefined) {
      payload = JSON.stringify(body);
      headers["Content-Type"] = "application/json";
    }
    let response: Response;
    try {
      response = await doFetch(url, {
        method,
        headers,
        ...(payload === undefined ? {} : { body: payload }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new MailError("timed_out");
    }
    let json: unknown = null;
    if (response.status !== 204) {
      try {
        json = await response.json();
      } catch {
        json = null;
      }
    }
    return { status: response.status, json };
  }

  /** Status mapping per the brief: auth is not_connected, a fetch abort is timed_out (mapped in call), anything else non-ok is failed. */
  function expectOk(reply: { status: number; json: unknown }, statuses: number[]): void {
    if (statuses.includes(reply.status)) return;
    if (reply.status === 401 || reply.status === 403) throw new MailError("not_connected");
    throw new MailError("failed");
  }

  /** An error that carries only a kind: no server text, no secret. */
  function kindError(kind: string): Error {
    return Object.assign(new Error(kind), { kind });
  }

  /** The folder list, fetched once per session and cached. */
  async function ensureFolders(): Promise<GraphFolder[]> {
    if (folders !== null) return folders;
    const reply = await call(FOLDERS_PATH, "GET");
    expectOk(reply, [200]);
    const value = Array.isArray((reply.json as { value?: unknown })?.value)
      ? ((reply.json as { value: unknown[] }).value as GraphFolder[])
      : [];
    folders = value;
    return folders;
  }

  /** Folder id from a display name in an already-loaded list, case-insensitive.
   * "Trash" and "Deleted Items" both mean the well-known deleteditems folder. */
  function folderIdIn(list: GraphFolder[], name: string): string {
    const key = name.toLowerCase();
    const wanted = key === "trash" || key === "deleted items" ? "deleted items" : key;
    const hit = list.find((f) => str(f.displayName).toLowerCase() === wanted);
    if (!hit || str(hit.id) === "") throw new MailError("failed");
    return str(hit.id);
  }

  async function folderId(name: string): Promise<string> {
    return folderIdIn(await ensureFolders(), name);
  }

  /** Display name from a folder id, read from the same cached list. Unknown ids fail. */
  async function folderName(id: string): Promise<string> {
    const list = await ensureFolders();
    const hit = list.find((f) => str(f.id) === id);
    if (!hit || str(hit.displayName) === "") throw new MailError("failed");
    return str(hit.displayName);
  }

  /** Read one message's folder and flags; a 404 gives undefined (the message is gone). */
  async function fetchOne(id: string): Promise<GraphMessageStub | undefined> {
    const reply = await call(LOCATE_SELECT.replace("%s", encodeURIComponent(id)), "GET");
    if (reply.status === 404) return undefined;
    expectOk(reply, [200]);
    return (reply.json ?? {}) as GraphMessageStub;
  }

  /** The current flags of a message stub as IMAP-style flag names. */
  function flagsOf(stub: GraphMessageStub): string[] {
    const flags: string[] = [];
    if (stub.isRead === true) flags.push("\\Seen");
    if (str(stub.flag?.flagStatus) === "flagged") flags.push("\\Flagged");
    return flags;
  }

  const session: GraphOrganizeSession = {
    async page(cursor, limit): Promise<{ records: HeaderRecord[]; next: string | null }> {
      // Headers only, never body or bodyPreview; the cursor is a full nextLink under the fixed origin.
      const path =
        cursor === null || cursor === ""
          ? `/me/mailFolders/inbox/messages?$top=${limit}&$select=id,subject,from,receivedDateTime,internetMessageHeaders`
          : cursor;
      const reply = await call(path, "GET");
      expectOk(reply, [200]);
      const rows = Array.isArray((reply.json as { value?: unknown })?.value)
        ? ((reply.json as { value: unknown[] }).value as GraphHeaderRow[])
        : [];
      const records: HeaderRecord[] = rows.map((row) => {
        const address = str(row.from?.emailAddress?.address);
        const name = str(row.from?.emailAddress?.name).trim();
        let checked: string | undefined;
        if (address !== "") {
          try {
            checked = checkAddress(address);
          } catch {
            checked = undefined;
          }
        }
        const headers: HeaderRecord["headers"] = {};
        for (const [headerName, key] of HEADER_NAMES) {
          const entry = (row.internetMessageHeaders ?? []).find((h) => str(h?.name).toLowerCase() === headerName.toLowerCase());
          if (entry !== undefined) headers[key] = str(entry.value);
        }
        return {
          id: str(row.id),
          from: name !== "" && address !== "" ? `${name} <${address}>` : address,
          ...(checked === undefined ? {} : { address: checked }),
          subject: str(row.subject),
          date: str(row.receivedDateTime),
          headers,
          snippet: "",
        };
      });
      const link = (reply.json as { "@odata.nextLink"?: unknown })?.["@odata.nextLink"];
      const next = typeof link === "string" && link.startsWith(GRAPH_BASE) ? link : null;
      return { records, next };
    },

    async readBody(): Promise<string> {
      // The organize path reads headers only; bodies never arrive here.
      throw new MailError("failed");
    },

    async locate(ids): Promise<{ id: string; folder: string; flags: string[] }[]> {
      const out: { id: string; folder: string; flags: string[] }[] = [];
      for (const id of ids) {
        const stub = await fetchOne(id);
        if (stub === undefined) continue; // gone: left out, never guessed at
        const folder = await folderName(str(stub.parentFolderId));
        out.push({ id, folder, flags: flagsOf(stub) });
      }
      return out;
    },

    async moveMessage(id, from, to): Promise<void> {
      // Locate first: a message that is not where we think it is is a conflict, never a guess.
      const stub = await fetchOne(id);
      const fromId = await folderId(from);
      if (stub === undefined || str(stub.parentFolderId) !== fromId) throw kindError("conflict");
      const toId = await folderId(to);
      const reply = await call(`/me/messages/${encodeURIComponent(id)}/move`, "POST", { destinationId: toId });
      expectOk(reply, [200, 201]);
    },

    async setFlags(folder, id, add, remove): Promise<void> {
      // Only \Seen (isRead) and \Flagged (follow-up flag) exist on Graph; anything else is refused.
      for (const flag of [...add, ...remove]) {
        if (flag !== "\\Seen" && flag !== "\\Flagged") throw new MailError("failed");
      }
      const stub = await fetchOne(id);
      const folderIdWanted = await folderId(folder);
      if (stub === undefined || str(stub.parentFolderId) !== folderIdWanted) throw kindError("conflict");
      const body: { isRead?: boolean; flag?: { flagStatus: string } } = {};
      const wantRead = add.includes("\\Seen") ? true : remove.includes("\\Seen") ? false : undefined;
      if (wantRead !== undefined && stub.isRead !== wantRead) body.isRead = wantRead;
      const wantFlagged = add.includes("\\Flagged") ? true : remove.includes("\\Flagged") ? false : undefined;
      if (wantFlagged !== undefined && (str(stub.flag?.flagStatus) === "flagged") !== wantFlagged) {
        body.flag = { flagStatus: wantFlagged ? "flagged" : "notFlagged" };
      }
      if (Object.keys(body).length === 0) return; // already in the wanted state
      const reply = await call(`/me/messages/${encodeURIComponent(id)}`, "PATCH", body);
      expectOk(reply, [200, 204]);
    },

    async request(method, path, body?): Promise<void> {
      if (!path.startsWith("/me/")) throw new MailError("failed");
      const reply = await call(path, method, body);
      expectOk(reply, [200, 201, 204]);
    },

    restoreFor: {
      move(account, moves): JournalRestore {
        // The folder list is already cached: locate ran before any write, so ids resolve synchronously here.
        if (folders === null) throw new MailError("failed");
        const list = folders;
        return {
          kind: "graph_restore",
          account,
          items: moves.map((m) => ({
            method: "MOVE",
            path: `/me/messages/${encodeURIComponent(m.uid)}`,
            destinationId: folderIdIn(list, m.from),
          })),
        };
      },
      flags(account, folder, items): JournalRestore {
        return {
          kind: "graph_restore",
          account,
          // The restore items hold the inverse operation; map each flag back to its Graph field.
          items: items.map((it) => {
            const body: { isRead?: boolean; flag?: { flagStatus: string } } = {};
            if (it.add.includes("\\Seen") || it.remove.includes("\\Seen")) body.isRead = it.add.includes("\\Seen");
            if (it.add.includes("\\Flagged") || it.remove.includes("\\Flagged")) {
              body.flag = { flagStatus: it.add.includes("\\Flagged") ? "flagged" : "notFlagged" };
            }
            return { method: "PATCH", path: `/me/messages/${encodeURIComponent(it.uid)}`, body };
          }),
        };
      },
    },

    async trashFolder(): Promise<string> {
      // The displayName of the well-known deleteditems folder; the listing backs the lookup.
      await folderId(DELETED_ITEMS);
      return DELETED_ITEMS;
    },

    async close(): Promise<void> {
      closed = true;
    },
  };
  return session;
}
