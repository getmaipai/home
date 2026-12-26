import type { SourceKind, Verdict } from "./types";
import { JUDGE_SCHEMA, JUDGE_SYSTEM, RECALL_SYSTEM, topicBlock } from "./judgePrompt";
import { loadTopics } from "./topics";

export const LEARN_BUDGET_MS = 2000;
export const DRAFT_BUDGET_MS = 400;
export const MIN_CONFIDENCE = 0.7;

export interface JudgeInput {
  text: string;
  sourceKind: SourceKind;
  context?: string;
  about?: string;
  listHits?: string[];
  /** The stored gist the sentence came from: what was kept, who told it, who already knows. Fed to the judge when there is one. */
  stored?: string;
}
export interface JudgeDeps {
  /** Calls the local judge model; resolves with parsed JSON or a JSON string. */
  call: (messages: { role: "system" | "user"; content: string }[], schema: typeof JUDGE_SCHEMA) => Promise<unknown>;
  budgetMs: number;
  /** The add-only recall pass is off by default (the chat model alone is the judge); it can only turn discretion on. */
  recall?: true;
}

const HELD = (reasoning: string): Verdict => ({ discretion: true, audience: null, confidence: 0, topics: [], reasoning });

/** Fails closed: a timeout, an error, unreadable output or confidence under 0.7 all return a discretion verdict. */
export async function judgeItem(input: JudgeInput, deps: JudgeDeps): Promise<Verdict> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const messages = [
      { role: "system" as const, content: `${JUDGE_SYSTEM}\n\n${topicBlock(loadTopics())}` },
      { role: "user" as const, content: JSON.stringify({ text: input.text, source: input.sourceKind, context: input.context ?? "", about: input.about ?? "", topics: input.listHits ?? [], ...(input.stored ? { stored: input.stored } : {}) }) },
    ];
    const recallMessages = [
      { role: "system" as const, content: `${RECALL_SYSTEM}\n\n${topicBlock(loadTopics())}` },
      messages[1] as { role: "user"; content: string },
    ];
    const both = Promise.all([
      deps.call(messages, JUDGE_SCHEMA),
      deps.recall === true ? deps.call(recallMessages, JUDGE_SCHEMA).catch(() => null) : Promise.resolve(null),
    ]);
    const timeout = new Promise<"timeout">((resolve) => { timer = setTimeout(() => resolve("timeout"), deps.budgetMs); });
    const pair = await Promise.race([both, timeout]);
    const raced = pair === "timeout" ? "timeout" : pair[0];
    const recallAnswer = pair === "timeout" ? null : pair[1];
    if (raced === "timeout") return HELD("The judge was too slow, so this is held.");
    const value = typeof raced === "string" ? JSON.parse(raced) : raced;
    if (!value || typeof value !== "object") return HELD("The judge's answer was unreadable, so this is held.");
    const v = value as Record<string, unknown>;
    if (typeof v.discretion !== "boolean" || typeof v.confidence !== "number" || !Array.isArray(v.topics) || typeof v.reasoning !== "string") return HELD("The judge's answer was unreadable, so this is held.");
    const audience = v.audience === "household" || v.audience === "anyone" ? v.audience : null;
    const topics = (v.topics as unknown[]).filter((t): t is string => typeof t === "string");
    const recalled = recallMatches(recallAnswer);
    if (recalled.length && !v.discretion) return { discretion: true, audience: null, confidence: 0.9, topics: [...(v.topics as string[])].concat(recalled), reasoning: "This touches a private topic on the household list, so it is held." };
    if (v.confidence < MIN_CONFIDENCE) return { discretion: true, audience, confidence: v.confidence, topics, reasoning: v.reasoning || "The judge was unsure, so this is held." };
    return { discretion: v.discretion, audience: v.discretion ? null : audience ?? "household", confidence: Math.min(1, Math.max(0, v.confidence)), topics, reasoning: v.reasoning.slice(0, 600) };
  } catch {
    return HELD("The judge was unavailable, so this is held.");
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function recallMatches(raw: unknown): string[] {
  try {
    const value = typeof raw === "string" ? JSON.parse(raw) : raw;
    const m = (value as { matches?: unknown } | null)?.matches;
    return Array.isArray(m) ? m.filter((x): x is string => typeof x === "string" && x.trim() !== "") : [];
  } catch { return []; }
}
