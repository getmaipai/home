import { beforeEach, describe, expect, test } from "bun:test";
import { resetDb } from "./reset-db";
import { setSmbTarget, removeSmbTarget } from "@/lib/backupTargets";
import { backupHealth } from "@/db/schema";
import { db } from "@/db";
import { listIssues } from "@/lib/issues";
import { evaluateBackupFreshness } from "@/lib/backupFreshness";
import { ensureSetupState, replaceSetupStep } from "@/lib/setupState";

const now = new Date("2026-12-20T12:00:00.000Z");
const nextStep = "Set up a backup to another computer or drive in Settings, System, Storage and backups.";
beforeEach(() => { resetDb(); removeSmbTarget(); });
function finishSetup() { ensureSetupState(); replaceSetupStep("done", { status: "done", completed_at: now.toISOString() }); }
function setSuccess(hours: number) {
  const path = "/tmp";
  setSmbTarget(path, true);
  db.insert(backupHealth).values({ id: "smb", consecutiveFailures: 0, lastFailureAt: null, lastFailureMessage: null, lastSuccessAt: new Date(now.getTime() - hours * 3600000).toISOString() }).onConflictDoUpdate({ target: backupHealth.id, set: { lastSuccessAt: new Date(now.getTime() - hours * 3600000).toISOString() } }).run();
}

describe("evaluateBackupFreshness", () => {
  test("none raises one plain warning", async () => {
    finishSetup(); await evaluateBackupFreshness(now);
    expect(listIssues().filter((i) => i.key === "freshness")).toMatchObject([{ title: "Your backups are only on this computer", detail: `If this computer is lost, your people, chats and memories are lost too. ${nextStep}` }]);
  });
  test("stale says how many hours", async () => {
    finishSetup(); setSuccess(41); await evaluateBackupFreshness(now);
    expect(listIssues().find((i) => i.key === "freshness")?.title).toBe("Your newest backup on another computer is 41 hours old");
  });
  test("ok resolves a stale item", async () => {
    finishSetup(); setSuccess(37); await evaluateBackupFreshness(now); setSuccess(2); await evaluateBackupFreshness(now);
    expect(listIssues().find((i) => i.key === "freshness")?.resolved_at).not.toBeNull();
  });
  test("repeat calls keep one item", async () => {
    finishSetup(); await evaluateBackupFreshness(now); await evaluateBackupFreshness(now);
    expect(listIssues().filter((i) => i.key === "freshness")).toHaveLength(1);
  });
  test("does nothing until setup is finished", async () => {
    await evaluateBackupFreshness(now); expect(listIssues().filter((i) => i.key === "freshness")).toHaveLength(0);
  });
});
