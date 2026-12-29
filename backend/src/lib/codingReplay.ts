// A replay coding agent: plays a fixed script of events through the same CodingAgent interface the real engines use, with no engine, no sandbox work
// and no network. The dev workbench registers it so the Code screens can be previewed with realistic turns (lib/codingRuntime.ts, MAIPAI_WORKBENCH=1).
// Only example names and relative paths appear in the script; nothing here reads a file or a setting.
import type { CodingAgent } from "@/lib/codingTurns";
import type { AgentEvent, CodingHost } from "@/lib/codingBridge";

export interface ReplayStep { event?: AgentEvent; permitFile?: string; delayMs?: number }

/** One turn: prose, a plan, a search, commands, a file change that waits for the person's yes in Ask mode, then a question. */
export const REPLAY_SCRIPT: ReplayStep[] = [
  { event: { kind: "text", text: "I will look at the notes page first, then fix the sort order." } },
  { event: { kind: "plan", items: [{ text: "Find where the notes are sorted", done: false }, { text: "Sort newest first", done: false }, { text: "Run the notes tests", done: false }] } },
  { event: { kind: "search", pattern: "sortNotes", matches: 3 } },
  { event: { kind: "command", command: "git status --short", exit_code: 0, duration_ms: 40, output: "" } },
  { event: { kind: "command", command: "bun test notes", exit_code: 1, duration_ms: 910, output: "notes sort > newest first\n  expected: [3, 2, 1]\n  received: [1, 2, 3]\n\n 0 pass\n 1 fail" } },
  { event: { kind: "text", text: "The test shows the list comes back oldest first. I will change the comparison." } },
  { permitFile: "src/notes/sortNotes.ts" },
  { event: { kind: "command", command: "bun test notes", exit_code: 0, duration_ms: 880, output: " 1 pass\n 0 fail" } },
  { event: { kind: "plan", items: [{ text: "Find where the notes are sorted", done: true }, { text: "Sort newest first", done: true }, { text: "Run the notes tests", done: true }] } },
  { event: { kind: "question", question: "Should pinned notes always stay above the newest ones?", options: ["Yes, pinned first", "No, sort everything by date"], suggested: 1 } },
];

const pause = (ms: number, signal: AbortSignal): Promise<void> => ms <= 0 ? Promise.resolve() : new Promise((resolve) => { const t = setTimeout(resolve, ms); signal.addEventListener("abort", () => { clearTimeout(t); resolve(); }, { once: true }); });

let serving = false;
/** True once the workbench registered the replay agent: it serves every Code turn, so the engine, folder and sandbox checks do not apply (lib/codeReady.ts). */
export const replayAgentServing = (): boolean => serving;
export const markReplayServing = (on = true): void => { serving = on; };

export function createReplayAgent(script: ReplayStep[] = REPLAY_SCRIPT): CodingAgent {
  return {
    ready: () => null,
    async runTurn({ host, signal }: { host: CodingHost; signal: AbortSignal }) {
      for (const step of script) {
        if (signal.aborted) break;
        await pause(step.delayMs ?? 0, signal);
        if (step.permitFile) {
          const answer = await host.permit({ effect: "file_write", detail: { path: step.permitFile }, change: { kind: "edit", complete: true, edits: [{ before: "return notes.sort((a, b) => a.at - b.at);", after: "return notes.sort((a, b) => b.at - a.at);" }] } });
          if (answer === "allow") host.emit({ kind: "file_write", path: step.permitFile });
          else host.emit({ kind: "text", text: "Understood, I left that file as it was." });
        } else if (step.event) host.emit(step.event);
      }
      return { modelId: "replay", finalMessage: "Replay finished.", usage: { input_tokens: 0, output_tokens: 0 } };
    },
  };
}
