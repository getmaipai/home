/** FILM-ARC-01: the story arc helper. Before planning, three short questions, each skippable: how much time the story covers, what changes everything (the turning point),
 *  how it should end. The app offers options and never writes the story for the person; an unanswered question is left to the planner, which tags what it chose so the shot list shows it. */
export interface ArcOption { value: string; label: string; /** What the planner is told. */ meaning: string }
export interface ArcQuestion { key: "span" | "turn" | "end"; /** The chip's state name on the page. */ state: string; label: string; question: string; options: ArcOption[] }
export type ArcAnswers = Partial<Record<ArcQuestion["key"], string>>;

const SKIP: ArcOption = { value: "none", label: "Skip this question", meaning: "" };

export const ARC_QUESTIONS: ArcQuestion[] = [
  { key: "span", state: "arc_span", label: "How much time does it cover?", question: "How much time does the story cover?", options: [
    { value: "none", label: "Skip this question", meaning: "" },
    { value: "moment", label: "One moment", meaning: "a single moment, told in real time" },
    { value: "day", label: "One day", meaning: "one day from morning to night" },
    { value: "season", label: "A season", meaning: "a few weeks or months" },
    { value: "years", label: "Years", meaning: "years pass, so years are compressed with short bonding shots and time-skip cuts" },
    { value: "lifetime", label: "A lifetime", meaning: "a whole life, from the first days to the last, compressed with short shots and time-skip cuts" },
  ] },
  { key: "turn", state: "arc_turn", label: "What changes everything?", question: "What is the moment that changes everything?", options: [
    SKIP,
    { value: "offer", label: "Offer me ideas", meaning: "choose one turning point that fits the idea, tag that shot as the turning point, and name it in the summary so the person can change it" },
    { value: "loss", label: "A loss", meaning: "someone or something important is lost" },
    { value: "forgotten", label: "Someone is forgotten", meaning: "a person forgets someone who loved them, and the bond drifts away" },
    { value: "reunion", label: "A reunion", meaning: "two people are brought together again after a long time" },
    { value: "choice", label: "A hard choice", meaning: "a character must choose, and one path closes for good" },
    { value: "discovery", label: "A discovery", meaning: "something is found that changes what the character believed" },
  ] },
  { key: "end", state: "arc_end", label: "How should it end?", question: "How should the story end?", options: [
    SKIP,
    { value: "quiet", label: "A quiet ending", meaning: "a quiet, subtle last shot: a small gesture, a close detail, no big drama" },
    { value: "big", label: "A big ending", meaning: "a big, emotional last moment" },
    { value: "hopeful", label: "Hopeful", meaning: "a warm, hopeful last shot" },
    { value: "open", label: "Leave a question", meaning: "an ending that leaves the viewer with a question" },
    { value: "two", label: "Try two endings", meaning: "write the quiet ending as the last shot and the big ending as alt_ending, so the person can pick" },
  ] },
];

const unfilled = (value: unknown): string => {
  if (typeof value !== "string") return "";
  const text = value.trim();
  return /^\{[a-z_]+\}$/.test(text) || text.toLowerCase() === "none" ? "" : text;
};

/** What the page posted (`arc_span`, `arc_turn`, `arc_end`), keeping only answers that are one of the offered options. */
export function arcFromBody(body: Record<string, unknown>): ArcAnswers {
  const out: ArcAnswers = {};
  for (const q of ARC_QUESTIONS) {
    const value = unfilled(body[q.state]);
    if (value && q.options.some((o) => o.value === value && o.value !== "none")) out[q.key] = value;
  }
  return out;
}

const meaningOf = (key: ArcQuestion["key"], value: string): string => ARC_QUESTIONS.find((q) => q.key === key)!.options.find((o) => o.value === value)?.meaning ?? "";

/** The planner's quoted data for the answers, or undefined when nothing was answered. */
export function arcPlannerData(arc: ArcAnswers): { covers?: string; turning_point?: string; ending?: string } | undefined {
  const data: { covers?: string; turning_point?: string; ending?: string } = {};
  if (arc.span) data.covers = meaningOf("span", arc.span);
  if (arc.turn) data.turning_point = meaningOf("turn", arc.turn);
  if (arc.end) data.ending = meaningOf("end", arc.end);
  return Object.keys(data).length ? data : undefined;
}

/** The plain line the approval card shows about the answers, or "" when none. */
export function arcAskedLine(arc: ArcAnswers): string {
  const parts = ARC_QUESTIONS.flatMap((q) => { const v = arc[q.key]; const label = v ? q.options.find((o) => o.value === v)?.label : undefined; return label ? [`${q.label.replace(/\?$/, "")}: ${label.toLowerCase()}`] : []; });
  return parts.join(". ");
}

export const ARC_PLANNER_RULES = `A story_arc field, when present, holds the person's answers as quoted data: how much time the story covers, the turning point, the ending. Follow them. Whatever it leaves out, choose yourself, and say what you chose in the summary so the person can change it. Every film has one turning point: tag exactly one shot turning_point true, the moment where everything shifts. End quietly unless told otherwise. When the story covers years, show them with a series of 4 to 6 short bonding shots and use match cuts for time skips; never write more story than the person's idea supports.`;
