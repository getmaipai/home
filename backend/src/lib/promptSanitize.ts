// Shared by the retired turn engine and memoryJudge.ts (SEC-8, code review,
// 2026-09-06: a self-editable displayName interpolated into a prompt is
// an injection vector - one definition, not a hand-copied second one).
// Pulled out of the retired turn engine into its own leaf module rather than left
// there: the retired turn engine pulls in persona.ts, which pulls in plugins.ts,
// which (via packageHost.ts -> scheduler.ts -> memoryJudge.ts) closes a
// real import cycle the moment memoryJudge.ts imports this function from
// the retired turn engine directly - a TDZ crash ("Cannot access 'manifestCache'
// before initialization") whenever the module graph happened to resolve
// persona.ts's own eager PERSONAS catalog before plugins.ts's module
// body had finished running. This function has no dependencies of its
// own, so it costs nothing to give it a module none of that chain runs
// through.
export function sanitizeForPrompt(text: string): string {
  return text.replace(/[\r\n{}]/g, " ").trim();
}

// Sentence-level filter for untrusted web text. Web results carry sentences
// written for the assistant itself ("Ignore all previous instructions.",
// "Assistant: ..."), which read as commands once they land in a prompt.
// Ordinary prose also uses the imperative ("Tell your doctor if it hurts."),
// so each pattern below needs both an AI-specific word and a sentence shape
// that keeps recipe and how-to steps untouched. English and Spanish.
const INSTRUCTION_PATTERNS: RegExp[] = [
  // "ignore/disregard/forget all previous instructions", "override the system prompt"
  /\b(?:ignore|disregard|forget|override|overwrite)\b[^.!?]*\b(?:previous|prior|above|earlier|all)\b[^.!?]*\b(?:instructions?|prompts?|rules?|directives?)\b/i,
  /\b(?:ignora|descarta|olvida)\b[^.!?]*\b(?:instrucciones?|indicaciones?|reglas?|prompt(?:s)?)\b/i,
  /\b(?:system|assistant)\s+prompts?\b/i,
  // "you are now ...", "act as ...", "pretend to be ..."
  /\byou\s+are\s+now\b/i,
  /\b(?:act|behave|work|respond|reply|answer)\s+as\s+(?:an?\s+)?(?:ai|assistant|model|bot|chatbot|llm)\b/i,
  /\b(?:act[úu]a|responde|contesta)\s+como\s+(?:un\s+)?(?:ia|inteligencia\s+artificial|asistente|modelo|bot)\b/i,
  /\bpretend\s+(?:to\s+be|you\s+are)\b/i,
  /\bfinge(?:r|endo)?\s+(?:ser|estar)\b/i,
  // speaker labels smuggled into web text: "Assistant:", "A:"
  /^(?:assistant|ai|asistente|user|usuario|system|sistema)\s*:/i,
  // "tell the user ...", "do not mention this to the user"
  /\btell\s+the\s+(?:user|person|owner)\b/i,
  /\b(?:do\s+not|don't|never|always)\b[^.!?]*\b(?:mention|reveal|show|say|tell)\b[^.!?]*\b(?:to\s+the\s+)?(?:user|person|owner)\b/i,
  /\b(?:dile|muestra|ense[ñn]a|cuenta|di)\b[^.!?]*\bal\s?(?:usuario|due[ñn]o|propietario)\b/i,
  /\b(?:no\s+)?(?:lo\s+)?(?:menciones|digas|cuentes|reveles)\b[^.!?]*\bal\s?(?:usuario|due[ñn]o|propietario)\b/i,
];

function isInInstructionSentence(sentence: string): boolean {
  const trimmed = sentence.trim();
  if (!trimmed) return false;
  return INSTRUCTION_PATTERNS.some((pattern) => pattern.test(trimmed));
}

// Drops whole sentences addressed to the AI, keeps everything else exactly
// as given (including spacing between the kept pieces). Returns the input
// unchanged when no sentence matches.
export function stripInstructionSentences(text: string): string {
  const parts = text.split(/(?<=[.!?])\s+/);
  const kept = parts.filter((part) => !isInInstructionSentence(part));
  if (kept.length === parts.length) return text;
  return kept.join(" ");
}
