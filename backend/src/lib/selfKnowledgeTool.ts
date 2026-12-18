// PERCEPT-54: the model asks about the companion itself. `self_knowledge` answers a question about its own languages, abilities or setup from
// Home's own pages and live settings (selfKnowledgeLive.ts), by role: a child gets a short plain answer, an adult the household setup, an admin
// the detail. Read only, no confirmation; nothing here is stored. When the sources say nothing the answer says so, and nothing is invented.
import type { ToolSpec } from "@/lib/llm";
import type { PersonRow } from "@/types";
import { outcomeOf, type ToolExecutionOutcome } from "@/lib/turnContext";
import { liveSelfKnowledgeLine } from "@/lib/selfKnowledgeLive";
import { selfQuestionKind, type SelfQuestionKind } from "@/lib/selfKnowledge";

export const SELF_KNOWLEDGE_TOOL_ID = "self_knowledge";
const TOPICS = ["languages", "abilities", "setup"] as const satisfies readonly SelfQuestionKind[];
/** One plain question per topic, in the words the answer-builder reads. */
const QUESTION: Record<SelfQuestionKind, string> = { languages: "What languages do you speak?", abilities: "What can you do?", setup: "How are you set up?" };

export function selfKnowledgeToolSpec(): ToolSpec {
  return {
    id: SELF_KNOWLEDGE_TOOL_ID,
    description: "Look up facts about yourself: which languages you speak, what you can do, or how you are set up in this home. Use it when the person asks about you, never for anything else. Pass topic, and the person's own words in question when they asked about one feature.",
    args: { type: "object", required: ["topic"], properties: {
      topic: { type: "string", enum: [...TOPICS] },
      question: { type: "string", maxLength: 200 },
    }, additionalProperties: false },
  };
}

/** The facts for one asked topic, as the live line, or a plain "nothing written down" when there are none. */
export async function runSelfKnowledgeTool(input: { actor: PersonRow; band: "child" | "teen" | "adult"; args: Record<string, unknown>; callId: string }): Promise<ToolExecutionOutcome> {
  const topic = TOPICS.find((t) => t === input.args.topic);
  if (!topic) {
    return outcomeOf({ callId: input.callId, packageId: SELF_KNOWLEDGE_TOOL_ID, status: "rejected", via: "tool_call", args: {}, durationMs: 0, errorCode: "self_knowledge_tool", failureKind: "bad_arguments", userMessage: "Ask about languages, abilities or setup." } as Parameters<typeof outcomeOf>[0]);
  }
  const asked = typeof input.args.question === "string" && selfQuestionKind(input.args.question) === topic ? input.args.question : QUESTION[topic];
  const line = await liveSelfKnowledgeLine(asked, input.actor, input.band);
  const text = line.trim() || "Nothing is written down about that, so say you do not know.";
  return outcomeOf({ callId: input.callId, packageId: SELF_KNOWLEDGE_TOOL_ID, status: "succeeded", via: "tool_call", args: {}, result: { reply: { text }, actions: [] }, durationMs: 0 });
}
