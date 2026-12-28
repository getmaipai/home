/** An in-memory IMAP mailbox behind the ImapLike seam: folders, per-folder UIDs, moves and flags. */
import type { ImapLike, ImapSearchCriteria } from "@/lib/accounts/imap";
import type { ImapOrganizeLike } from "@/lib/accounts/imapOrganize";

interface Msg { uid: number; folder: string; messageId: string; from: string; flags: string[] }

export function fakeMailbox(initial: { messageId: string; from: string }[]) {
  let nextUid = 1;
  let messages: Msg[] = initial.map((m) => ({ ...m, uid: nextUid++, folder: "INBOX", flags: [] }));
  const at = (folder: string, uid: number) => messages.find((m) => m.folder === folder && m.uid === uid);
  const fetched = (m: Msg) => ({ uid: m.uid, flags: [...m.flags], envelope: { messageId: m.messageId, from: [{ address: m.from }], subject: "Sale", date: new Date() } });
  const client: ImapLike = {
    async connect() {},
    async getMailboxLock() { return {}; },
    async search(folder: string, criteria: ImapSearchCriteria) {
      const wanted = (criteria as { header?: Record<string, string> }).header?.["message-id"];
      return messages.filter((m) => m.folder === folder && (!wanted || m.messageId === wanted)).map((m) => m.uid);
    },
    async fetch(folder, uids) { return new Map(uids.flatMap((uid) => { const m = at(folder, uid); return m ? [[uid, fetched(m)] as const] : []; })); },
    async fetchOne(folder, uid) { const m = at(folder, uid); if (!m) throw new Error("no message"); return fetched(m); },
    async download() { return { content: Buffer.from("") }; },
    async messageMove(folder, uids, destination) {
      const uidMap = new Map<number, number>();
      for (const uid of uids) { const m = at(folder, uid); if (!m) continue; m.folder = destination; m.uid = nextUid++; uidMap.set(uid, m.uid); }
      return { uidMap };
    },
    async messageFlagsAdd(folder, uids, flags) { for (const uid of uids) { const m = at(folder, uid); if (!m) throw new Error("no message"); m.flags.push(...flags); } return true; },
    async messageFlagsRemove(folder, uids, flags) { for (const uid of uids) { const m = at(folder, uid); if (!m) throw new Error("no message"); m.flags = m.flags.filter((f) => !flags.includes(f)); } return true; },
    async logout() {},
  };
  let selected = "INBOX";
  const organize: ImapOrganizeLike = {
    async connect() {},
    async list() { return ["INBOX", "Archive"].map((path) => ({ path })); },
    async getMailboxLock(path) { selected = path; return { release() {} }; },
    async search(criteria) { return client.search(selected, criteria as ImapSearchCriteria); },
    async *fetch(range) { for (const uid of [range].flat().map(Number)) { const m = at(selected, uid); if (m) yield { uid, flags: new Set(m.flags) }; } },
    async messageMove(range, destination) { return (await client.messageMove!(selected, [Number(range)], destination)) as { uidMap: Map<number, number> }; },
    async messageFlagsAdd(range, flags) { await client.messageFlagsAdd!(selected, [Number(range)], flags); return true; },
    async messageFlagsRemove(range, flags) { await client.messageFlagsRemove!(selected, [Number(range)], flags); return true; },
    async logout() {},
  };
  const byId = (messageId: string) => messages.find((m) => m.messageId === messageId);
  return {
    client,
    organize,
    where: (messageId: string) => byId(messageId)?.folder,
    flags: (messageId: string) => byId(messageId)?.flags ?? [],
    remove: (messageId: string) => { messages = messages.filter((m) => m.messageId !== messageId); },
    add: (messageId: string, from: string) => { messages.push({ messageId, from, uid: nextUid++, folder: "INBOX", flags: [] }); },
    setFlags: (messageId: string, flags: string[]) => { byId(messageId)!.flags = flags; },
  };
}
