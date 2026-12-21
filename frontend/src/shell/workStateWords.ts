// The plain words a person reads for a piece of background work's state. One place, so the companion panel and every other surface cannot drift.
import { i18n } from "@lingui/core";

/** Reads one work state as plain words. An unknown state falls back to its own name, spaced and capitalized. */
export function workStateWords(state: string): string {
  switch (state) {
    case "queued": return i18n._({ id: "Queued", message: "Queued" });
    case "starting": return i18n._({ id: "Starting", message: "Starting" });
    case "working": return i18n._({ id: "Working", message: "Working" });
    case "running": return i18n._({ id: "Running", message: "Running" });
    case "making": return i18n._({ id: "Making", message: "Making" });
    case "needs_you": return i18n._({ id: "Needs you", message: "Needs you" });
    case "attention": return i18n._({ id: "Needs you", message: "Needs you" });
    case "waiting": return i18n._({ id: "Waiting for you", message: "Waiting for you" });
    case "idle": return i18n._({ id: "Idle", message: "Idle" });
    case "paused": return i18n._({ id: "Paused", message: "Paused" });
    case "done": return i18n._({ id: "Done", message: "Done" });
    case "finished": return i18n._({ id: "Finished", message: "Finished" });
    case "ready": return i18n._({ id: "Ready", message: "Ready" });
    case "failed": return i18n._({ id: "Failed", message: "Failed" });
    case "archived": return i18n._({ id: "Archived", message: "Archived" });
    case "cancelled": return i18n._({ id: "Cancelled", message: "Cancelled" });
    case "stopped": return i18n._({ id: "Stopped", message: "Stopped" });
    case "scheduled": return i18n._({ id: "Scheduled", message: "Scheduled" });
    case "active": return i18n._({ id: "Active", message: "Active" });
    case "fired": return i18n._({ id: "Fired", message: "Fired" });
    case "watching": return i18n._({ id: "Watching", message: "Watching" });
    case "confirming": return i18n._({ id: "Confirming", message: "Confirming" });
    default: {
      const spaced = state.split("_").join(" ");
      const label = spaced.charAt(0).toUpperCase() + spaced.slice(1);
      return i18n._({ id: label, message: label });
    }
  }
}