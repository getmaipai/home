// CODE-APP-01: what the session view's tabs show, read from the transcript the hub already sends (no second source). Pure, so it is tested alone.
import { i18n } from "@lingui/core";
import type { FileTreeNode } from "@maipai/ui/src/elements/file-tree";
import type { DiffLine } from "@maipai/ui/src/elements/code-diff";
import type { CodeMessage, CodePart, CodeSession, CodeState } from "./codeApi";

export interface CommandRun { key: string; command: string; status: "running" | "done" | "failed"; exitCode: number; lines: string[]; truncated: boolean }

const CUT = "[earlier output cut]";
/** A command's stored output as terminal lines. */
export function outputLines(output: string | undefined): { lines: string[]; truncated: boolean } {
  if (!output) return { lines: [], truncated: false };
  const truncated = output.startsWith(CUT);
  return { lines: (truncated ? output.slice(CUT.length) : output).replace(/\n$/, "").split("\n").filter((l, i) => !(i === 0 && truncated && l === "")), truncated };
}

export interface SessionActivity {
  commands: CommandRun[];
  /** Files the agent wrote, newest write last, each once. */
  files: string[];
}

export function activityOf(messages: readonly CodeMessage[]): SessionActivity {
  const commands: CommandRun[] = [];
  const files: string[] = [];
  for (const message of messages) {
    message.parts.forEach((part, index) => {
      if (part.type === "tool" && part.tool === "command") commands.push({ key: `${message.id}:${index}`, command: part.summary, status: part.status, exitCode: part.exit_code ?? (part.status === "failed" ? 1 : 0), ...outputLines(part.output) });
      if (part.type === "tool" && part.tool === "file_write") { const at = files.indexOf(part.summary); if (at >= 0) files.splice(at, 1); files.push(part.summary); }
    });
  }
  return { commands, files };
}

/** The Files tab's rows: folders then files, from the paths the agent wrote. */
export function fileTreeOf(paths: readonly string[]): FileTreeNode[] {
  const nodes: FileTreeNode[] = [];
  const seen = new Set<string>();
  for (const path of [...paths].sort()) {
    const parts = path.split("/").filter(Boolean);
    parts.forEach((name, depth) => {
      const at = parts.slice(0, depth + 1).join("/");
      if (seen.has(at)) return;
      seen.add(at);
      nodes.push({ path: at, name, depth, kind: depth === parts.length - 1 ? "file" : "folder" });
    });
  }
  return nodes;
}

export const stateWord = (state: CodeState): string => ({
  queued: i18n._({ id: "Waiting its turn", message: "Waiting its turn" }),
  starting: i18n._({ id: "Starting", message: "Starting" }),
  working: i18n._({ id: "Working", message: "Working" }),
  needs_you: i18n._({ id: "Needs you", message: "Needs you" }),
  idle: i18n._({ id: "Ready", message: "Ready" }),
  paused: i18n._({ id: "Paused", message: "Paused" }),
  done: i18n._({ id: "Done", message: "Done" }),
  failed: i18n._({ id: "The agent stopped", message: "The agent stopped" }),
  blocked: i18n._({ id: "Blocked", message: "Blocked" }),
  archived: i18n._({ id: "Archived", message: "Archived" }),
})[state];

/** A session the agent is on right now (poll fast) or waits on you. */
export const isBusy = (state: CodeState): boolean => state === "queued" || state === "starting" || state === "working" || state === "needs_you";

/** What a held request asks, in the words a person reads (the four actions only the person starts, design section 8). */
/** PC-GRANTS-01: where an action on a paired computer would happen: the computer, the level and the folder. */
export function computerWords(where: { computer: string; level: string; folder: string }): string {
  const level = where.level === "machine" ? i18n._({ id: "Whole machine", message: "Whole machine" }) : where.level === "look" ? i18n._({ id: "Look only", message: "Look only" }) : i18n._({ id: "Chosen folders", message: "Chosen folders" });
  return [where.computer, level, where.folder].filter(Boolean).join(" · ");
}

export function approvalWords(effect: string, startHelper?: string): { title: string; subtitle: string } {
  // Starting an outside helper is not running a command: its card says who would be started and that the brief leaves the home.
  if (startHelper) return {
    title: i18n._({ id: "Start a {name} helper?", message: "Start a {name} helper?", values: { name: startHelper === "codex" ? "Codex" : startHelper === "claude-code" ? "Claude Code" : "Claude API" } }),
    subtitle: i18n._({ id: "Read the whole brief. It is sent to your own account outside this home.", message: "Read the whole brief. It is sent to your own account outside this home." }),
  };
  switch (effect) {
    case "push": return { title: i18n._({ id: "Push this branch?", message: "Push this branch?" }), subtitle: i18n._({ id: "The agent wants to send its work to your git host.", message: "The agent wants to send its work to your git host." }) };
    case "pull_request": return { title: i18n._({ id: "Open a pull request?", message: "Open a pull request?" }), subtitle: i18n._({ id: "The agent wants to open a pull request for its branch.", message: "The agent wants to open a pull request for its branch." }) };
    case "host_new": return { title: i18n._({ id: "Reach a new website?", message: "Reach a new website?" }), subtitle: i18n._({ id: "The agent wants to open a connection to a site it has not used in this session.", message: "The agent wants to open a connection to a site it has not used in this session." }) };
    case "delete_session": return { title: i18n._({ id: "Delete this session?", message: "Delete this session?" }), subtitle: i18n._({ id: "The agent wants to delete this session.", message: "The agent wants to delete this session." }) };
    case "command": return { title: i18n._({ id: "The agent wants to run a command", message: "The agent wants to run a command" }), subtitle: i18n._({ id: "It runs in its folder.", message: "It runs in its folder." }) };
    case "file_write": return { title: i18n._({ id: "Change a file?", message: "Change a file?" }), subtitle: i18n._({ id: "The agent wants to write to a file in its folder.", message: "The agent wants to write to a file in its folder." }) };
    default: return { title: i18n._({ id: "The agent is asking first", message: "The agent is asking first" }), subtitle: i18n._({ id: "It will wait until you answer.", message: "It will wait until you answer." }) };
  }
}

export const tierWord = (tier: string): string => tier === "max" ? i18n._({ id: "Max", message: "Max" }) : tier === "boost" ? i18n._({ id: "Boost", message: "Boost" }) : i18n._({ id: "Standard", message: "Standard" });

export type { CodePart };

/** A unified diff split per file into the kit diff's lines (hunk headers become the line numbers, not rows). */
export function parseDiff(diff: string): Record<string, DiffLine[]> {
  const files: Record<string, DiffLine[]> = {};
  let current: DiffLine[] | null = null; let oldAt = 0; let newAt = 0; let inHunk = false;
  for (const row of diff.split("\n")) {
    const head = /^diff --git a\/.* b\/(.*)$/.exec(row);
    if (head) { current = files[head[1]!] = []; inHunk = false; continue; }
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(row);
    if (hunk) { oldAt = Number(hunk[1]); newAt = Number(hunk[2]); inHunk = true; continue; }
    if (!current || !inHunk) continue;
    if (row.startsWith("+")) current.push({ kind: "added", text: row.slice(1), line: newAt++ });
    else if (row.startsWith("-")) current.push({ kind: "removed", text: row.slice(1), line: oldAt++ });
    else if (row.startsWith(" ")) { current.push({ kind: "context", text: row.slice(1), line: newAt }); oldAt++; newAt++; }
  }
  return files;
}

const LANGS: Record<string, string> = { ts: "typescript", tsx: "tsx", js: "javascript", jsx: "jsx", json: "json", py: "python", md: "markdown", css: "css", html: "html", sh: "bash", rs: "rust", go: "go", yml: "yaml", yaml: "yaml" };
export const languageOf = (path: string): string => LANGS[path.split(".").pop()?.toLowerCase() ?? ""] ?? "text";

/** What runs since the person's latest message, counted over the parts still running. Null when nothing runs. */
export function runningWords(messages: readonly CodeMessage[]): string | null {
  const lastUser = messages.map((m) => m.role).lastIndexOf("user");
  let commands = 0; let files = 0;
  for (const message of messages.slice(lastUser + 1)) {
    for (const part of message.parts) {
      if (part.type !== "tool" || part.status !== "running") continue;
      if (part.tool === "command") commands += 1;
      if (part.tool === "file_write") files += 1;
    }
  }
  const phrases: string[] = [];
  if (commands === 1) phrases.push(i18n._({ id: "Running a command", message: "Running a command" }));
  else if (commands > 1) phrases.push(i18n._({ id: "Running {n} commands", message: "Running {n} commands", values: { n: commands } }));
  if (files === 1) phrases.push(i18n._({ id: "Writing a file", message: "Writing a file" }));
  else if (files > 1) phrases.push(i18n._({ id: "Writing {n} files", message: "Writing {n} files", values: { n: files } }));
  if (phrases.length === 0) return null;
  if (phrases.length === 1) return phrases[0]!;
  const second = phrases[1]!;
  return `${phrases[0]}, ${second.charAt(0).toLowerCase()}${second.slice(1)}`;
}

/** What the agent is doing right now, in plain words, for the live line under the transcript. */
export function stageOf(state: CodeState, waitingLine: string | null | undefined, messages: readonly CodeMessage[]): string {
  if (state === "queued") return waitingLine ?? i18n._({ id: "Waiting in line", message: "Waiting in line" });
  if (state === "starting") return i18n._({ id: "Starting the sandbox", message: "Starting the sandbox" });
  if (state === "needs_you") return i18n._({ id: "Waiting for your answer", message: "Waiting for your answer" });
  const running = runningWords(messages);
  if (running) return running;
  // Only what the agent has done since the person's latest message counts.
  const lastUser = messages.map((m) => m.role).lastIndexOf("user");
  const last = [...messages.slice(lastUser + 1)].reverse().find((m) => m.role === "agent");
  const part = last?.parts[last.parts.length - 1];
  if (part?.type === "tool" && part.tool === "command") return i18n._({ id: "Running a command", message: "Running a command" });
  if (part?.type === "tool" && part.tool === "file_write") return i18n._({ id: "Writing a file", message: "Writing a file" });
  if (part?.type === "tool" && part.tool === "read") return i18n._({ id: "Reading the code", message: "Reading the code" });
  if (part?.type === "text") return i18n._({ id: "Writing the answer", message: "Writing the answer" });
  // Nothing from the agent yet: the workspace is ready and the model has not said a word.
  if (!last || !part) return i18n._({ id: "Waiting for the model's first words", message: "Waiting for the model's first words" });
  return i18n._({ id: "Thinking", message: "Thinking" });
}

/** "12 s" or "1 min 05 s". */
export function elapsedWords(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, "0")} s`;
}

/** The header's second line: a session with no repository says so plainly; one with a repository names it and its branch. No ids. */
export function repoLine(repo: { kind: string; full_name?: string; work_branch: string; path?: string }): string {
  if (repo.kind === "none") return i18n._({ id: "Scratch folder", message: "Scratch folder" });
  if (repo.kind === "hub_folder") {
    // H3: name the folder itself, without the projects/ prefix the hub stores.
    const rel = repo.path ? repo.path.replace(/^projects\//, "") : "";
    return rel ? i18n._({ id: "Folder {path}", message: "Folder {path}", values: { path: rel } }) : i18n._({ id: "Home folder", message: "Home folder" });
  }
  return `${repo.full_name ?? i18n._({ id: "Repository", message: "Repository" })} · ${repo.work_branch}`;
}

/** W1-E/W1-F: Resume is offered when the session is idle and the newest agent message ends on a stop. */
export function canResume(state: CodeState, messages: readonly CodeMessage[]): boolean {
  if (state !== "idle") return false;
  const last = [...messages].reverse().find((m) => m.role === "agent");
  const part = last?.parts[last.parts.length - 1];
  return part?.type === "stopped";
}

/** Where the Changes link goes: the tab, opened at one file when given. */
export function changesTabTarget(path: string | null): { tab: "changes"; path: string | null } {
  return { tab: "changes", path };
}

/** A checkpoint row: says how many files it saved only when it saved some. */
export function checkpointLine(label: string, files: number): string {
  if (files <= 0) return label;
  return files === 1 ? i18n._({ id: "{label}: 1 file saved", message: "{label}: 1 file saved", values: { label } }) : i18n._({ id: "{label}: {files} files saved", message: "{label}: {files} files saved", values: { label, files } });
}

/** The stopped row in the thread. The session's failure card (which has a Retry button, so says "tap Retry") is worded in backend/src/lib/codingFailureCopy.ts and codingLocalFailureCopy.ts; for one code the two sentences mean the same thing, so change them together.
 * Why a turn stopped, in plain words with the next step. `code` is the reason code the hub kept (never error text); `reason` is the part's own kind. */
export function stopWords(reason: "user" | "wall_clock" | "error" | "denied", code?: string): string {
  if (reason === "user") return i18n._({ id: "You stopped this. Nothing more is running. Press Resume to carry on, or send a message.", message: "You stopped this. Nothing more is running. Press Resume to carry on, or send a message." });
  if (reason === "denied") return i18n._({ id: "Stopped because you said no. Send a message to carry on another way.", message: "Stopped because you said no. Send a message to carry on another way." });
  if (reason === "wall_clock") return i18n._({ id: "This step used up its time. Send a message to carry on, or break the task into smaller parts.", message: "This step used up its time. Send a message to carry on, or break the task into smaller parts." });
  const c = (code ?? "").toLowerCase();
  if (c === "restarted") return i18n._({ id: "Home restarted while this was running. Press Resume to carry on.", message: "Home restarted while this was running. Press Resume to carry on." });
  // The local coder's own codes (backend lib/codingLocalFailureCopy.ts), matched exactly and before the looser checks below ("folder_full" contains "old").
  if (c === "agent_idle") return i18n._({ id: "The coding agent stopped answering, so Home ended this step. Send your message again, or stop the session.", message: "The coding agent stopped answering, so Home ended this step. Send your message again, or stop the session." });
  if (c === "quiet_stop") return i18n._({ id: "The agent went quiet for too long, so Home stopped it. Nothing is running. Send a message to carry on.", message: "The agent went quiet for too long, so Home stopped it. Nothing is running. Send a message to carry on." });
  if (c === "session_max_time") return i18n._({ id: "This session reached its time limit, so its agent was stopped. Your files are kept. Send your message again to start it, or ask an admin to raise the limit in Settings, AI and media, Coding.", message: "This session reached its time limit, so its agent was stopped. Your files are kept. Send your message again to start it, or ask an admin to raise the limit in Settings, AI and media, Coding." });
  if (c === "session_idle_stop") return i18n._({ id: "This session sat unused for a while, so its agent was stopped. Your files are kept. Send your message again to start it.", message: "This session sat unused for a while, so its agent was stopped. Your files are kept. Send your message again to start it." });
  if (c === "folder_full") return i18n._({ id: "The session's work folder is full, so the agent could not save its work. Free up room on this computer or delete files from the session, then send your message again.", message: "The session's work folder is full, so the agent could not save its work. Free up room on this computer or delete files from the session, then send your message again." });
  if (c === "agent_version") return i18n._({ id: "The coding agent is not the version Home expects, so nothing ran. Ask an admin to update the engine in Settings, then send your message again.", message: "The coding agent is not the version Home expects, so nothing ran. Ask an admin to update the engine in Settings, then send your message again." });
  if (c === "leftover_run") return i18n._({ id: "An earlier run on this session may still be going, and Home could not end it yet. Wait a minute, then send your message again. If it keeps happening, ask an admin to check the engine in Settings.", message: "An earlier run on this session may still be going, and Home could not end it yet. Wait a minute, then send your message again. If it keeps happening, ask an admin to check the engine in Settings." });
  if (c === "feature_missing" || c.includes("old")) return i18n._({ id: "The coding engine is too old for this. Ask an admin to update it in Settings, then send your message again.", message: "The coding engine is too old for this. Ask an admin to update it in Settings, then send your message again." });
  if (c === "lock_not_ready" || c.includes("sandbox")) return i18n._({ id: "The sandbox is not ready yet. Wait a minute, then send your message again.", message: "The sandbox is not ready yet. Wait a minute, then send your message again." });
  if (c === "gateway_port_in_use") return i18n._({ id: "Another program is using the port the coding gateway needs (3100 unless changed). Ask an admin to close it or change the gateway port in Settings, AI and media, Coding, then send your message again.", message: "Another program is using the port the coding gateway needs (3100 unless changed). Ask an admin to close it or change the gateway port in Settings, AI and media, Coding, then send your message again." });
  if (c === "gateway_unreachable") return i18n._({ id: "The sandbox could not reach the coding gateway. Ask an admin to check Settings, AI and media, Coding, then send your message again.", message: "The sandbox could not reach the coding gateway. Ask an admin to check Settings, AI and media, Coding, then send your message again." });
  if (c === "agent_exit") return i18n._({ id: "The coding agent quit unexpectedly. Send your message again.", message: "The coding agent quit unexpectedly. Send your message again." });
  if (c === "unavailable" || c.includes("unreach")) return i18n._({ id: "Home could not reach the AI engine. Check that it is running, then send your message again.", message: "Home could not reach the AI engine. Check that it is running, then send your message again." });
  if (c.includes("model") || c.includes("load")) return i18n._({ id: "The coding model is not loaded. Give it a minute to start, then send your message again.", message: "The coding model is not loaded. Give it a minute to start, then send your message again." });
  if (c.includes("budget") || c.includes("quota") || c.includes("limit")) return i18n._({ id: "This session ran out of its budget. Start a new session to carry on.", message: "This session ran out of its budget. Start a new session to carry on." });
  if (c.includes("not_allowed") || c.includes("access") || c.includes("forbidden")) return i18n._({ id: "Your coding access changed, so this stopped. Ask an admin to check your Coding access in Settings.", message: "Your coding access changed, so this stopped. Ask an admin to check your Coding access in Settings." });
  return i18n._({ id: "The agent stopped because of a problem on this computer. Send your message again, or ask an admin to check Settings, AI and media, Coding.", message: "The agent stopped because of a problem on this computer. Send your message again, or ask an admin to check Settings, AI and media, Coding." });
}

/** How full the context is, as a fraction; null when the window is not known. */
export const contextFraction = (used: number, window: number | null): number | null => window && window > 0 ? Math.min(1, used / window) : null;
/** calm, then warning, then critical as the window fills; tokens of the kit's status palette. */
export function contextInk(fraction: number | null): string {
  if (fraction === null || fraction < 0.6) return "var(--status-done-ink)";
  return fraction < 0.85 ? "var(--status-attention-ink)" : "var(--tint-problem-border)";
}
/** The kit ring has two tones: quiet while the window has room, the strong one once it is 60% full (the number beside it carries the warning and problem inks). */
export const contextTone = (fraction: number | null): "muted" | "primary" => (fraction === null || fraction < 0.6 ? "muted" : "primary");
/** Steps that stay outside every folded group: approvals, stops, notices, plans, the files-changed strip and the agent's numbered questions. */
export const CODE_UNGROUPED: readonly string[] = ["approval", "stopped", "notice", "plan", "changes", "question", "review", "file_write", "image", "attached", "helpers", "compaction", "details"];

/** AV3: the choices of a numbered question, each carrying whether it is the option the agent suggested. `suggested` is 1-based; anything outside the range marks nothing. */
export function questionChoices(options: readonly string[], suggested?: number): { id: string; label: string; suggested?: boolean }[] {
  return options.map((label, index) => ({ id: String(index), label, ...(suggested === index + 1 ? { suggested: true } : {}) }));
}

/** What a group of steps holds, in plain words: reads, searches, commands, writes and fetches counted in that order. Undefined when nothing is countable. */
export function groupWords(parts: readonly { type: string; toolName?: string }[]): string | undefined {
  const count = (toolName: string) => parts.filter((part) => part.type === "tool-call" && part.toolName === toolName).length;
  const phrases: string[] = [];
  const reads = count("read");
  if (reads === 1) phrases.push(i18n._({ id: "Read 1 file", message: "Read 1 file" }));
  else if (reads > 1) phrases.push(i18n._({ id: "Read {n} files", message: "Read {n} files", values: { n: reads } }));
  const searches = count("search");
  if (searches === 1) phrases.push(i18n._({ id: "Searched once", message: "Searched once" }));
  else if (searches > 1) phrases.push(i18n._({ id: "Searched {n} times", message: "Searched {n} times", values: { n: searches } }));
  const helpers = count("subagent");
  if (helpers === 1) phrases.push(i18n._({ id: "Used 1 helper", message: "Used 1 helper" }));
  else if (helpers > 1) phrases.push(i18n._({ id: "Used {n} helpers", message: "Used {n} helpers", values: { n: helpers } }));
  const commands = count("command");
  if (commands === 1) phrases.push(i18n._({ id: "Ran 1 command", message: "Ran 1 command" }));
  else if (commands > 1) phrases.push(i18n._({ id: "Ran {n} commands", message: "Ran {n} commands", values: { n: commands } }));
  const writes = count("file_write");
  if (writes === 1) phrases.push(i18n._({ id: "Wrote 1 file", message: "Wrote 1 file" }));
  else if (writes > 1) phrases.push(i18n._({ id: "Wrote {n} files", message: "Wrote {n} files", values: { n: writes } }));
  const fetches = count("fetch");
  if (fetches === 1) phrases.push(i18n._({ id: "Fetched 1 page", message: "Fetched 1 page" }));
  else if (fetches > 1) phrases.push(i18n._({ id: "Fetched {n} pages", message: "Fetched {n} pages", values: { n: fetches } }));
  if (phrases.length === 0) return undefined;
  const joined = phrases.map((phrase, index) => (index === 0 ? phrase : `${phrase.charAt(0).toLowerCase()}${phrase.slice(1)}`)).join(", ");
  return `${joined.charAt(0).toUpperCase()}${joined.slice(1)}`;
}

/** One line of help for what the mode does before it touches the workspace. */
export function modeHelp(mode: CodeSession["mode"]): string {
  switch (mode) {
    case "ask": return i18n._({ id: "Asks before edits or commands.", message: "Asks before edits or commands." });
    case "auto_edit": return i18n._({ id: "Edits and runs commands alone.", message: "Edits and runs commands alone." });
    case "full_access": return i18n._({ id: "Does everything without asking.", message: "Does everything without asking." });
    case "unattended": return i18n._({ id: "Works alone, stops on failures.", message: "Works alone, stops on failures." });
    case "measure_first": return i18n._({ id: "Measures, fixes, then proves.", message: "Measures, fixes, then proves." });
    default: return i18n._({ id: "Plans only. Changes nothing.", message: "Plans only. Changes nothing." });
  }
}

/** The footer's facts: where this session runs. */
export function runsInFacts(session: CodeSession): string[] {
  return [i18n._({ id: "Runs in {where}", message: "Runs in {where}", values: { where: repoLine(session.repo) } })];
}

/** The person's queued message on one line, cut at 80 characters with an ellipsis. */
export function queuedWords(text: string): string {
  const oneLine = text.replace(/\s+/g, " ").trim();
  return oneLine.length > 80 ? `${oneLine.slice(0, 79)}\u2026` : oneLine;
}

/** CODE-09 usage ring: a byte count in the words a person reads, one decimal under 10 (6 GB, 1.5 MB, 20 KB). */
export function byteWords(n: number): string {
  const unit = n >= 1024 ** 3 ? { size: 1024 ** 3, name: "GB" } : n >= 1024 ** 2 ? { size: 1024 ** 2, name: "MB" } : { size: 1024, name: "KB" };
  const value = n / unit.size;
  return `${value >= 10 || Number.isInteger(value) ? Math.round(value) : Math.round(value * 10) / 10} ${unit.name}`;
}
export const tokenWords = (n: number): string => n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(n >= 100_000 || n % 1000 === 0 ? 0 : 1)}K` : String(n);

/** S13: the line on an ask nobody answered before it timed out (a real no keeps "You said no"). */
export const timedOutWords = (): string => i18n._({ id: "Timed out, nobody answered", message: "Timed out, nobody answered" });
/** S14: a message held because the household or the person is running as many sessions as allowed. */
export const freeSlotWords = (): string => i18n._({ id: "Waiting for a free slot", message: "Waiting for a free slot" });
