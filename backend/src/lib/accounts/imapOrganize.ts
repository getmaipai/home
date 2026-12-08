// MAIL-ANALYZE-06 part A: the live IMAP organize adapter. One imapflow session
// behind the OrganizeAdapter + HeaderSource seam: header-only pages for the
// sweep, locate/move/flag for the journal-driven writes. Message ids are RFC
// Message-ID header values with angle brackets, because a uid changes when a
// message moves and the Message-ID does not, so an undo in a later session
// still finds the same message. A delete is a move to Trash, never an
// expunge. Errors crossing the seam carry only a kind: never server text,
// never a secret.
import { ImapFlow } from "imapflow";

import type { ImapPreset } from "./imap";
import { toMailError, toMailErrorFromToken } from "./imap";
import type { OrganizeAdapter } from "./mailOrganizeApply";
import { HEADER_FIELDS, parseHeaderBlock } from "./mailHeaders";
import type { HeaderRecord, HeaderSource } from "./mailAnalyzeSweep";
import { MailError, type MailCreds, type TokenSource } from "./mailSession";

/** Auth handed to the client: password auth, or XOAUTH2 when a token source supplied one. */
type ImapConnectAuth = { user: string; pass: string } | { user: string; accessToken: string };

/** Minimal imapflow surface the adapter uses, so tests can inject a fake. */
export interface ImapOrganizeLike {
  connect(): Promise<void>;
  list(): Promise<{ path: string; specialUse?: string }[]>;
  getMailboxLock(path: string): Promise<{ release(): void }>;
  search(criteria: object, opts?: { uid?: boolean }): Promise<number[] | false>;
  fetch(
    range: string | number[],
    query: object,
    opts?: { uid?: boolean },
  ): AsyncIterable<{ uid: number; flags?: Set<string>; headers?: Buffer }>;
  messageMove(
    range: string,
    destination: string,
    opts?: { uid?: boolean },
  ): Promise<{ path?: string; destination?: string; uidMap?: Map<number, number> } | false>;
  messageFlagsAdd(range: string, flags: string[], opts?: { uid?: boolean }): Promise<boolean>;
  messageFlagsRemove(range: string, flags: string[], opts?: { uid?: boolean }): Promise<boolean>;
  logout(): Promise<void>;
}

/** The organize session: plan-apply writes, header paging for the sweep, and a close. */
export interface ImapOrganizeSession extends OrganizeAdapter, HeaderSource {
  trashFolder(): Promise<string>;
  close(): Promise<void>;
}

/** locate and the folder scan touch at most this many mailboxes per call. */
const MAX_FOLDERS = 50;

/** An error that carries only a kind: no server text, no secret. */
function kindError(kind: string): Error {
  return Object.assign(new Error(kind), { kind });
}

/** The folder listing with failures mapped to MailError kinds. */
async function listFolders(client: ImapOrganizeLike): Promise<{ path: string; specialUse?: string }[]> {
  try {
    return await client.list();
  } catch (err) {
    throw toMailError(err);
  }
}

/** The Message-ID header value from a raw header block, unfolded. Absent gives undefined. */
function messageIdOf(raw: string): string | undefined {
  const match = raw.match(/^Message-ID:[ \t]*([^\r\n]*)(?:\r?\n[ \t]+[^\r\n]*)*/im);
  if (!match) return undefined;
  const value = (match[1] ?? "").replace(/\r?\n[ \t]+/g, "").trim();
  return value === "" ? undefined : value;
}

export function openImapOrganizeSession(
  creds: MailCreds,
  preset: ImapPreset,
  deps?: {
    createClient?: (opts: { host: string; port: number; secure: boolean; auth: ImapConnectAuth }) => ImapOrganizeLike;
    /** Called before connect; its failure maps to a MailError kind before the client is used. */
    tokenSource?: TokenSource;
  },
): Promise<ImapOrganizeSession> {
  return (async (): Promise<ImapOrganizeSession> => {
    // A token source is consulted before any connect; nothing else runs if it fails.
    let auth: ImapConnectAuth;
    if (deps?.tokenSource) {
      let accessToken: string;
      try {
        accessToken = await deps.tokenSource();
      } catch (err) {
        throw toMailErrorFromToken(err);
      }
      auth = { user: creds.user, accessToken };
    } else {
      auth = { user: creds.user, pass: creds.secret };
    }
    const connectOpts = { host: preset.host, port: preset.port, secure: preset.secure, auth };
    // imapflow's public types are wider than this minimal seam, so the default
    // client is narrowed here; it satisfies the surface at runtime.
    const client: ImapOrganizeLike =
      deps?.createClient?.(connectOpts) ?? (new ImapFlow({ ...connectOpts, logger: false }) as unknown as ImapOrganizeLike);

    try {
      await client.connect();
    } catch (err) {
      throw toMailError(err);
    }

    let closed = false;
    let trash: string | undefined;

    /** Uids of one mailbox (must already be locked) whose Message-ID equals id; none gives undefined. */
    async function findUid(folder: string, id: string): Promise<number | undefined> {
      const found = await client.search({ header: { "message-id": id } }, { uid: true });
      const uids = Array.isArray(found) ? found : [];
      return uids[0];
    }

    /** Run body with folder locked; a mailbox that cannot be locked gives skip instead of throwing. */
    async function withLock<T>(folder: string, body: () => Promise<T>, skipOnLockFailure: true): Promise<T | undefined>;
    async function withLock<T>(folder: string, body: () => Promise<T>, skipOnLockFailure?: false): Promise<T>;
    async function withLock<T>(folder: string, body: () => Promise<T>, skipOnLockFailure?: boolean): Promise<T | undefined> {
      let lock: { release(): void };
      try {
        lock = await client.getMailboxLock(folder);
      } catch (err) {
        if (skipOnLockFailure) return undefined;
        throw toMailError(err);
      }
      try {
        return await body();
      } catch (err) {
        if (err instanceof MailError || (err instanceof Error && typeof (err as { kind?: unknown }).kind === "string")) throw err;
        throw toMailError(err);
      } finally {
        lock.release();
      }
    }

    const session: ImapOrganizeSession = {
      async page(cursor, limit): Promise<{ records: HeaderRecord[]; next: string | null }> {
        let lock: { release(): void };
        try {
          lock = await client.getMailboxLock("INBOX");
        } catch (err) {
          throw toMailError(err);
        }
        try {
          const found = await client.search({ all: true }, { uid: true });
          const uids = (Array.isArray(found) ? found : []).slice().sort((a, b) => b - a); // newest first
          const start = cursor === null || cursor === "" ? 0 : Number.parseInt(cursor, 10);
          const from = Number.isNaN(start) ? 0 : start;
          const pageUids = uids.slice(from, from + limit);
          const records: HeaderRecord[] = [];
          if (pageUids.length > 0) {
            // Headers only: never source, bodyParts or a body.
            const byUid = new Map<number, string>();
            for await (const fetched of client.fetch(
              pageUids,
              { uid: true, flags: true, headers: [...HEADER_FIELDS, "Message-ID"] },
              { uid: true },
            )) {
              byUid.set(fetched.uid, fetched.headers?.toString() ?? "");
            }
            // Keep the newest-first order the page asked for, not whatever order the fetch yielded.
            for (const uid of pageUids) {
              const raw = byUid.get(uid);
              if (raw === undefined) continue;
              const messageId = messageIdOf(raw);
              if (messageId === undefined) continue; // no Message-ID: nothing stable to call this message
              records.push(await parseHeaderBlock(raw, messageId, ""));
            }
          }
          const end = from + pageUids.length;
          return { records, next: end < uids.length ? String(end) : null };
        } catch (err) {
          if (err instanceof MailError || (err instanceof Error && typeof (err as { kind?: unknown }).kind === "string")) throw err;
          throw toMailError(err);
        } finally {
          lock.release();
        }
      },

      async readBody(): Promise<string> {
        // The organize path reads headers only; bodies never arrive here.
        throw new MailError("failed");
      },

      async locate(ids): Promise<{ id: string; folder: string; flags: string[] }[]> {
        const boxes = await listFolders(client);
        const folders = boxes.slice(0, MAX_FOLDERS);
        const out: { id: string; folder: string; flags: string[] }[] = [];
        // One pass per id asked, in order: the first folder holding it wins.
        for (const id of ids) {
          for (const box of folders) {
            const hit = await withLock(
              box.path,
              async () => {
                const uid = await findUid(box.path, id);
                if (uid === undefined) return undefined;
                let flags: string[] = [];
                for await (const fetched of client.fetch([uid], { uid: true, flags: true }, { uid: true })) {
                  if (fetched.uid === uid) flags = [...(fetched.flags ?? [])];
                }
                return { id, folder: box.path, flags };
              },
              true,
            );
            if (hit !== undefined) {
              out.push(hit);
              break;
            }
          }
        }
        return out;
      },

      async moveMessage(id, from, to): Promise<void> {
        await withLock(from, async () => {
          const uid = await findUid(from, id);
          // Not in the named folder: a conflict, never a guess about where it went.
          if (uid === undefined) throw kindError("conflict");
          const moved = await client.messageMove(String(uid), to, { uid: true });
          if (moved === false) throw kindError("failed"); // no such destination
        });
      },

      async setFlags(folder, id, add, remove): Promise<void> {
        await withLock(folder, async () => {
          const uid = await findUid(folder, id);
          if (uid === undefined) throw kindError("conflict");
          if (add.length > 0) await client.messageFlagsAdd(String(uid), add, { uid: true });
          if (remove.length > 0) await client.messageFlagsRemove(String(uid), remove, { uid: true });
        });
      },

      async trashFolder(): Promise<string> {
        if (trash === undefined) {
          const boxes = await listFolders(client);
          const marked = boxes.find((b) => b.specialUse === "\\Trash");
          trash = marked?.path ?? "Trash";
        }
        return trash;
      },

      async close(): Promise<void> {
        if (closed) return;
        closed = true;
        try {
          await client.logout();
        } catch {
          // closing is quiet: an already-dead socket is a closed session
        }
      },
    };

    return session;
  })();
}
