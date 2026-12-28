// PROMPT-BUDGET-01: one registry for every optional block of the turn prompt (a labelled context item or an instruction paragraph).
// A module says when it applies (`applies(intent)`), how much it matters (`priority`) and whether it may ever be dropped (`protectedModule`).
// The assembler keeps only the modules that apply, then trims the lowest priority ones when the surface's token budget is over.
// Safety, age gate, speaker and scene modules are protected: never inapplicable, never trimmed (RULES.md: age and surface gates outrank everything).
// Anything not registered here is kept as before, so a block joins the budget by registering, never by editing the assembler.
import type { ContextItem } from "./contract";
import { isChildBand, isTeenBand } from "@/lib/audience";

export type PromptSurface = "written" | "spoken";
export type PromptBand = "child" | "teen" | "adult";

/** What this turn is about, computed once from typed facts and the person's words. Never logged. */
export interface PromptIntent {
  surface: PromptSurface;
  /** True when the turn carries any robot context (camera, health or room lines). */
  robot: boolean;
  band: PromptBand;
  act: string;
  text: string;
  /** The person asks about seeing, looking, the room or who is here. */
  visual: boolean;
  /** The person asks about the companion itself (what it is doing, where it is, its body). */
  selfRef: boolean;
  /** The person asks about the robot's own condition (battery, charging, docked, how it is). */
  health: boolean;
}

const VISUAL = /\b(see|sees|seeing|saw|look|looks|looking|watch|watching|camera|eyes|room|wearing|holding|behind|in front|who(?:'s| is| else is) (?:here|there|in)|picture|photo|show me|face|recogni[sz]e|notice)\b/i;
const SELF_BODY = /\b(where are you|what are you (?:doing|up to|wearing)|are you (?:in|at|on|there|here|awake|asleep|busy|sitting|standing)|do you have (?:a|an|any) |your (?:body|room|house|hands?|arms?|legs?|eyes|camera|day)|can you see|did you (?:sleep|do|go)|what did you do|how was your)\b/i;
const SELF_ANY = /\b(you|your|yourself|you're|youre|u)\b/i;
const HEALTH = /\b(battery|charg\w*|dock\w*|plug\w*|sensor|temperature|hot|overheat\w*|status|diagnos\w*|health|how are you|how do you feel|are you (?:ok|okay|alright|fine|well))\b/i;

/** A statement that needs today's date: it names a day, a time, a season or a dated event. */
/** Asks for the day, the date, the time or the year: the answer is in the Clock block and nowhere else, so the budget may never drop it. */
const ASKS_THE_DATE_OR_TIME = /\b(?:what|which)\b[^.?!]{0,24}\b(?:time|day|date|month|year)\b|\b(?:the|today'?s) (?:time|date)\b|\bwhat'?s the (?:time|date|day)\b|\bhow many days\b|\bwhat day\b/i;
const NAMES_A_DATE_OR_TIME = /\b(?:tomorrow|yesterday|tonight|week|weekend|month|year|date|o'?clock|\d{1,2}(?::\d\d)?\s?(?:am|pm)|news|latest|weather|forecast|birthday|christmas|holiday|deadline|appointment|schedule|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i;

export function promptIntentFor(context: readonly ContextItem[], utterance: string, plan: { age_band?: string }, signal: { primary_act?: string }, surface: PromptSurface): PromptIntent {
  const robot = context.some((item) => item.id.startsWith("robot-") || item.source === "camera");
  const band: PromptBand = isChildBand(plan.age_band) ? "child" : isTeenBand(plan.age_band) ? "teen" : "adult";
  const text = utterance;
  return {
    surface, robot, band, act: signal.primary_act ?? "inform", text,
    visual: VISUAL.test(text),
    selfRef: robot ? SELF_ANY.test(text) : SELF_BODY.test(text),
    health: HEALTH.test(text),
  };
}

export interface PromptModule {
  id: string;
  /** Higher stays longer when the budget is over. */
  priority: number;
  /** Never dropped for budget and never inapplicable (safety, age gate, speaker and scene facts). */
  protectedModule?: boolean;
  /** Dropped together with the module it explains (a rule that reads a facts block). */
  dependsOn?: string;
  applies: (intent: PromptIntent) => boolean;
  /** Never dropped for budget on a turn where this is true; lower modules go first (the Clock, when the person asks the day or the time). */
  mustKeep?: (intent: PromptIntent) => boolean;
  /** For modules that cover a group of items (all remembered facts): matches by item instead of by id. */
  match?: (item: ContextItem) => boolean;
}

/** The estimate used for budgets and the budget table: characters over four. The engine's own count is only reachable with the engine running. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/** Context items that are optional by intent, keyed by item id. Every other item is kept exactly as before. */
export const CONTEXT_ITEM_MODULES: readonly PromptModule[] = [
  // The camera look: only when the turn is about seeing or is a greeting a robot may open with what it sees.
  { id: "robot-scene", priority: 60, applies: (i) => i.visual || i.act === "greeting" },
  { id: "robot-history", priority: 40, applies: (i) => i.visual },
  { id: "robot-shared-look", priority: 40, applies: (i) => i.visual },
  { id: "robot-health", priority: 30, applies: (i) => i.health || i.selfRef },
  // Self facts: only when the person asks about the companion itself. A chat turn's only fact is the time, which the clock item already carries.
  // Remembered facts: a bare "yes" or "bye" does not need them (the earlier turns carry what is being confirmed). Standing instructions and robot lines are never memory here.
  { id: "memory", priority: 45, applies: (i) => i.act !== "backchannel" && i.act !== "closing", match: (item) => item.source === "memory" && !item.standing && !item.id.startsWith("robot-") && item.id !== "clock" },
  // A bare "yes" or "bye" needs neither the date nor where the robot stands. COMPANION-PROMPT-01: nor does a greeting or a statement of news or feeling, unless it names a date or a time. The clock is for questions, requests and plans (time, date, weather, search-first), so a companion is not handed the hour to remark on.
  { id: "clock", priority: 20, applies: (i) => i.act === "question" || i.act === "directive" || i.act === "commissive" || (i.act === "inform" && NAMES_A_DATE_OR_TIME.test(i.text)), mustKeep: (i) => ASKS_THE_DATE_OR_TIME.test(i.text) },
  { id: "robot-room", priority: 25, applies: (i) => i.act !== "backchannel" && i.act !== "closing" },
  { id: "self-facts", priority: 50, applies: (i) => i.selfRef || i.visual },
];

/** Instruction paragraphs, keyed by the item they explain. Each is dropped with its item. */
export const INSTRUCTION_MODULES: readonly PromptModule[] = [
  { id: "self-report-rules", priority: 50, dependsOn: "self-facts", applies: () => true },
  // Read only when a camera item survived; messages.ts checks that, so it carries no dependency here.
  { id: "camera-guidance", priority: 55, applies: () => true },
  // DETAIL-02/04: the planned shape of this answer (move, word target, detail budget): code picks it, so it is spoken-only and short (about 30 tokens).
  { id: "response-shape", priority: 65, applies: (i) => i.surface === "spoken" },
  // RING-01: the openers of the last few replies, as "do not start like these". The first thing dropped when the budget is over (about 25 tokens).
  { id: "avoid-openers", priority: 35, applies: (i) => i.surface === "spoken" },
];

/** Registered module ids that must stay on every turn, listed so a test can assert none is ever registered as droppable. */
export const PROTECTED_PREFIXES: readonly string[] = ["safety", "topic", "age", "scene", "speaker", "crisis", "identity"];

export interface Candidate { id: string; text: string; module: PromptModule }
export interface SelectResult { kept: Set<string>; dropped: { id: string; reason: "inapplicable" | "budget" | "dependency"; tokens: number }[] }

/** Keeps the applicable candidates, then drops the lowest priority unprotected ones until `baseTokens` plus the kept candidates fit `budgetTokens`. */
export function selectModules(candidates: readonly Candidate[], intent: PromptIntent, baseTokens: number, budgetTokens: number): SelectResult {
  const dropped: SelectResult["dropped"] = [];
  const live: Candidate[] = [];
  for (const c of candidates) {
    if (c.module.protectedModule || c.module.applies(intent)) live.push(c);
    else dropped.push({ id: c.id, reason: "inapplicable", tokens: estimateTokens(c.text) });
  }
  const sum = (list: readonly Candidate[]) => list.reduce((n, c) => n + estimateTokens(c.text), 0);
  const kept = new Set(live.map((c) => c.id));
  const byLeastImportant = [...live].filter((c) => !c.module.protectedModule && !c.module.mustKeep?.(intent)).sort((a, b) => a.module.priority - b.module.priority);
  const total = () => baseTokens + sum(live.filter((c) => kept.has(c.id)));
  for (const c of byLeastImportant) {
    if (total() <= budgetTokens) break;
    kept.delete(c.id);
    dropped.push({ id: c.id, reason: "budget", tokens: estimateTokens(c.text) });
  }
  for (const c of live) {
    const dep = c.module.dependsOn;
    if (kept.has(c.id) && dep && !kept.has(dep)) { kept.delete(c.id); dropped.push({ id: c.id, reason: "dependency", tokens: estimateTokens(c.text) }); }
  }
  return { kept, dropped };
}

/** COMPANION-PROMPT-01 (2026-12-25): the per-surface token budget (estimate) for the per-turn tail only: the blocks after the cached system prefix, window excluded. The cached prefix has its own measured block ceilings (companionPrompt.ts); a longer prefix never drops a tail block. Set from the measured table (scripts/prompt-budget.ts): largest tail spoken 790, written 320. */
export const PROMPT_BUDGET_TOKENS_LEGACY: Record<PromptSurface, number> = { written: 1500, spoken: 1700 };

/** COMPANION-PROMPT-01: what selectModules gets for a turn. With the generated companion prompt off (the default) this is exactly what the hub did before it existed: the cached prefix counts against the whole-prompt budget (1500 written, 1700 spoken). On, only the per-turn tail counts, against its own budget. */
export function promptBudgetFor(surface: PromptSurface, systemTokens: number, generated: boolean): { budget: number; systemTokens: number } {
  return generated ? { budget: PROMPT_TAIL_BUDGET_TOKENS[surface], systemTokens: 0 } : { budget: PROMPT_BUDGET_TOKENS_LEGACY[surface], systemTokens };
}

export const PROMPT_TAIL_BUDGET_TOKENS: Record<PromptSurface, number> = { written: 800, spoken: 1100 };

export interface PromptBlock { id: string; zone: "system" | "turn"; text: string; tokens: number }
