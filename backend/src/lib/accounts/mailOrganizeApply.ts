// MAIL-ANALYZE-04: plan-then-apply for message moves, flags and delete-to-Trash.
// Every write runs inside its own journal entry so one undoJournalBatch(batchId) reverses the whole run.
// A delete is always a move into the Trash folder, never an expunge, so every effect stays undoable.
import { approvedItems, planHash, type PlanApproval } from "./mailPlan";
import { withJournal, type JournalRestore } from "./changeJournal";
import type { ImapRestoreLike } from "./restoreRecipes";
import type { RunTaint } from "./taint";

/** One organizing suggestion the model may make. Only these structured fields have a way in; free text rides along in `why`. */
export type OrganizeSuggestion =
  | { kind: "move"; messageIds: string[]; to: string; why: string }
  | { kind: "trash"; messageIds: string[]; why: string }
  | { kind: "flag"; messageIds: string[]; flag: string; why: string };

/** One approved step of an organize plan. Trash items carry to = the Trash folder, flag items carry flag. */
export interface OrganizeItem {
  id: string;
  kind: "move" | "trash" | "flag";
  messageIds: string[];
  to?: string;
  flag?: string;
  why: string;
}

/** The mailbox seam this module drives: locate reads folders and flags before any write, writes go through the restore seam. */
export interface OrganizeAdapter extends ImapRestoreLike {
  locate(ids: string[]): Promise<{ id: string; folder: string; flags: string[] }[]>;
  /** Optional restore-recipe builder. IMAP keeps the default imap_move_back / imap_flags_back recipes;
   * a provider with its own undo calls (Graph) builds its own recipe from the same inverse operations. */
  restoreFor?: {
    move(account: string, moves: { uid: string; from: string; to: string }[]): JournalRestore;
    flags(account: string, folder: string, items: { uid: string; add: string[]; remove: string[] }[]): JournalRestore;
  };
}

/** Turn suggestions into plan items: ids by position ("o1", "o2"...), trash resolved to the Trash folder,
 * only the known fields copied so extra properties on a suggestion are dropped. hash binds the exact payload. */
export function planOrganize(
  suggestions: readonly OrganizeSuggestion[],
  opts: { trashFolder: string },
): { items: OrganizeItem[]; hash: string } {
  const items: OrganizeItem[] = suggestions.map((s, index) => {
    const item: OrganizeItem = { id: `o${index + 1}`, kind: s.kind, messageIds: [...s.messageIds], why: s.why };
    if (s.kind === "move") item.to = s.to;
    else if (s.kind === "trash") item.to = opts.trashFolder;
    else item.flag = s.flag;
    return item;
  });
  return { items, hash: planHash("organize", items) };
}

const chunk = <T>(list: readonly T[], size: number): T[][] => {
  const out: T[][] = [];
  for (let at = 0; at < list.length; at += size) out.push(list.slice(at, at + size));
  return out;
};

/** One journaled write: snapshot the located messages first, then write inside the entry. No snapshot means no write. */
async function journaledWrite(i: {
  personId: string;
  actionId: string;
  batchId: string;
  taint: RunTaint;
  now?: Date;
  what: string;
  located: { id: string; folder: string; flags: string[] }[];
  apply: () => Promise<void>;
  restore: JournalRestore;
}): Promise<string> {
  const { entryId } = await withJournal(
    { personId: i.personId, actionId: i.actionId, batchId: i.batchId, tool: "mail", taint: i.taint, now: i.now },
    async () => ({ snapshot: i.located, what: i.what }),
    async () => {
      await i.apply();
      return { result: null, restore: i.restore };
    },
  );
  return entryId;
}

/** Apply an approved organize plan. The approval hash is checked against the plan before anything is read or written.
 * Each batch of messages gets its own journal entry under one batchId, so a single undoJournalBatch reverses it all.
 * Messages the mailbox no longer has, or already in the target folder, are reported in skipped and never guessed at. */
export async function applyOrganizePlan(i: {
  personId: string;
  actionId: string;
  batchId: string;
  taint: RunTaint;
  account: string;
  plan: { items: OrganizeItem[]; hash: string };
  approval: PlanApproval;
  adapter: OrganizeAdapter;
  batchSize?: number;
  now?: Date;
}): Promise<{ entryIds: string[]; applied: number; skipped: { id: string; reason: string }[] }> {
  const batchSize = i.batchSize ?? 50;
  // Stale hash throws here, before a single read or write.
  const approved = approvedItems("organize", i.plan.items, i.approval);
  const entryIds: string[] = [];
  const skipped: { id: string; reason: string }[] = [];
  let applied = 0;

  for (const item of approved) {
    for (const ids of chunk(item.messageIds, batchSize)) {
      // Snapshot first: folders and flags come from locate, and without them nothing is written.
      let located: { id: string; folder: string; flags: string[] }[];
      try {
        located = await i.adapter.locate(ids);
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        throw new Error(`could not read the mailbox before writing: nothing was written (${detail})`);
      }
      const found = new Map(located.map((m) => [m.id, m]));
      for (const id of ids) {
        if (!found.has(id)) skipped.push({ id, reason: "that message is no longer in the mailbox" });
      }

      if (item.kind === "flag") {
        const flag = item.flag!;
        // Only messages that do not have the flag yet are touched, grouped by folder: one entry per folder.
        const byFolder = new Map<string, { id: string; folder: string; flags: string[] }[]>();
        for (const m of found.values()) {
          if (m.flags.includes(flag)) continue;
          const group = byFolder.get(m.folder) ?? [];
          group.push(m);
          byFolder.set(m.folder, group);
        }
        for (const [folder, group] of byFolder) {
          const entryId = await journaledWrite({
            personId: i.personId,
            actionId: i.actionId,
            batchId: i.batchId,
            taint: i.taint,
            now: i.now,
            what: `flag ${group.length} messages`,
            located: group,
            apply: async () => {
              for (const m of group) await i.adapter.setFlags(folder, m.id, [flag], []);
            },
            restore:
              i.adapter.restoreFor?.flags(i.account, folder, group.map((m) => ({ uid: m.id, add: [], remove: [flag] }))) ?? {
                kind: "imap_flags_back",
                account: i.account,
                folder,
                items: group.map((m) => ({ uid: m.id, add: [], remove: [flag] })),
              },
          });
          entryIds.push(entryId);
          applied += group.length;
        }
        continue;
      }

      // move and trash are both plain moves; a message already in the target folder is skipped, not moved twice.
      const target = item.to!;
      const toMove = [...found.values()].filter((m) => {
        if (m.folder === target) {
          skipped.push({ id: m.id, reason: "already there" });
          return false;
        }
        return true;
      });
      if (toMove.length === 0) continue;
      const moves = toMove.map((m) => ({ uid: m.id, from: m.folder, to: target }));
      const restore =
        i.adapter.restoreFor?.move(i.account, moves) ?? { kind: "imap_move_back", account: i.account, moves };
      const what = item.kind === "trash" ? `move ${moves.length} messages to Trash` : `move ${moves.length} messages to ${target}`;
      const entryId = await journaledWrite({
        personId: i.personId,
        actionId: i.actionId,
        batchId: i.batchId,
        taint: i.taint,
        now: i.now,
        what,
        located: toMove,
        apply: async () => {
          for (const m of toMove) await i.adapter.moveMessage(m.id, m.folder, target);
        },
        restore,
      });
      entryIds.push(entryId);
      applied += moves.length;
    }
  }
  return { entryIds, applied, skipped };
}

/** Contact and VIP suggestions from reply counts. These only feed the contacts cleanup plan; nothing here writes. */
export function suggestContacts(
  senders: { address: string; name?: string; replies: number; inContacts: boolean }[],
): { kind: "vip" | "new_contact"; address: string; name?: string; why: string; autoAdd: false }[] {
  const out: { kind: "vip" | "new_contact"; address: string; name?: string; why: string; autoAdd: false }[] = [];
  for (const s of senders) {
    if (s.inContacts && s.replies >= 5) {
      const tip = { kind: "vip" as const, address: s.address, why: `you wrote back ${s.replies} times`, autoAdd: false as const };
      out.push(s.name === undefined ? tip : { ...tip, name: s.name });
    } else if (!s.inContacts && s.replies >= 3) {
      const tip = {
        kind: "new_contact" as const,
        address: s.address,
        why: `you wrote back ${s.replies} times and they are not in your address book`,
        autoAdd: false as const,
      };
      out.push(s.name === undefined ? tip : { ...tip, name: s.name });
    }
  }
  return out;
}
