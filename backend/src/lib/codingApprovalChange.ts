// What an approval card shows of one change: the old and new text of an edit, or the files a delete removes. `complete: false` means it cannot be shown
// whole, and then no one can allow it (lib/codingBridge.ts). The agent extension builds it where the files are; an older agent's blocked call gives Home
// only the arguments, so Home builds what it can from those.
import { z } from "zod";

/** The most text a card shows of one change; the agent extension holds the same limit. */
export const CHANGE_TEXT_LIMIT = 20_000;

export const ApprovalChange = z.object({
  kind: z.enum(["edit", "write", "delete"]),
  complete: z.boolean(),
  edits: z.array(z.object({ before: z.string().max(CHANGE_TEXT_LIMIT), after: z.string().max(CHANGE_TEXT_LIMIT) })).max(200).optional(),
  count: z.number().int().min(0).optional(),
  unsaved: z.array(z.string().max(4096)).max(100).optional(),
}).strict();
export type ApprovalChange = z.infer<typeof ApprovalChange>;

export function wholeChange(kind: "edit" | "write", edits: { before: string; after: string }[]): ApprovalChange {
  const length = edits.reduce((n, e) => n + e.before.length + e.after.length, 0);
  return edits.length > 0 && edits.length <= 200 && length <= CHANGE_TEXT_LIMIT ? { kind, complete: true, edits } : { kind, complete: false };
}

/** The edit tool's replacements from its arguments, in either shape the tool takes. */
export function editsOfArgs(args: any): ApprovalChange {
  const list = Array.isArray(args?.edits) ? args.edits : [args];
  return list.every((e: any) => typeof e?.oldText === "string" && typeof e?.newText === "string")
    ? wholeChange("edit", list.map((e: any) => ({ before: e.oldText, after: e.newText }))) : { kind: "edit", complete: false };
}

const DELETES = /(^|[\s;&|(`'"/\\])(rm|rmdir|unlink|shred)($|[\s;&|)`'"])|\s-delete($|\s)|\bgit\b[^;&|]*\sclean($|\s)/;
/** A command that removes files; without the agent's own listing it cannot be shown whole. */
export const deletesFiles = (command: string): boolean => DELETES.test(command);
