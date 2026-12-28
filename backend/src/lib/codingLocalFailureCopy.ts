// R10: plain sentences (what went wrong, then what to do) for the local coder's own failure codes, and the detector for a full work folder. They reach the person through
// the one failure-copy map (lib/codingFailureCopy.ts, which asks `localFailureLine` for any code it does not know). No raw model names, no resource words.

// These sentences sit on the session's failure card, which has a Retry button, so they say "tap Retry". The stopped row in the thread is worded by the app
// (frontend/src/apps/code/codeTranscript.ts `stopWords`, which says "send your message again"). The two mean the same thing for one code; keep them in step.
export const LOCAL_FAILURE_COPY = {
  agent_idle: "The coding agent stopped answering, so Home ended this step. Tap Retry to try again, or stop the session.",
  folder_full: "The session's work folder is full, so the agent could not save its work. Free up room on this computer or delete files from the session, then tap Retry.",
  agent_version: "The coding agent is not the version Home expects, so nothing ran. Ask an admin to update the engine in Settings, then tap Retry.",
  leftover_run: "An earlier run on this session may still be going, and Home could not end it yet. Wait a minute, then tap Retry. If it keeps happening, ask an admin to check the engine in Settings.",
} as const;
export type LocalFailureCode = keyof typeof LOCAL_FAILURE_COPY;

export function localFailureLine(code: string): string | null {
  return Object.prototype.hasOwnProperty.call(LOCAL_FAILURE_COPY, code) ? LOCAL_FAILURE_COPY[code as LocalFailureCode] : null;
}

/** The line to show when the engine reports the agent's version and it is not the pinned one. Versions are plain numbers, never a model name. */
export function agentVersionLine(found: string, pinned: string): string {
  return `The coding agent in the sandbox is version ${found} and Home expects ${pinned}, so nothing ran. Ask an admin to update the engine in Settings, then tap Retry.`;
}

const FULL = /ENOSPC|No space left on device|Disk quota exceeded|EDQUOT/i;
export const fullFolderInText = (text: string): boolean => FULL.test(text);
/** One line of Pi's JSON output: only a failed tool result counts, so a file or log that merely mentions the words does not end a turn. */
export function fullFolderInLine(line: string): boolean {
  if (!/"isError"\s*:\s*true/.test(line) || !FULL.test(line)) return false;
  try { // the failed tool's own result text, not its arguments (a command that greps for the words is not a full folder)
    const raw = JSON.parse(line) as { type?: string; result?: { content?: Array<{ text?: unknown }> } | string; isError?: boolean };
    if (raw.type !== "tool_execution_end" || raw.isError !== true) return false;
    const text = typeof raw.result === "string" ? raw.result : (raw.result?.content ?? []).map((c) => (typeof c.text === "string" ? c.text : "")).join("\n");
    return FULL.test(text);
  } catch { return false; }
}
/** The error the turn worker reads (`reason` only, rule 6a). */
export function fullFolderError(): Error { return Object.assign(new Error("folder_full"), { reason: "folder_full" }); }
