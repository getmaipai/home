// Backlog item ids: one row each. `check` fails on a duplicated id (run by scripts/check.sh); `add` is the way to insert a row,
// because a hand-run sed with an empty line number once appended a row after every one of the file's 4,072 lines.
//   bun scripts/backlogIds.ts check
//   bun scripts/backlogIds.ts add <AFTER-ID> "<- [ ] **NEW-ID: title** ...>"
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const ROW = /^\s*- \[[ xX~]\] \*\*([A-Z][A-Za-z0-9]*(?:-[A-Za-z0-9]+)+)/;

const idOf = (line: string): string | undefined => ROW.exec(line)?.[1];

export function duplicateIds(text: string): [string, number][] {
  const counts = new Map<string, number>();
  for (const line of text.split("\n")) {
    const id = idOf(line);
    if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return [...counts].filter(([, n]) => n > 1);
}

export function addRow(text: string, afterId: string, row: string): string {
  const id = idOf(row);
  if (!id || row.includes("\n")) throw new Error("The new row must be one line shaped like: - [ ] **ID-01: title** (S).");
  const lines = text.split("\n");
  if (lines.some((line) => idOf(line) === id)) throw new Error(`${id} is already in the backlog. Pick a new id or edit that row.`);
  const anchors = lines.flatMap((line, i) => (idOf(line) === afterId ? [i] : []));
  if (anchors.length !== 1) throw new Error(`Anchor row "${afterId}" was found ${anchors.length} times, so nothing was written. Name one existing id.`);
  let at = anchors[0]! + 1;
  const depth = (line: string) => line.length - line.trimStart().length;
  while (at < lines.length && lines[at]!.trim() && depth(lines[at]!) > depth(lines[anchors[0]!]!)) at++;
  lines.splice(at, 0, row);
  return lines.join("\n");
}

if (import.meta.main) {
  const path = join(import.meta.dir, "..", "docs", "BACKLOG.md");
  const [command, afterId, row] = process.argv.slice(2);
  try {
    if (command === "check") {
      const dups = duplicateIds(readFileSync(path, "utf8"));
      if (dups.length) throw new Error(`docs/BACKLOG.md repeats ${dups.map(([id, n]) => `${id} (${n} rows)`).join(", ")}. Keep one row per id.`);
    } else if (command === "add" && afterId && row) {
      writeFileSync(path, addRow(readFileSync(path, "utf8"), afterId, row));
    } else {
      throw new Error('Use: bun scripts/backlogIds.ts check, or add <AFTER-ID> "<row>"');
    }
  } catch (error) {
    console.error((error as Error).message);
    process.exit(1);
  }
}
