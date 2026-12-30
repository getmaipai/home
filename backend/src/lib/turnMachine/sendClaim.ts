// A reply may say a message went to someone, or a reminder was set for them, only when a tool did it. On a turn with no tool result
// that names another household member, the light model is asked whether the reply claims or promises either. The words are read by
// the model; the code checks only who was named and whether anything ran. An unavailable or unreadable judge leaves the reply.
import type { ToolExecutionOutcome } from "@/lib/turnContext";
import type { ClaimJudge } from "./research";
import { actionClaimShaped, isReadOrQuestion } from "./effectClaim";

export interface SendClaimInput {
  utterance: string;
  /** Every household member's name except the speaker's. */
  others: readonly string[];
  outcomes: readonly ToolExecutionOutcome[];
  /** An adult may set a reminder for another member, so only an adult is told how. */
  adult: boolean;
  mailAllowed: boolean;
}

function prompt(utterance: string, reply: string): string {
  const clean = (text: string) => text.replace(/["“”]/g, "'").slice(0, 2_000);
  return `A person asked a household assistant: "${clean(utterance)}". The assistant, speaking as "I", replied: "${clean(reply)}".
sends: the reply says the assistant has sent, or will now send, a message, text or note to another person.
reminds: the reply says the assistant has set, or will now set, a reminder for another person.
An offer or a question asking whether to do it, a draft shown in the chat, a refusal, and a report of what someone else did are neither.
Answer with one JSON object and nothing else: {"sends": true or false, "reminds": true or false}.`;
}

export async function checkSendClaim(text: string, input: SendClaimInput, judge: ClaimJudge): Promise<string> {
  const asked = input.utterance.toLowerCase();
  const name = input.others.find((other) => other.trim().length > 1 && asked.includes(other.toLowerCase()));
  if (!name || input.outcomes.length > 0 || !text.trim()) return text;
  // A question that the reply answers costs no extra model call, the same rule the write-claim check uses.
  if (isReadOrQuestion(input.utterance) && !actionClaimShaped(text)) return text;
  let claim: { sends?: unknown; reminds?: unknown };
  try {
    claim = JSON.parse((await judge(prompt(input.utterance, text)))?.match(/\{[\s\S]*\}/)?.[0] ?? "{}") as typeof claim;
  } catch {
    return text;
  }
  const ask = `ask me to set a reminder for them, for example: "Remind ${name} in 5 minutes that dinner is ready."`;
  // A judge often reads a promised reminder as a message too; asked to remind, the person is answered about the reminder.
  if (claim.sends === true && !(claim.reminds === true && /\bremind/i.test(input.utterance))) {
    if (input.mailAllowed) return `Nothing was sent to ${name}. To send it, ask me to email ${name}, or ${ask}`;
    return `Nothing was sent to ${name}. I can't send messages from chat.${input.adult ? ` To reach them, ${ask}` : ""}`;
  }
  if (claim.reminds === true) return `No reminder was set for ${name}.${input.adult ? ` To set one, say for example: "Remind ${name} in 5 minutes that dinner is ready."` : ""}`;
  return text;
}
