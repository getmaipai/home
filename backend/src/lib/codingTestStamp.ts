import { AGENT_COMMAND_TIMEOUT_SECONDS } from "@/lib/codingAgentDefaults";
import { readWorkspaceFile } from "@/lib/workspaceFs";
import type { ExecChunk } from "@/lib/codingSandbox";

export interface TestRun { exit: number; summary: string; command: string }
/** Runs the project's own test script in the sandbox. Null when the project has none; a run that could not happen reads as exit -1. */
export async function runProjectTests(
  exec: (input: { sessionId: string; argv: string[]; cwd?: string; signal: AbortSignal }) => AsyncIterable<ExecChunk>,
  input: { sessionId: string; workspace: string; signal?: AbortSignal; onChunk?: () => void },
): Promise<(TestRun & { output: string }) | null> {
  const raw = await readWorkspaceFile(input.workspace, "package.json").then((b) => b.toString("utf8"), () => "");
  const argv = testCommandFor({ "package.json": raw });
  if (!argv) return null;
  const command = argv.join(" ");
  const limit = AbortSignal.timeout(AGENT_COMMAND_TIMEOUT_SECONDS * 1000);
  try {
    let output = ""; let exit = -1;
    for await (const chunk of exec({ sessionId: input.sessionId, argv, cwd: "/workspace", signal: input.signal ? AbortSignal.any([input.signal, limit]) : limit })) {
      input.onChunk?.();
      if ("exit" in chunk) exit = chunk.exit; else output = (output + chunk.text).slice(-200_000);
    }
    // Keep every count line (passes and fails together) so the stamp shows the full result, not just the last line.
    const countLines = output.split("\n").map((line) => line.trim()).filter((line) => /\d+\s*(pass|passed|fail|failed)/i.test(line));
    return { exit, output, command, summary: summarizeTestOutput(countLines.length > 0 ? countLines.join(" | ") : output) };
  } catch (error) { return { exit: -1, output: "", command, summary: error instanceof Error ? error.message : String(error) }; }
}

export function testCommandFor(files: Record<string, string>): string[] | null {
  const raw = files["package.json"];
  if (typeof raw !== "string") return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  if (parsed === null || typeof parsed !== "object") return null;

  const scripts = (parsed as { scripts?: unknown }).scripts;
  if (scripts === null || typeof scripts !== "object") return null;

  const testScript = (scripts as Record<string, unknown>).test;
  if (typeof testScript !== "string") return null;

  const trimmed = testScript.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.includes("no test specified")) return null;

  return ["bun", "run", "test"];
}

export function summarizeTestOutput(output: string): string {
  const lines = output.split("\n").map((line) => line.trim());
  const counts = /\d+\s*(pass|passed|fail|failed)/i;

  let summary = "";
  for (const line of lines) {
    if (line.length === 0) continue;
    if (counts.test(line)) summary = line;
  }
  if (summary.length === 0) {
    for (const line of lines) {
      if (line.length > 0) summary = line;
    }
  }

  return summary.slice(0, 200);
}