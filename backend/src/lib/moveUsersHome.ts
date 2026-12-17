// DATA-LOCATION-02d: who uses each of Home's online classes, registered once
// at boot (index.ts). A class listed here moves with the hub up; every other
// class still stops the hub (lib/moveControl.ts). Left out on purpose:
// - `cache`: knowledge.db stays open for the whole run and many modules keep
//   their own copy of the folder, so pausing them all is not possible yet;
// - `runtime`: it holds the running engines' pids, which the orphan sweep
//   must never lose track of while the hub is up.
// Reads of a class folder follow the switch through lib/paths.ts's live
// bindings; writes into a paused class answer "moving" (lib/classFolders.ts).
import { notInArray } from "drizzle-orm";
import { db } from "@/db";
import { modelDownloadJobs } from "@/db/schema";
import { backupInProgress } from "@/lib/backup";
import { ensureFocalCropAsset } from "@/lib/visionFocalAsset";
import { KIWIX_SIDECAR_ID, referenceLibraryDir, startKiwixSidecar } from "@/lib/kiwixSidecar";
import { pauseLogFiles, resumeLogFiles } from "@/lib/log";
import { registerClassUsers } from "@/lib/moveUsers";
import { downloadReferenceAgain, followReferenceFolder, referenceJobsActive, referenceSelection } from "@/lib/referencePresetEngine";
import { getSidecar, stopSidecar } from "@/lib/sidecars";
import { ensureSileroVadAsset } from "@/lib/sttAssets";
import { areWakewordAssetsInstalled, ensureWakewordAssets } from "@/lib/wakewordAssets";
import { runListSync } from "@/lib/blocklists/listSync";

const nothing = () => {};

function downloadsRunning(): string[] {
  const running = db.select({ id: modelDownloadJobs.modelId }).from(modelDownloadJobs).where(notInArray(modelDownloadJobs.status, ["ready", "failed"])).all();
  return running.length > 0 ? ["A model download is running. Wait until it finishes, then move."] : [];
}

/** kiwix-serve reads both the sidecar binaries and the reference archives:
 * a move of either stops it and starts it again on the new folder. */
function kiwixUsers() {
  let wasRunning = false;
  return {
    pause: async () => {
      wasRunning = getSidecar(KIWIX_SIDECAR_ID)?.status === "running";
      if (wasRunning) await stopSidecar(KIWIX_SIDECAR_ID);
    },
    resume: async () => {
      if (wasRunning) await startKiwixSidecar();
    },
  };
}

export function registerHomeMoveUsers(): void {
  // Home runs no chat engine of its own (the Stack does); its models and
  // engines folders hold pinned downloads that are read when needed.
  registerClassUsers("models", { pause: nothing, resume: nothing, busy: downloadsRunning });
  registerClassUsers("engines", { pause: nothing, resume: nothing, busy: downloadsRunning });

  const sidecarKiwix = kiwixUsers();
  registerClassUsers("sidecars", {
    ...sidecarKiwix,
    // startKiwixSidecar installs the pinned build before it starts.
    refetch: async () => {
      await startKiwixSidecar();
    },
  });

  const referenceKiwix = kiwixUsers();
  let saved: ReturnType<typeof referenceSelection> = { selection: [], location: undefined };
  let oldFolder = "";
  registerClassUsers("reference", {
    pause: async () => {
      oldFolder = referenceLibraryDir();
      saved = referenceSelection();
      await referenceKiwix.pause();
    },
    resume: async () => {
      followReferenceFolder(oldFolder);
      await referenceKiwix.resume();
    },
    refetch: () => downloadReferenceAgain(saved.selection),
    busy: () => (referenceJobsActive() ? ["Reference books are downloading. Wait until they finish, or pause them, then move."] : []),
  });

  let wakewordWanted = false;
  registerClassUsers("wakeword-models", {
    pause: () => {
      wakewordWanted = areWakewordAssetsInstalled();
    },
    resume: nothing,
    refetch: async () => {
      if (wakewordWanted) await ensureWakewordAssets();
    },
  });
  registerClassUsers("stt-models", { pause: nothing, resume: nothing, refetch: () => ensureSileroVadAsset() });
  registerClassUsers("vision-models", {
    pause: nothing,
    resume: nothing,
    refetch: async () => {
      if (process.env.MAIPAI_FOCAL_DOWNLOAD !== "0") await ensureFocalCropAsset();
    },
  });
  // Until every list a profile uses has loaded again, a child's and a teen's
  // web search stays off (lib/blocklists/listStore.ts): the safe side.
  registerClassUsers("block-lists", {
    pause: nothing,
    resume: nothing,
    refetch: async () => {
      await runListSync();
    },
  });
  registerClassUsers("tts-models", { pause: nothing, resume: nothing });
  registerClassUsers("logs", { pause: pauseLogFiles, resume: resumeLogFiles });
  registerClassUsers("labels", { pause: nothing, resume: nothing });
  registerClassUsers("backups", {
    pause: nothing,
    resume: nothing,
    busy: () => (backupInProgress() ? ["A backup is running. Wait until it finishes, then move."] : []),
  });
  // A device's push while its folder moves is answered "try again later"
  // (lib/classFolders.ts refuses the write), and the device retries.
  registerClassUsers("received-backups", { pause: nothing, resume: nothing });
  registerClassUsers("previews", { pause: nothing, resume: nothing });
  registerClassUsers("favicons", { pause: nothing, resume: nothing });
  registerClassUsers("answer-images", { pause: nothing, resume: nothing });
}
