import { i18n } from "@lingui/core";
import { useCallback, useEffect, useState } from "react";
import { PlainSection } from "./PlainSection";
import { getIcon } from "@maipai/ui/src/icons";

const DownloadIcon = getIcon("download");
const ArchiveIcon = getIcon("archive");
const RestoreIcon = getIcon("rotate-ccw");
import { EmptyState } from "@maipai/ui/src/primitives/EmptyState";
import { Progress } from "@maipai/ui/src/primitives/Progress";
import { Button } from "@maipai/ui/src/ui/button";
import { api, type BackupInfo, type PendingRestore, type Roster } from "@/lib/api";
import { formatBytes } from "@maipai/ui/src/format";
import { errorLine } from "@/lib/hubReachability";
import { formatDateTime, formatRelativeLong } from "@/lib/format";
import { StatusCard } from "@maipai/ui/src/elements/status-card";

interface BackupsSectionProps {
  person: Roster;
  /** False where the page's own header already says "Backups" (the Backups page); the Storage page keeps the heading. */
  headed?: boolean;
}

export const EMERGENCY_KIT_SAVED_KEY = "backups.emergency_kit_saved_at";
const emergencyKitError = () => i18n._({ id: "Home couldn't make your backup key. Press Download again. If it fails again, Home will show a fix under Home settings, Repairs.", message: "Home couldn't make your backup key. Press Download again. If it fails again, Home will show a fix under Home settings, Repairs." });

function EmergencyBackupKeyRow() {
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.settingsValues("household").then((values) => {
      const value = values.find((entry) => entry.key === EMERGENCY_KIT_SAVED_KEY)?.value;
      setSavedAt(typeof value === "string" ? value : null);
    }).catch(() => setSavedAt(null));
  }, []);

  async function saveFact(): Promise<void> {
    const date = new Date().toISOString();
    await api.setSetting("household", EMERGENCY_KIT_SAVED_KEY, date);
    setSavedAt(date);
  }

  function kitContents(kit: Awaited<ReturnType<typeof api.emergencyKit>>): string {
    return i18n._({ id: "MaiPai Home emergency backup key\n\nHub: {hubName}\nHub ID: {hubId}\nBackup key: {backupKey}\n", message: "MaiPai Home emergency backup key\n\nHub: {hubName}\nHub ID: {hubId}\nBackup key: {backupKey}\n", values: { hubName: kit.hubName, hubId: kit.hubInstanceId, backupKey: kit.backupKeyHex } });
  }

  async function download(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      const kit = await api.emergencyKit();
      const url = URL.createObjectURL(new Blob([kitContents(kit)], { type: "text/plain;charset=utf-8" }));
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = "maipai-home-emergency-backup-key.txt";
      anchor.click();
      URL.revokeObjectURL(url);
      await saveFact();
    } catch {
      setError(emergencyKitError());
    } finally {
      setBusy(false);
    }
  }

  async function print(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      const kit = await api.emergencyKit();
      const printWindow = window.open("", "_blank");
      if (!printWindow) throw new Error("Printing is unavailable"); // i18n: dev
      const escaped = kitContents(kit).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
      printWindow.document.write(`<pre>${escaped}</pre>`);
      printWindow.document.close();
      printWindow.focus();
      printWindow.print();
      await saveFact();
    } catch {
      setError(emergencyKitError());
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <p className="text-base font-medium">{i18n._({ id: "Save your backup key", message: "Save your backup key" })}</p>
      {savedAt ? (
        <p className="text-base text-muted-foreground">{i18n._({ id: "Saved on {whenText}", message: "Saved on {whenText}", values: { whenText: whenText(savedAt) } })}</p>
      ) : (
        <p className="text-base text-muted-foreground">{i18n._({ id: "If this computer breaks, this file brings your Home back on a new one. Keep it somewhere other than this computer.", message: "If this computer breaks, this file brings your Home back on a new one. Keep it somewhere other than this computer." })}</p>
      )}
      {error ? <StatusCard kind="problem" title={i18n._({ id: "That did not work", message: "That did not work" })} line={error} /> : null}
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" onClick={download} disabled={busy}><DownloadIcon aria-hidden />{i18n._({ id: "Download", message: "Download" })}</Button>
        <Button variant="secondary" onClick={print} disabled={busy}>{i18n._({ id: "Print", message: "Print" })}</Button>
      </div>
    </div>
  );
}

function whenText(iso: string): string {
  return formatDateTime(iso);
}

// 2.5's backup mechanism, with restore (2026-09-05). Restore is staged,
// not applied live: the hub holds an open handle to the database being
// replaced, so the swap happens at the next start
// (backend/src/lib/restoreStaging.ts explains the reasoning). That shapes
// this UI as much as the backend - what a parent is told here has to
// match what actually happens, which is "this will take effect when you
// restart MaiPai Home", not "restoring…".
//
// The confirmation is a real step, not a bare button, and not a browser
// confirm(): a native dialog blocks the page, cannot be styled to say
// what is actually about to happen, and cannot be tested. It replaces the
// row with a panel that names the backup by date and says in plain words
// what will be lost.
export function BackupsSection({ person, headed = true }: BackupsSectionProps) {
  const [backups, setBackups] = useState<BackupInfo[] | null>(null);
  const [pending, setPending] = useState<PendingRestore | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [busyFilename, setBusyFilename] = useState<string | null>(null);
  const [check, setCheck] = useState<{ at: string; ok: boolean } | null>(null);

  // Only the household owner may stage or cancel a restore
  // (routes/backups.ts), so only they get those buttons. Reading the
  // pending state is owner-or-admin, and an admin genuinely needs to
  // see it: the household database is about to be replaced at the next
  // start, and someone who can restart the hub should not be the last
  // to know. A code review (2026-09-05) found this hiding the banner
  // from admins on a wrong claim that the route would 403.
  const canRestore = person.role === "owner";
  const canSeePending = person.role === "owner" || person.role === "admin";

  /** A staged restore knows its backup's filename; the date a parent
   * cares about lives on the backup itself. */
  function backupDate(filename: string): string {
    const match = (backups ?? []).find((b) => b.filename === filename);
    return match ? whenText(match.createdAt) : i18n._({ id: "the one you chose", message: "the one you chose" });
  }

  const load = useCallback(() => {
    setError(null);
    api
      .backups()
      .then(setBackups)
      .catch((e: unknown) => setError(errorLine(e, i18n._({ id: "Could not load backups.", message: "Could not load backups." }))));
    if (canSeePending) {
      // The last weekly restore check; any failure to read it just hides the line.
      api
        .restoreCheck()
        .then((r) => setCheck(r?.last && typeof r.last.at === "string" ? { at: r.last.at, ok: r.last.ok === true } : null))
        .catch(() => setCheck(null));
      api
        .pendingRestore()
        .then((r) => setPending(r.pending))
        .catch(() => setPending(null));
    }
  }, [canSeePending]);

  useEffect(load, [load]);

  async function handleRunBackup() {
    setRunning(true);
    setError(null);
    try {
      await api.runBackup();
      load();
    } catch (e) {
      setError(errorLine(e, i18n._({ id: "Could not run a backup.", message: "Could not run a backup." })));
    } finally {
      setRunning(false);
    }
  }

  async function handleRestore(filename: string) {
    setBusyFilename(filename);
    setError(null);
    try {
      const { pending: staged } = await api.stageRestore(filename);
      setPending(staged);
      setConfirming(null);
    } catch (e) {
      // The backend's refusals are written for the person reading them
      // ("that backup was made by a newer version of MaiPai Home"), so
      // they are shown as-is rather than replaced with a generic message.
      setError(errorLine(e, i18n._({ id: "Could not get that backup ready.", message: "Could not get that backup ready." })));
    } finally {
      setBusyFilename(null);
    }
  }

  async function handleCancel() {
    setError(null);
    try {
      await api.cancelRestore();
      setPending(null);
    } catch (e) {
      setError(errorLine(e, i18n._({ id: "Could not cancel the restore.", message: "Could not cancel the restore." })));
    }
  }

  return (
    <PlainSection {...(headed ? { heading: i18n._({ id: "Backups", message: "Backups" }) } : {})}>
      {error ? <StatusCard kind="problem" title={i18n._({ id: "That did not work", message: "That did not work" })} line={error} /> : null}

      {canRestore ? (
        <EmergencyBackupKeyRow />
      ) : null}

      {pending ? (
        <div className="flex flex-col gap-2 rounded-[var(--radius)] border border-primary p-3">
          <p className="text-base font-medium">{i18n._({ id: "Ready to restore", message: "Ready to restore" })}</p>
          <p className="text-base text-muted-foreground">
            {/* The backup's own date, not `stagedAt`. Naming a backup by
                the minute someone pressed the button tells a parent
                nothing about which point in time they are going back to,
                which is the only thing they actually need to know here.
                Caught by looking at the real banner in a browser. */}{i18n._({ id: "The backup from {backupDate} will replace everything in MaiPai Home the next time it starts. Nothing has changed yet. Restart MaiPai Home to finish{value}.", message: "The backup from {backupDate} will replace everything in MaiPai Home the next time it starts. Nothing has changed yet. Restart MaiPai Home to finish{value}.", values: { backupDate: backupDate(pending.filename), value: canRestore ? i18n._({ id: ", or cancel to leave things as they are", message: ", or cancel to leave things as they are" }) : "" } })}</p>
          {/* An admin is told, but only the owner may cancel: staging and
              cancelling are owner-only on the backend (routes/backups.ts),
              while reading the pending state is owner-or-admin because
              someone who can restart the hub should not be the last to
              know the database is about to be replaced. */}
          {canRestore ? (
            <div className="flex">
              <Button variant="secondary" onClick={handleCancel}>
                {i18n._({ id: "Cancel restore", message: "Cancel restore" })}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}

      {canSeePending && check ? (
        <p className="text-body text-muted-foreground">
          {check.ok
            ? i18n._({ id: "Last restore check: {when}, passed", message: "Last restore check: {when}, passed", values: { when: formatRelativeLong(check.at) } })
            : i18n._({ id: "Last restore check: {when}, failed", message: "Last restore check: {when}, failed", values: { when: formatRelativeLong(check.at) } })}
        </p>
      ) : null}

      {backups === null ? (
        <Progress mode="spinner" label={i18n._({ id: "Loading backups", message: "Loading backups" })} />
      ) : backups.length === 0 ? (
        <EmptyState icon="inbox" text={i18n._({ id: "No backups yet.", message: "No backups yet." })} />
      ) : (
        <div className="flex flex-col divide-y divide-[var(--border)]">
          {backups.map((b) =>
            confirming === b.filename ? (
              <div key={b.filename} className="flex flex-col gap-2 py-3">
                <p className="text-base font-medium">{i18n._({ id: "Restore the backup from {whenText}?", message: "Restore the backup from {whenText}?", values: { whenText: whenText(b.createdAt) } })}</p>
                <p className="text-base text-muted-foreground">
                  {i18n._({ id: "Everyone in your household, everything MaiPai remembers, and every conversation will go back to how they were then. Anything added since will be gone. This takes effect the next time MaiPai Home starts.", message: "Everyone in your household, everything MaiPai remembers, and every conversation will go back to how they were then. Anything added since will be gone. This takes effect the next time MaiPai Home starts." })}
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="destructive"
                    onClick={() => handleRestore(b.filename)}
                    disabled={busyFilename === b.filename}
                  >
                    {busyFilename === b.filename ? i18n._({ id: "Getting it ready…", message: "Getting it ready…" }) : i18n._({ id: "Yes, restore this backup", message: "Yes, restore this backup" })}
                  </Button>
                  <Button variant="secondary" onClick={() => setConfirming(null)}>
                    {i18n._({ id: "Keep things as they are", message: "Keep things as they are" })}
                  </Button>
                </div>
              </div>
            ) : (
              <div key={b.filename} className="flex items-center justify-between gap-3 py-2 text-base">
                <span>{whenText(b.createdAt)}</span>
                <div className="flex items-center gap-3">
                  <span className="text-muted-foreground">{formatBytes(b.bytes)}</span>
                  {canRestore && !pending ? (
                    <Button
                      variant="ghost"
                      onClick={() => setConfirming(b.filename)}
                      aria-label={i18n._({ id: "Restore the backup from {when}", message: "Restore the backup from {when}", values: { when: whenText(b.createdAt) } })}
                    >
                      <RestoreIcon aria-hidden />{i18n._({ id: "Restore", message: "Restore" })}
                    </Button>
                  ) : null}
                </div>
              </div>
            ),
          )}
        </div>
      )}

      <div className="flex">
        <Button variant="secondary" onClick={handleRunBackup} disabled={running}>
          <ArchiveIcon aria-hidden />{running ? i18n._({ id: "Backing up…", message: "Backing up…" }) : i18n._({ id: "Back up now", message: "Back up now" })}
        </Button>
      </div>
    </PlainSection>
  );
}
