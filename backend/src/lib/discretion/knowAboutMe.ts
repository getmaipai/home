import { DECLINE_LINES } from "./declineLines";
import { mayDisclose } from "./gate";
import type { AudienceState, DiscretionItem } from "./types";

const LEAD_IN = "Here is what I have for you:";

/** Lists only what the owner may hear, then always closes with the private-log line. */
export function answerKnowAboutMe(items: DiscretionItem[], audience: AudienceState, asker: string): { text: string } {
  const shown = items.filter((item) => item.discretion !== true && mayDisclose(item, audience, "asked_by_owner").say);
  const lines = shown.map((item) => `- ${item.text}`);
  const body = lines.length > 0 ? lines.join("\n") : "- Nothing yet.";
  return { text: `${LEAD_IN}\n${body}\n${DECLINE_LINES[1]}` };
}
