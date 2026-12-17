// DATA-LOCATION-01b: the first normal boot after a wait records it in Repairs.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { clearHoldNote, HOLD_FILE } from "@/lib/holdMode";
import { raiseIssue, resolveIssue } from "@/lib/issues";

export async function reportStorageWait(recordPath: string): Promise<void> {
  const file = join(dirname(recordPath), HOLD_FILE);
  if (!existsSync(file)) return;
  let since = "";
  try {
    since = String((JSON.parse(readFileSync(file, "utf8")) as { since?: string }).since ?? "");
  } catch {
    // An unreadable note still means the hub waited.
  }
  const from = since ? `from ${new Date(since).toLocaleString()} ` : "";
  await raiseIssue({
    source: "storage",
    key: "waited",
    severity: "error",
    title: "MaiPai was waiting for its storage drive",
    detail: `MaiPai was waiting for its storage drive ${from}until ${new Date().toLocaleString()}. Keep that drive connected while MaiPai runs.`,
  });
  resolveIssue("storage", "waited", { suppressNotification: true });
  clearHoldNote(file);
}
