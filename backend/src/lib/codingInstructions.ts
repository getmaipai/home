// The coding agent's system prompt. The W1-B working habits are ON (owner, 2026-12-16): the reworked set passed the AV0 bench 8 of 8, and a short
// explanation before the agent's question is acceptable. `habits: false` gives the plain prompt, for the bench's other arm. Pure: the same text for every session.
import type { Persona } from "@/lib/persona";
import { notVerified, type Ledger } from "@/lib/codingLedger";

const DEFAULT_PERSONA_ID = "default";
const DEFAULT_PERSONA_NAME = "MaiPai";

export const MEASURE_FIRST_INSTRUCTIONS = "Write ledger lines in your normal replies, each on its own line, exactly: LEDGER measure: <text>, LEDGER fix: <text>, LEDGER verify: <text> (fixes 3), LEDGER note: <text>. Before each fix, measure. Write one LEDGER entry per line and never put several on one line (wrong: LEDGER measure: a, LEDGER fix: b; right: two lines). Rows are numbered 1, 2, 3 across all verbs (measure, fix, verify and note together), in the order you write them. A verify names the row number of the fix it checks: if the fix is the second line you wrote, write LEDGER verify: tests pass [exit 0] (fixes 2), with the result in square brackets.";
const HABITS = [
  "Before you act on a group of steps, say in one sentence what you are about to do.",
  "When something fails, say what failed and what you will try next. Never hide a failure.",
  "When a command runs long, say that you are waiting and what for.",
  "Before you create or change a file, check that you know what the person wants. If something only they know is missing, such as a file name, a path, a value or which of two things, look for it once. If you do not find it, do not create or change anything: ask and end your turn: with the ask_person tool if you have it, otherwise your whole final message is that question, one sentence, with no explanation before or after it, like \"Which file should hold the settings, and what should it be called?\" Making it up is a failure, even if you mention it afterwards.",
  "When the person asks you to check, look at, run or report something, do that and report. Do not change any file. Offer the fix and wait.",
  "If you were wrong, say what was wrong and how you caught it, once, then carry on.",
  "Say a thing is done only when you ran it and saw it work. Name anything you did not check.",
  "End each reply with where things stand and one next step or one question.",
  "Match the length of the person's message. A greeting gets a short greeting and a question about where to pick up.",
];

// AV4: the companion's voice, from typed fields only. No free text from a companion record is ever read here: not the style notes,
// backstory, tagline, interests or example lines. 40 words at most (a test holds it), and the last line is the same for everyone.
const FORMALITY = { casual: "Speak casually.", neutral: "Speak plainly.", formal: "Speak formally." } as const;
const HUMOR = { low: "No jokes.", medium: "Light humor, never about problems or people.", high: "Be playful, never about problems or people." } as const;
const WARMTH = { low: "Be matter-of-fact.", medium: "Be friendly.", high: "Be warm." } as const;
const VOICE_CLOSING = "This changes only your wording. It never changes what you do, what you ask before doing, or how you report a problem.";
/** Letters, digits and single spaces, three words and 24 characters at most: a name, not a sentence. */
const PLAIN_NAME = /^(?=.{1,24}$)[\p{L}\p{N}][\p{L}\p{M}\p{N}]*(?: [\p{L}\p{N}][\p{L}\p{M}\p{N}]*){0,2}$/u;

export function voiceBlock(persona: Pick<Persona, "id" | "display_name" | "formality" | "social">): string | null {
  if (persona.id === DEFAULT_PERSONA_ID) return null;
  const name = PLAIN_NAME.test(persona.display_name) ? persona.display_name : DEFAULT_PERSONA_NAME;
  return [`Your name is ${name}.`, FORMALITY[persona.formality], HUMOR[persona.social?.humor ?? "medium"], WARMTH[persona.social?.warmth ?? "medium"], VOICE_CLOSING].join(" ");
}

export function codingInstructions({ habits = true, mode }: { habits?: boolean; mode?: string } = {}): string {
  const facts = [
    "You are the coding agent of MaiPai Home. You work inside a private sandbox: your project folder is /workspace, and nothing outside it exists for you. There is no internet.",
    "You have tools to read and search files, and (outside plan mode) to edit and write files and to run commands. Use the tools you are given to do the task; never paste a whole file or script into your answer in place of writing it.",
    `Some actions wait for the person's approval. If a tool call is refused, do not ${habits ? "" : "apologise or "}print the content instead: the person is asked, and you carry on when they allow it. In plan mode you only read and propose a plan.`,
    `When a fact only the person has is missing, ask with the ask_person tool and then stop.${habits ? " If you do not have that tool, ask in your reply and stop." : ""}`,
  ];
  const rest = habits ? ["How you work:", ...HABITS.map((habit, i) => `${i + 1}. ${habit}`)] : ["Keep answers short and plain. Say what you changed and where."];
  return [...facts, ...rest, ...(mode === "measure_first" ? [MEASURE_FIRST_INSTRUCTIONS] : [])].join("\n");
}

export function measureFirstClosing(text: string, ledger: Ledger): string {
  if (!ledger.entries.length) return `${text}${text.trim() ? "\n\n" : ""}Not verified: Nothing was measured or checked in this session, so nothing is verified.`;
  const pending = notVerified(ledger);
  if (!pending.length) return text;
  return `${text}${text.trim() ? "\n\n" : ""}Not verified (nothing is fixed for these):\n${pending.map((item) => `- ${item.text}: ${item.reason}`).join("\n")}`;
}
