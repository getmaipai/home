// What it takes to start Pi, with no database or settings behind it, so the paired-computer helper (helper/src) can use the same lines the hub's
// sandbox does. The hub's shell script in lib/codingPi.ts spells the same flags; tests/codingPiLaunch.test.ts keeps the two from drifting.

export const PI_EXTENSION = `import { Type } from "@sinclair/typebox";
export default function(pi) {
  // Pi's bash has no time limit of its own.
  const cap = Number(process.env.MAIPAI_COMMAND_TIMEOUT) || 300;
  pi.on("tool_call", (event) => { if (event.toolName === "bash") event.input.timeout = Math.min(Number(event.input.timeout) > 0 ? Number(event.input.timeout) : cap, cap); });
  for (const spec of [
    {name:"ask_person", label:"Ask person", description:"Ask one question with numbered options, then stop.", parameters:Type.Object({question:Type.String(),options:Type.Array(Type.String()),suggested:Type.Optional(Type.Number())}), marker:"question"},
    {name:"request_review", label:"Request review", description:"Ask the person to review your progress, then continue.", parameters:Type.Object({summary:Type.String()}), marker:"review"},
    {name:"save_project_note", label:"Save project note", description:"Save a short note for the next session in this project.", parameters:Type.Object({text:Type.String()}), marker:"project_note"}
  ]) pi.registerTool({...spec, execute: async (_id, input) => ({content:[{type:"text",text:"Noted."}], details:{maipaiCodingEvent:{tool:spec.name,...input}}})});
}`;

/** The flags every Pi run carries. Paths are the caller's: the hub's sandbox keeps the code agent in /opt/maipai-code, the helper in its own pinned folder. */
export function piArgv(input: { extensions: string[]; codingTools: string; todo?: string; sessionDir: string; continued: boolean; tools: string; systemPrompt: string; message: string }): string[] {
  return ["--mode", "json", "--no-extensions", "--no-approve", "--no-skills", "--no-prompt-templates", "--no-themes", "--no-mcp", "--no-context-files",
    ...[...input.extensions, input.codingTools, ...(input.todo ? [input.todo] : [])].flatMap((path) => ["-e", path]),
    "--session-dir", input.sessionDir, ...(input.continued ? ["--continue"] : []), "--provider", "maipai", "--model", "coding", "--tools", input.tools, "--system-prompt", input.systemPrompt, "--", input.message];
}
/** The extension files the pinned code agent supplies, by name. `todo` is added only when the run's tools include it. */
export const PI_EXTENSION_FILES = ["guards.mjs", "approval.mjs", "subagent.mjs", "todo.mjs"] as const;
