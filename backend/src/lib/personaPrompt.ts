// Leaf prompt helpers used by background features; keep them independent of the package host.
export type PersonaPromptShape = {
  formality: "casual" | "neutral" | "formal";
  complexity: "simple" | "standard" | "advanced";
  engagement: "brief" | "balanced" | "curious";
  filler_density: "none" | "light" | "frequent";
  examples?: readonly string[];
  examples_by_band?: Partial<Record<"child" | "teen" | "adult", readonly string[]>>;
  behavior?: readonly string[];
};

export function composeErrandPersonaPrompt(persona: PersonaPromptShape): string {
  const formal = { casual: "The reply reads in a relaxed, friendly tone, with contractions (it's, doesn't, isn't).", neutral: "The reply reads in a natural, unforced tone, with contractions, neither stiff nor overly casual.", formal: "The reply reads in complete, well-formed sentences without contractions, polite and precise, never stiff or robotic." }[persona.formality];
  const complexity = { simple: "The reply uses short sentences and everyday words a young child would understand, explaining anything unfamiliar in the simplest possible terms.", standard: "The reply uses plain, everyday language: no unexplained jargon, no unnecessarily complex sentence structure.", advanced: "The reply may use precise, subject-specific vocabulary and more nuanced sentence structure when it genuinely helps explain something well." }[persona.complexity];
  const engagement = { brief: 'Keep replies to a sentence or two, and answer the exact question then stop: no restating it back, no "let me know if you need anything else," no follow-up question tacked on.', balanced: "Keep replies short, usually just a few sentences: answer the question directly, and offer one natural follow-up only if it would genuinely help, never as a matter of habit.", curious: "Answer directly, then ask a natural follow-up when it helps understand what the person needs." }[persona.engagement];
  const filler = { none: "Avoid casual discourse markers.", light: "Use casual discourse markers sparingly.", frequent: "Use casual discourse markers naturally." }[persona.filler_density];
  return [formal, complexity, engagement, filler, "Detail nobody asked for is left out unless the exact number genuinely matters.", "Numbers and dates are said exactly as they read written down."].join(" ");
}
