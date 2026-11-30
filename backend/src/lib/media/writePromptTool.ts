// WRITE-PROMPT-CHAT-01 (2026-11-30): the model-callable `write_prompt` chat tool. "Help OR accept" for chat: when a person gives only an idea
// for a picture or a clip, the model calls this to get ONE written paragraph (the same `writePrompt` Video Create, Image Create and the film
// shot card use, unchanged) and shows it for the person to approve or edit before a make tool runs. A finished prompt is never sent here:
// the model passes it to the make tool exactly as typed. The idea and the written text both go through `promptCheck` like typed words, for
// the person's own age band and the written chat surface. A failure is a failed outcome the model answers around (never a thrown error).
import { z } from "zod";
import type { ToolSpec } from "@/lib/llm";
import { outcomeOf, type ToolExecutionOutcome } from "@/lib/turnContext";
import type { PersonRow } from "@/types";
import { writePrompt } from "@/lib/media/promptWriter";
import { routeAudience } from "@/lib/pictures/audience";
import { promptCheck } from "@/lib/pictures/promptDoor";
import { promptRefusalLineFor } from "@/lib/pictures/ageCheck";
import { listCast } from "@/lib/cast";
import { videoEngineStatus } from "@/lib/videos/ready";

export const WRITE_PROMPT_TOOL_ID = "write_prompt";

const args = z.object({
  kind: z.enum(["video", "image"]),
  idea: z.string().trim().min(1).max(4000),
  cast: z.array(z.string().trim().min(1).max(80)).max(6).optional(),
  place: z.string().trim().min(1).max(80).optional(),
  look: z.string().trim().min(1).max(120).optional(),
  shots: z.array(z.string().trim().min(1).max(60)).max(12).optional(),
  seconds: z.number().min(1).max(120).optional(),
  another: z.boolean().optional(),
}).strict();

export function writePromptToolSpec(): ToolSpec {
  return {
    id: WRITE_PROMPT_TOOL_ID,
    description: "Write the full prompt for a picture or a short video from the person's idea. Use it when they gave only an idea (a few words). Do NOT use it when they gave a finished prompt: pass that to the make tool exactly as typed. It makes nothing: show the written prompt, ask whether to make it or change it, and call the make tool only after they say yes, with the text they approved.",
    args: {
      type: "object", required: ["kind", "idea"],
      properties: {
        kind: { type: "string", enum: ["video", "image"] },
        idea: { type: "string", minLength: 1, maxLength: 4000, description: "The person's own words about what to make." },
        cast: { type: "array", maxItems: 6, items: { type: "string" }, description: "Saved characters by name." },
        place: { type: "string", description: "A saved place by name." },
        look: { type: "string", description: "The visual style, if named." },
        shots: { type: "array", maxItems: 12, items: { type: "string" }, description: "Shot choices such as a camera move, in plain words." },
        seconds: { type: "number", minimum: 1, maximum: 120 },
        another: { type: "boolean", description: "Write a different version of the last one." },
      },
    },
  };
}

function failed(callId: string, safeArgs: Record<string, unknown>, line: string): ToolExecutionOutcome {
  return outcomeOf({ callId, packageId: WRITE_PROMPT_TOOL_ID, status: "failed", via: "tool_call", args: safeArgs, errorCode: "write_prompt_failed", failureKind: "unavailable", userMessage: line, durationMs: 0 });
}

export async function runWritePromptTool(actor: PersonRow, raw: Record<string, unknown>, callId: string): Promise<ToolExecutionOutcome> {
  const parsed = args.safeParse(raw);
  const safeArgs: Record<string, unknown> = { kind: raw.kind === "image" ? "image" : "video" };
  if (!parsed.success) return failed(callId, safeArgs, "I could not write that prompt. Tell me again what to make.");
  const input = parsed.data;
  try {
    const audience = routeAudience(actor);
    const surface = input.kind === "image" ? "picture" : "clip";
    const refuse = (text: string) => promptCheck(audience, surface, text).refusal;
    const typedRefusal = refuse(input.idea);
    if (typedRefusal) return failed(callId, safeArgs, promptRefusalLineFor(typedRefusal, input.kind === "image" ? "picture" : "video", actor, audience.band, input.idea, "That can't be made here. Change the words and try again."));
    const entries = listCast(actor, audience.band);
    const byName = (name: string) => entries.find((e) => e.name.toLowerCase() === name.toLowerCase());
    const people = (input.cast ?? []).map(byName).filter((e): e is NonNullable<typeof e> => Boolean(e) && e!.subject_kind !== "place");
    const placeEntry = input.place ? byName(input.place) : undefined;
    const engine = input.kind === "image" ? null : await videoEngineStatus().catch(() => null);
    const made = await writePrompt({
      surface: input.kind, words: input.idea, cast: people.map((e) => ({ name: e.name, description: e.locked_description || e.look.description })),
      place: placeEntry ? `${placeEntry.name}: ${placeEntry.locked_description || placeEntry.look.description}` : input.place,
      look: input.look, chips: input.shots, seconds: input.seconds, audio: engine?.audio === true, another: input.another,
    }, { check: refuse });
    if (!made.ok) return failed(callId, safeArgs, made.line);
    return outcomeOf({
      callId, packageId: WRITE_PROMPT_TOOL_ID, status: "succeeded", via: "tool_call", args: safeArgs, durationMs: 0,
      result: { reply: { text: `Written prompt (not made yet): ${made.text}\nShow this prompt to the person exactly as written and ask whether to make it or change it. Do not call the make tool until they say yes; then pass the text they approve unchanged.` }, data: { writtenPrompt: made.text }, actions: [] },
    });
  } catch {
    return failed(callId, safeArgs, "The prompt writer is not ready. Ask the person to type their own prompt, or try again in a minute.");
  }
}
