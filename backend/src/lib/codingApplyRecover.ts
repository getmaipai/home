// Startup recovery for "Apply to folder": a run that stopped between the journal and the last write leaves pieces behind, so boot walks every session's apply
// directory under the coding workspaces root (the layout codingWorkspace in lib/codingShare.ts defines) and runs recoverApply from lib/codingApply.ts on each.
import { promises as fs } from "node:fs";
import path from "node:path";
import { recoverApply } from "@/lib/codingApply";
import { codingWorkspaceRoot } from "@/lib/codingShare";

/** Runs recoverApply on every `apply` directory under the coding workspaces root. A missing root means nothing ran yet, so it is ignored. */
export async function recoverAllApplies(): Promise<void> {
  const root = codingWorkspaceRoot();
  const personDirs = await fs.readdir(root).catch(() => null);
  if (personDirs === null) return;
  for (const personDir of personDirs) {
    const sessionDirs = await fs.readdir(path.join(root, personDir)).catch(() => [] as string[]);
    for (const sessionDir of sessionDirs) {
      await recoverApply(path.join(root, personDir, sessionDir, "apply")).catch(() => "none" as const);
    }
  }
}