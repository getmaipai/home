import type { StatusFooterProps } from "@maipai/ui/src/elements/status-footer";
import type { CodeContext, CodeView } from "@/apps/code/codeApi";
import { modeName } from "@/apps/code/codeWords";
import { workerWords } from "@/apps/code/codeThreadParts";

export type WorkspaceFooterFacts = Pick<StatusFooterProps, "permissionMode" | "filesChanged" | "model" | "contextPercent" | "repo" | "branch">;

/** The status footer's facts, read from the session view and the context measure the pane already loads. A fact nothing measured is left out, never invented. */
export function workspaceFooterFacts(view: Pick<CodeView, "session" | "runs_on">, context: CodeContext | undefined): WorkspaceFooterFacts {
  const { session } = view;
  const percent = context && context.window_tokens ? Math.round((context.used_tokens / context.window_tokens) * 100) : undefined;
  const repo = session.repo.kind === "none" ? undefined : session.repo.full_name ?? session.repo.path?.replace(/^projects\//, "");
  return {
    permissionMode: modeName(session.mode),
    filesChanged: session.changes.files,
    // The worker as a person says it (Local coder, Claude Code, Codex), never the raw model id.
    model: workerWords(session.agent_kind),
    contextPercent: percent,
    repo,
    branch: view.runs_on?.branch ?? (session.repo.kind === "none" ? undefined : session.repo.work_branch),
  };
}
