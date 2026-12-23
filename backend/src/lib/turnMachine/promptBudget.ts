// PROMPT-BUDGET-01: eight representative turns, assembled by the real turn assembler, measured by block.
// Fixture context text is written to match what nodes/context.ts produces; instruction text, persona text, rules and plan lines are the real ones.
// Token counts are an estimate (characters over four): the engine's own count needs the engine running.
import { assembleTurnPrompt, type AssembledPrompt } from "./messages";
import type { ContextItem } from "./contract";
import { DEFAULT_PERSONA, PERSONAS } from "@/lib/persona";
import { planFor } from "@/lib/register";
import { renderSelfFactsBlock } from "@/lib/selfFacts";
import { estimateTokens } from "./promptModules";
import type { SurfaceClass } from "@/lib/surfaceClass";

export interface Scenario { turnShape?: import("@/lib/responseShape").TurnShape; id: string; label: string; utterance: string; surfaceClass: SurfaceClass; band: "child" | "teen" | "adult"; act: string; robot: boolean; context: ContextItem[]; topicBlock?: string; windowTurns?: number; voiceAllowed?: boolean }

const item = (id: string, source: ContextItem["source"], text: string): ContextItem => ({ id, source, text, subjects: [], disclosure: "child_ok" });
const SCENE = "Right now (background data, may be out of date; state only what it says; name only the people listed as recognized and never name anyone else from how they look): Speaker: Sage (face and voice, confirmed). People here: Sage (adult) (seen by the camera just now). Alone: positively observed. No child is known to be in the room. Weather here: 41 F, none, wind 6 mph (checked a few minutes ago). Place: at home, indoors. Whoever this scene lists is in the room; engage them when they speak to you, and decide whether a line is aimed at you.";
const CHAT_SCENE = "Right now (background data, may be out of date; state only what it says; name only the people listed as recognized and never name anyone else from how they look): Speaker: Sage (signed in). No other person is known to be here. No child is known to be in the room. Whoever this scene lists is in the room; engage them when they speak to you, and decide whether a line is aimed at you.";
const CLOCK = item("clock", "clock", "Today is Wednesday, December 23, 2026. It is 6:42 PM. The household is in Portland. The chat model's knowledge ends around mid 2026.");
const memories = (n: number): ContextItem[] => [
  "Sage likes oat milk in coffee.", "Sage's sister Pippa has a birthday on March 9.", "The family dog is named Bruno and is afraid of thunder.", "Sage works from home on Tuesdays and Thursdays.", "Sage prefers short answers in the morning.",
].slice(0, n).map((text, i) => ({ ...item(`memory-${i}`, "memory", text), at: "2026-11-02" }));
const robotItems = (): ContextItem[] => [
  item("robot-health", "scene", "Your own readings: battery about 78 percent, docked, no faults. Temperature is normal."),
  item("robot-scene", "camera", "Looked 4 seconds ago (it may be out of date): a person sitting at a wooden table with a laptop, a lamp on the left, a window behind. Light: dim. People in view: 1."),
  item("robot-room", "memory", "You are in the living room."),
  item("robot-history", "camera", "Earlier: a person walked past the doorway about 20 minutes ago."),
];
const selfFacts = (body: boolean): ContextItem => item("self-facts", "scene", renderSelfFactsBlock({ hasBody: body, facts: body ? [
  { key: "time", value: "2026-12-23 18:42 UTC", source: "clock", ageSeconds: 0 }, { key: "docked", value: "docked", source: "robot state", ageSeconds: 4 },
  { key: "activity", value: "awake", source: "robot state", ageSeconds: 4 }, { key: "scene", value: "a person sitting at a wooden table with a laptop, a lamp on the left, a window behind", source: "camera", ageSeconds: 4 }, { key: "room", value: "the living room", source: "room", ageSeconds: null },
] : [{ key: "time", value: "2026-12-23 18:42 UTC", source: "clock", ageSeconds: 0 }] }));

export const SCENARIOS: Scenario[] = [
  { id: "adult-greeting", label: "written adult chat greeting", utterance: "hey there", surfaceClass: "written", band: "adult", act: "greeting", robot: false, voiceAllowed: true, context: [CLOCK, item("scene", "scene", CHAT_SCENE), selfFacts(false), ...memories(3)] },
  { id: "robot-see-me", label: "can you see me, on a robot", utterance: "can you see me?", surfaceClass: "spoken", band: "adult", act: "question", robot: true, context: [CLOCK, item("scene", "scene", SCENE), ...robotItems(), selfFacts(true), ...memories(2)] },
  { id: "spoken-confirm", label: "spoken confirmation", utterance: "yes, go ahead", surfaceClass: "spoken", band: "adult", act: "backchannel", robot: true, context: [CLOCK, item("scene", "scene", SCENE), ...robotItems(), selfFacts(true), ...memories(2)] },
  { id: "tool-call", label: "tool call (lights)", utterance: "turn off the kitchen lights", surfaceClass: "written", band: "adult", act: "directive", robot: false, voiceAllowed: true, context: [CLOCK, item("scene", "scene", CHAT_SCENE), selfFacts(false), ...memories(3)] },
  { id: "proactive", label: "proactive line on a robot", utterance: "(the person just came home)", surfaceClass: "spoken", band: "adult", act: "greeting", robot: true, context: [CLOCK, item("scene", "scene", SCENE), ...robotItems(), selfFacts(true), ...memories(3)] },
  { id: "child-chat", label: "child chat", utterance: "why is the sky blue?", surfaceClass: "spoken", band: "child", act: "question", robot: false, topicBlock: "If a topic is sensitive (death, bodies, violence, scary news), answer gently and briefly, say a trusted grown-up can help, and do not give detail beyond what a young child needs.", context: [CLOCK, item("scene", "scene", CHAT_SCENE), selfFacts(false), ...memories(1)] },
  { id: "memory-question", label: "memory question", utterance: "when is my sister's birthday?", surfaceClass: "written", band: "adult", act: "question", robot: false, voiceAllowed: true, context: [CLOCK, item("scene", "scene", CHAT_SCENE), selfFacts(false), ...memories(5)] },
  { id: "long-conversation", label: "long conversation (20 window turns)", utterance: "ok and what about the weekend?", surfaceClass: "written", band: "adult", act: "question", robot: false, voiceAllowed: true, windowTurns: 20, context: [CLOCK, item("scene", "scene", CHAT_SCENE), selfFacts(false), ...memories(4)] },
];

export function assembleScenario(s: Scenario): AssembledPrompt {
  const persona = s.robot ? (PERSONAS.find((p) => p.id !== "default") ?? DEFAULT_PERSONA) : DEFAULT_PERSONA;
  const signal = { primary_act: s.act, secondary_acts: [], expressed_emotion: "neutral", emotion_intensity: "low", wants_advice: "no", target: "self", age_band: s.band } as never;
  const plan = planFor({ signal, surface: s.robot ? "robot" : "chat", surfaceClass: s.surfaceClass, brevity: false, evidence: { choices: 0, sources: 0, deliverable: false }, companion: { directness: "direct", engagement: persona.engagement }, band: s.band, deferred: false, disclosureWithheld: false } as never);
  const windowItems: ContextItem[] = Array.from({ length: s.windowTurns ?? 0 }, (_, i) => item(`window-${i}`, "window", i % 2 === 0 ? `user turn ${i}: tell me about the plan for the week and what to cook.` : `assistant turn ${i}: Here is a short plan for the week with a few dinner ideas.`));
  return assembleTurnPrompt([...windowItems, ...s.context], s.utterance, persona, plan, signal, s.surfaceClass, [], false, s.topicBlock ?? "", undefined, "", undefined, undefined, s.voiceAllowed ?? false, s.turnShape);
}

export interface BudgetRow { scenario: string; before: number; tail: number; blocks: { id: string; zone: string; tokens: number }[]; total: number; dropped: string[] }

export function measureScenario(s: Scenario): BudgetRow {
  const out = assembleScenario(s);
  const windowTokens = out.messages.slice(1, -1).reduce((n, m) => n + estimateTokens(String(m.content)), 0);
  const blocks: { id: string; zone: string; tokens: number }[] = out.blocks.map((b) => ({ id: b.id, zone: b.zone, tokens: b.tokens }));
  if (windowTokens > 0) blocks.push({ id: "window (not budgeted)", zone: "window", tokens: windowTokens });
  const total = blocks.filter((b) => b.zone !== "window").reduce((n, b) => n + b.tokens, 0);
  return { scenario: s.id, tail: blocks.filter((b) => b.zone === "turn").reduce((n, b) => n + b.tokens, 0), before: total + out.dropped.reduce((n, d) => n + d.tokens, 0), blocks, total, dropped: out.dropped.map((d) => `${d.id}:${d.reason}`) };
}
