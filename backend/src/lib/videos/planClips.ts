import { z } from "zod";
import { spanLongLines } from "@/lib/films/spanLines";
import { filmClipCeiling } from "@/lib/films/clipTier";
import { completeBackground, type LlmCompleteOptions, type LlmMessage } from "@/lib/llm";

const clipSchema = z.object({ title: z.string().trim().min(1).max(80), prompt: z.string().trim().min(1).max(600), seconds: z.number().int().min(1).max(120) });
const resultSchema = z.object({ clips: z.array(clipSchema).min(1).max(30) });
export type PlannedClip = z.infer<typeof clipSchema>;
type Completer = (messages: LlmMessage[], options: LlmCompleteOptions) => Promise<{ ok: true; text: string } | { ok: false; [key: string]: unknown }>;
let testCompleter: Completer | null = null;
export function __setPlanClipsForTests(complete: Completer | null): void { testCompleter = complete; }

export async function planClips(script: string, complete: Completer = testCompleter ?? completeBackground): Promise<PlannedClip[]> {
  const messages: LlmMessage[] = [{ role: "system", content: "Turn the user's video script into a JSON object with a clips array. Each clip has title, prompt, and seconds. Preserve the script's order and intent. Use concise visual prompts." }, { role: "user", content: script }];
  const reply = await complete(messages, { temperature: 0.4, max_tokens: 4096, timeoutMs: 240_000, dropReasoning: true, response_format: { type: "json_object" } });
  if (!reply.ok) throw new Error("The clip planner could not finish. Try again.");
  let parsed: ReturnType<typeof resultSchema.parse>;
  try {
    const start = reply.text.indexOf("{"); const end = reply.text.lastIndexOf("}");
    parsed = resultSchema.parse(JSON.parse(start >= 0 && end > start ? reply.text.slice(start, end + 1) : reply.text));
  } catch { throw new Error("The clip plan could not be read. Try again."); }
  return spanLongLines(parsed.clips.map((clip) => ({ ...clip, line: clip.prompt })), filmClipCeiling()).map(({ line: _line, ...clip }) => clip);
}
