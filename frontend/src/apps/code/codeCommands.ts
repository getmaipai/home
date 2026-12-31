import { i18n } from "@lingui/core";
import type { CodeSession } from "./codeApi";
import { repoLine } from "./codeTranscript";
import { modeName } from "./codeWords";

export const codeCommandDescriptions = {
  compact: () => i18n._({ id: "Summarize earlier messages to free room", message: "Summarize earlier messages to free room" }),
  todo: () => i18n._({ id: "Show the progress of this work", message: "Show the progress of this work" }),
  status: () => i18n._({ id: "Show mode, model and folder", message: "Show mode, model and folder" }),
};

export function codeStatusLine(session: CodeSession, modelName?: string | null): string {
  return `${modeName(session.mode)} · ${modelName ?? i18n._({ id: "Model not named", message: "Model not named" })} · ${repoLine(session.repo)}`;
}

export function compactFailureLine(): string {
  return i18n._({ id: "The thread could not be compacted. Check the coding engine, then try again.", message: "The thread could not be compacted. Check the coding engine, then try again." });
}
