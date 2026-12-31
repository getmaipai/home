// PREP-49: what the hub already knows about an outside worker being out of usage. Only readings it has stored are looked at (nothing is asked of
// Claude or Codex here), and only a full window with a reset still ahead counts: without one Home does not know it is still out, so it does not guess.
import { limitsFor } from "@/lib/codingAccounts";
import { lastCodexWindows } from "@/lib/codingCodexReading";
import type { CodingWorker } from "@/lib/codingTurns";
import type { PersonRow } from "@/types";

type Window = { used_percent: number; resets_at: string | null };

function windowsOf(person: Pick<PersonRow, "id">, worker: CodingWorker): readonly Window[] {
  if (worker === "codex") return lastCodexWindows(person.id) ?? limitsFor(person).codex?.windows ?? [];
  if (worker !== "claude-code") return [];
  const claude = limitsFor(person).claude_code;
  return [claude?.five_hour, claude?.seven_day].filter((w): w is Window => Boolean(w));
}

/** The line that refuses a send, or null. The reset named is the last of the full windows: all of them must refill. */
export function workerOutLine(person: Pick<PersonRow, "id">, worker: CodingWorker): string | null {
  const until = windowsOf(person, worker)
    .filter((w) => w.used_percent >= 100 && w.resets_at && Date.parse(w.resets_at) > Date.now())
    .map((w) => Date.parse(w.resets_at!));
  if (until.length === 0) return null;
  const when = new Date(Math.max(...until)).toLocaleString("en-US", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  return `${worker === "codex" ? "Codex" : "Claude Code"} is out of usage until ${when}. Pick Local to send now, or try again after that.`;
}
