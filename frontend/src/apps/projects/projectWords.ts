// The plain words the Projects screens use for counts and session states, in one place.
import { i18n } from "@lingui/core";
import type { CodeState } from "@/apps/code/codeApi";

export const worktreesLine = (count: number): string => i18n._({ id: "{count, plural, one {# worktree} other {# worktrees}}", message: "{count, plural, one {# worktree} other {# worktrees}}", values: { count } });
export const sessionsLine = (count: number): string => i18n._({ id: "{count, plural, one {# session} other {# sessions}}", message: "{count, plural, one {# session} other {# sessions}}", values: { count } });
export const projectsLine = (count: number): string => i18n._({ id: "{count, plural, one {# project} other {# projects}}", message: "{count, plural, one {# project} other {# projects}}", values: { count } });

export function stateWords(state: CodeState): string {
  switch (state) {
    case "needs_you": return i18n._({ id: "Needs you", message: "Needs you" });
    case "working": case "starting": case "queued": return i18n._({ id: "Working", message: "Working" });
    case "failed": return i18n._({ id: "Failed", message: "Failed" });
    case "blocked": return i18n._({ id: "Blocked", message: "Blocked" });
    case "paused": return i18n._({ id: "Paused", message: "Paused" });
    case "done": return i18n._({ id: "Done", message: "Done" });
    default: return i18n._({ id: "Idle", message: "Idle" });
  }
}
export const stateTone = (state: CodeState): "warning" | "success" | undefined => state === "needs_you" ? "warning" : state === "working" ? "success" : undefined;
