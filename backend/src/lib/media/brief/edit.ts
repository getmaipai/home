import { emptyBrief, parseMediaBrief, type MediaBrief } from "./schema";
import { parseWords, type EditTarget, type ParseCast } from "./parse";

export interface EditBriefInput { words: string; media: "picture" | "video"; chosen?: ParseCast[]; answer?: string; lane: "child" | "teen" | "adult" | "general"; language?: string }
export interface EditBriefResult { brief: MediaBrief; reading: string | null; pending: boolean }

const options = {
  cooler: ["Cooler colors", "A more stylish look", "Faster and punchier"],
  vague: ["Make it clearer", "Fix the light", "Fix the framing"],
  timing: ["First 2 seconds", "First 5 seconds", "Let me pick on the timeline"],
  person: ["Pick from my people", "Upload a photo"],
} as const;
const answers: Record<string, EditTarget> = {
  "cooler colors": "color", "a more stylish look": "style", "faster and punchier": "pace",
  "make it clearer": "sharpness", "fix the light": "light", "fix the framing": "framing",
};
const keepFor: Record<EditTarget, string[]> = {
  light: ["the person", "pose", "framing", "background"],
  color: ["the person", "pose", "framing", "shapes and objects"],
  object: ["face", "hair shape", "pose", "background"],
  background: ["the person", "pose", "framing", "background"],
  sharpness: ["the person", "pose", "framing", "colors"],
  framing: ["the person", "colors", "light"],
  style: [], timing: ["the rest of the clip"], person: ["scene", "action", "camera"], pace: ["people", "action", "framing"],
};
function keepList(target: EditTarget, media: "picture" | "video"): string[] {
  if (target === "style") return media === "video" ? ["people", "action", "framing", "sound"] : ["the person", "pose", "framing"];
  const list = [...keepFor[target]];
  if (target === "background") return ["the person", "pose", "framing"];
  return list;
}
function join(items: string[]): string { return items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`; }
function questionFor(target: EditTarget | null, words: string, parsed: ReturnType<typeof parseWords>, chosen: ParseCast[], answer?: string) {
  if (target === null) return /\bcooler\b/i.test(words) ? { text: "What kind of cooler?", options: [...options.cooler] } : { text: "What should change?", options: [...options.vague] };
  if (target === "timing" && parsed.seconds === null) return { text: "How much should go?", options: [...options.timing] };
  if (target === "person" && parsed.castMatches.length === 0 && chosen.length === 0 && !answer) return { text: "Which one do you mean?", options: [...options.person] };
  return null;
}
function readingFor(target: EditTarget, words: string, brief: MediaBrief): string {
  const lower = words.toLowerCase();
  let what: string;
  switch (target) {
    case "light": what = /\bbrighter\b/.test(lower) ? "Brighter light." : /\bdarker\b/.test(lower) ? "Darker light." : "A change of light."; break;
    case "color": what = /\b(?:cool|cold|colder|cooler)\w*\b/.test(lower) ? "Cooler colors." : /\bwarm\w*\b/.test(lower) ? "Warmer colors." : "A change of color."; break;
    case "object": { const phrase = /\b(?:take off|remove|delete)\s+(?:the\s+|a\s+|an\s+|his\s+|her\s+|their\s+)?(.+)/i.exec(words)?.[1]?.replace(/[.!?].*$/u, "").trim(); const noun = phrase?.split(/\s+/u).at(-1); what = noun ? `Remove the ${noun.replace(/s$/u, "")}.` : "Change that object."; break; }
    case "background": what = "A new background."; break;
    case "sharpness": what = "A clearer picture."; break;
    case "framing": what = "A closer or wider frame."; break;
    case "style": what = "A new look."; break;
    case "timing": what = "Trim the start."; break;
    case "person": what = "Put the new person in."; break;
    case "pace": what = "A different pace."; break;
  }
  const keep = brief.edit?.keep ?? [];
  return `${what} Everything else stays: ${join(keep)}.`;
}

export function buildEditBrief(input: EditBriefInput): EditBriefResult {
  const chosen = input.chosen ?? [];
  const parsed = parseWords({ words: input.words, surface: "edit", cast: chosen });
  let target = parsed.editTarget;
  let answer = input.answer?.trim() ?? "";
  const lowerAnswer = answer.toLocaleLowerCase("en-US");
  const pendingQuestion = questionFor(target, input.words, parsed, chosen, answer || undefined);
  let question = pendingQuestion;
  let op = "change";
  if (pendingQuestion && answer) {
    if (pendingQuestion.options.some((option) => option.toLocaleLowerCase("en-US") === lowerAnswer)) {
      if (pendingQuestion.options[0] === options.timing[0] || pendingQuestion.options[0] === options.timing[1]) {
        if (answer === "Let me pick on the timeline") question = pendingQuestion;
        else { target = "timing"; op = answer === "First 5 seconds" ? "trim_start:5" : "trim_start:2"; question = null; }
      } else { target = answers[lowerAnswer] ?? target; question = null; }
    } else if (lowerAnswer === "skip" || lowerAnswer === "skip, you choose") {
      const firstOption = pendingQuestion.options[0];
      target = firstOption === "Cooler colors" ? "color" : firstOption === "First 2 seconds" ? "timing" : firstOption === "Make it clearer" ? "sharpness" : target;
      if (firstOption === "First 2 seconds") op = "trim_start:2";
      question = null;
    }
  }
  const brief = emptyBrief({ surface: "edit", words: input.words, lane: input.lane, language: input.language ?? parsed.verbatim.language });
  brief.verbatim = parsed.verbatim;
  if (target) {
    const keep = keepList(target, input.media);
    brief.edit = { op, target_aspect: target, amount: /\b(?:slightly|a bit|a little|subtle|tiny)\b/i.test(input.words) ? "light" : /\b(?:very|much|way more|completely|a lot)\b/i.test(input.words) ? "strong" : "moderate", keep, source_ref: null };
  }
  brief.question = question ? { asked: true, text: question.text, options: question.options, answer: answer || null } : null;
  const pending = Boolean(question?.text === "Let me pick on the timeline" || (question && (!answer || lowerAnswer === "let me pick on the timeline")));
  if (!target || pending) return { brief, reading: null, pending: true };
  const reading = readingFor(target, input.words, brief);
  brief.readable.text = reading;
  return { brief, reading, pending: false };
}

function actionFor(target: EditTarget, words: string): string {
  const lower = words.toLowerCase();
  switch (target) {
    case "light": return /\bbrighter\b/.test(lower) ? "Make the light brighter" : /\bdarker\b/.test(lower) ? "Make the light darker" : "Change the light";
    case "color": return /\b(?:cool|cold|colder|cooler)\w*\b/.test(lower) ? "Make the colors cooler" : /\bwarm\w*\b/.test(lower) ? "Make the colors warmer" : "Change the colors";
    case "object": { const noun = /\b(?:take off|remove|delete)\s+(?:the\s+|a\s+|an\s+|his\s+|her\s+|their\s+)?(.+)/i.exec(words)?.[1]?.replace(/[.!?].*$/u, "").trim().split(/\s+/u).at(-1)?.replace(/s$/u, ""); return noun ? `Remove the ${noun}` : "Change the object"; }
    case "background": return "Change the background";
    case "sharpness": return "Make the picture clearer";
    case "framing": return "Adjust the framing";
    case "style": return "Give it a new look";
    case "person": return "Swap in the new person";
    default: return target === "timing" ? "Trim the start" : "Change the pace";
  }
}
export function instructionFor(brief: MediaBrief): string {
  const parsed = parseMediaBrief(brief);
  if (!parsed.ok || brief.surface !== "edit" || !brief.edit?.target_aspect || !brief.edit.keep.length || brief.question?.asked) return "";
  return `${actionFor(brief.edit.target_aspect as EditTarget, brief.verbatim.words)}, keeping ${join(brief.edit.keep)} the same.`;
}
export function videoChangeFor(brief: MediaBrief): { change: string; words?: string } | null {
  if (brief.surface !== "edit" || !brief.edit?.target_aspect || !brief.edit.keep.length || brief.question?.asked) return null;
  const mapping: Partial<Record<EditTarget, string>> = { color: "grade", light: "grade", style: "film_look", timing: "trim", person: "swap", pace: "speed", framing: "reframe" };
  const change = mapping[brief.edit.target_aspect as EditTarget];
  if (!change) return null;
  const result: { change: string; words?: string } = { change };
  if (brief.edit.target_aspect === "timing") result.words = brief.verbatim.words;
  return result;
}
export function argsWithEditBrief(args: Record<string, unknown>, media: "picture" | "video"): Record<string, unknown> {
  const clean = { ...args }; const raw = clean.brief; delete clean.brief;
  try {
    const parsed = parseMediaBrief(raw);
    if (!parsed.ok || parsed.brief.surface !== "edit" || !parsed.brief.edit?.target_aspect || !parsed.brief.edit.keep.length || parsed.brief.question?.asked) return clean;
    if (media === "picture") return { ...clean, prompt: instructionFor(parsed.brief) };
    const change = videoChangeFor(parsed.brief);
    if (!change || clean.change !== undefined) return clean;
    return { ...clean, ...change };
  } catch { return clean; }
}
