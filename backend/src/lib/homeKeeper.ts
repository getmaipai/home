// HOME-KEEPER-01: the root keeper (scripts/keeper/maipai-home-keeper) writes typed values to its status file while Home is down
// or being repaired. Once Home is back it says what happened on Repairs, which also notifies (an `error` issue), and it says when
// the keeper itself has gone quiet. The Stack tells the admin while Home is down.
import { readFileSync } from "node:fs";
import { z } from "zod";
import { raiseIssue, resolveIssue } from "@/lib/issues";

const DEFAULT_STATUS = "/usr/local/var/maipai-home-keeper/status.json";
export const KEEPER_SILENT_AFTER_S = 120;
export const KEEPER_POLL_MS = 30_000;

const Status = z.object({
  heartbeat: z.number(),
  state: z.enum(["ok", "down", "repairing", "repaired", "needs_you"]),
  downSince: z.number().nullable(),
  result: z.string().nullable(),
});

const WHY: Record<string, string> = {
  port_held: "Another program is using Home's port.",
  schema_ahead: "The installed version cannot read your data.",
  no_matching_tag: "The installed version cannot read your data, and no published version that can was found.",
  copy_unverified: "A safe copy of your data could not be made, so nothing was changed.",
  install_failed: "Installing a version that can read your data did not work.",
  still_down: "Restarting it did not help.",
};

const clock = (seconds: number | null): string => seconds === null ? "earlier"
  : new Date(seconds * 1000).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });

function read(): z.infer<typeof Status> | null {
  try {
    return Status.parse(JSON.parse(readFileSync(process.env.MAIPAI_KEEPER_STATUS ?? DEFAULT_STATUS, "utf8")));
  } catch {
    return null;
  }
}

export async function syncHomeKeeperIssues(nowSeconds = Math.floor(Date.now() / 1000)): Promise<void> {
  const status = read();
  if (!status) return;
  if (nowSeconds - status.heartbeat > KEEPER_SILENT_AFTER_S) {
    await raiseIssue({ source: "keeper", key: "keeper.silent", severity: "warning", title: "The Home keeper is not running",
      detail: "Nothing is watching whether Home stays up. Restart this computer, or run the installer again.", fix: null });
    return;
  }
  resolveIssue("keeper", "keeper.silent");
  if (status.state === "repaired") {
    await raiseIssue({ source: "keeper", key: "keeper.repaired", severity: "error", title: "Home stopped answering and was restarted",
      detail: status.result === "ok" || status.result === null
        ? `Home stopped answering at ${clock(status.downSince)}. The keeper repaired it and it is back. Nothing was deleted.`
        : `Home stopped answering at ${clock(status.downSince)}. The keeper could not repair it: ${WHY[status.result] ?? WHY.still_down} It is answering again. Nothing was deleted.`, fix: null });
  } else if (status.state === "needs_you") {
    await raiseIssue({ source: "keeper", key: "keeper.needs-you", severity: "error", title: "Home stopped answering and needs you",
      detail: `Home stopped answering at ${clock(status.downSince)}. ${WHY[status.result ?? ""] ?? WHY.still_down} Nothing was deleted. Run the installer again, or read the install log.`, fix: null });
  } else if (status.state === "ok") {
    resolveIssue("keeper", "keeper.repaired");
    resolveIssue("keeper", "keeper.needs-you");
  }
}

export function startHomeKeeperSync(): () => void {
  const tick = () => { void syncHomeKeeperIssues().catch((error: Error) => console.error(`[home-keeper] ${error.message}`)); };
  tick();
  const timer = setInterval(tick, KEEPER_POLL_MS);
  (timer as { unref?: () => void }).unref?.();
  return () => clearInterval(timer);
}
