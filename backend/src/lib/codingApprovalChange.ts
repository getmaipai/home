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

/** The simple commands of a shell line, each as its words with quotes taken off. `$(...)` and backticks run even inside double quotes. */
function simpleCommands(line: string): string[][] {
  const commands: string[][] = [[]]; let word: string | null = null; let quote = "";
  /** The quoting around each open `(`, `$(` or backtick, restored when it closes. */
  const open: { close: string; quote: string }[] = [];
  const endWord = (): void => { if (word !== null) commands.at(-1)!.push(word); word = null; };
  const endCommand = (): void => { endWord(); commands.push([]); };
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (quote !== "'" && c === "\\") { const next = line[++i] ?? ""; if (next !== "\n") word = (word ?? "") + next; }
    else if (quote !== "'" && c === "$" && line[i + 1] === "(") { i++; endCommand(); open.push({ close: ")", quote }); quote = ""; }
    else if (quote !== "'" && c === "`") { endCommand(); if (open.at(-1)?.close === "`") quote = open.pop()!.quote; else { open.push({ close: "`", quote }); quote = ""; } }
    else if (quote) { if (c === quote) quote = ""; else word += c; }
    else if (c === "'" || c === "\"") { quote = c; word ??= ""; }
    else if (";&|()\n".includes(c)) { endCommand(); if (c === "(") open.push({ close: ")", quote: "" }); else if (c === ")" && open.at(-1)?.close === ")") quote = open.pop()!.quote; }
    else if (c === " " || c === "\t") endWord();
    else word = (word ?? "") + c;
  }
  endWord();
  return commands;
}

const DELETE_WORDS = new Set(["rm", "rmdir", "unlink", "shred"]);
/** Words that run what follows them. Their own options vary, so any later delete word counts. */
const WRAPPERS = new Set(["sudo", "doas", "env", "nohup", "time", "nice", "command", "exec", "builtin", "xargs", "timeout", "stdbuf", "setsid", "busybox", "parallel", "then", "do", "else", "elif", "if", "while", "until", "!", "{"]);
/** Commands whose argument is itself a command line. */
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "eval", "su", "ssh"]);
const nameOf = (word: string): string => word.slice(word.lastIndexOf("/") + 1);

function removes(words: string[]): boolean {
  let at = 0;
  while (at < words.length && /^([A-Za-z_]\w*\+?=|\d*[<>])/.test(words[at]!)) at += /[<>]$/.test(words[at]!) ? 2 : 1;
  const name = nameOf(words[at] ?? ""); const rest = words.slice(at + 1);
  if (DELETE_WORDS.has(name)) return true;
  if (WRAPPERS.has(name)) return rest.some((_, i) => removes(rest.slice(i)));
  if (SHELLS.has(name)) return rest.some((arg) => deletesFiles(arg)) || (name === "ssh" && rest.some((_, i) => removes(rest.slice(i))));
  if (name === "find") return rest.some((arg, i) => arg === "-delete" || (/^-(exec|ok)(dir)?$/.test(arg) && removes(rest.slice(i + 1))));
  if (name !== "git") return false;
  let sub = 0;
  while (rest[sub]?.startsWith("-")) sub += rest[sub] === "-C" || rest[sub] === "-c" ? 2 : 1;
  return rest[sub] === "clean" || rest[sub] === "rm";
}

/** A command that removes files; without the agent's own listing it cannot be shown whole. */
export const deletesFiles = (command: string): boolean => simpleCommands(command).some(removes);
