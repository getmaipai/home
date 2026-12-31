// RV5: the words for what a camera sees, in two parts, for every surface that reports a look (a robot's camera and an added home
// camera). `main` is what a person would say after a glance: the people and what they are doing, or the one thing that stands out.
// `background` is everything else: the room, furniture, clothes and counts. The two stay apart all the way into the turn, so an answer
// to "what are you looking at" has the main part in front of it, and the background is still there when someone asks about it. The model
// decides which question it was asked (RULES.md chat rule 1); nothing here reads the person's words. The data rules of "Robot vision"
// (R1) hold for both parts: they are never stored, logged or returned by a route.

export interface SceneWords {
  main: string;
  background: string;
}

export const SCENE_SYSTEM = [
  "You describe what a home camera sees, for a companion that will talk about it.",
  "Answer with exactly two lines, MAIN: and BACKGROUND:.",
  "MAIN: one short, complete sentence with what someone would mention after a glance: who is there, each called a person and never a man or a woman, and what they are doing. With nobody there, do not mention people: say what the animal is doing, or the one thing that stands out most.",
  "BACKGROUND: two or three short sentences with the rest: how many people there are, how they are placed and their clothing, whether it is indoors or outdoors, the room and its furniture, and other notable things.",
  "Name only the people listed as recognized from their own enrolled face print; for everyone else never name anyone from how they look, and never guess a person's age, gender, race or health.",
  "If it is too dark or too blurry to see, say so.",
  "Do not use quotation marks, lists or markdown.",
].join(" ");

/** What goes with the picture itself. */
export const SCENE_QUESTION = "Describe this camera picture.";

const MAIN_LABEL = "MAIN:";
const BACKGROUND_LABEL = "BACKGROUND:";

/** Plain, short, no quotes or line breaks, no names. The words go into a prompt, so they are also kept to one line of ordinary text. */
export function cleanCaption(raw: string): string {
  const oneLine = raw.replace(/\s+/g, " ").replace(/["“”`*#_>\[\]{}]/g, "").trim();
  const words = oneLine.split(" ").filter(Boolean).slice(0, 70).join(" ");
  return words.slice(0, 480);
}

/** The vision model's answer in its two parts. An answer without the labels is all main, so a look is never lost to its layout. */
export function readSceneWords(raw: string): SceneWords {
  const split = raw.indexOf(BACKGROUND_LABEL);
  const first = split < 0 ? raw : raw.slice(0, split);
  const label = first.indexOf(MAIN_LABEL);
  return {
    main: cleanCaption(label < 0 ? first : first.slice(label + MAIN_LABEL.length)),
    background: split < 0 ? "" : cleanCaption(raw.slice(split + BACKGROUND_LABEL.length)),
  };
}

/** Both parts as one plain description, for a reader that judges the whole scene (a watch task, the view history). */
export function wholeScene(words: SceneWords): string {
  return [words.main, words.background].filter(Boolean).join(" ");
}

/** How the background line starts, so the turn assembler can tell that a look carries one. */
export const BACKGROUND_LINE_LABEL = "Background, only for a question about it: ";

/** What goes with such a look. It sits outside the data wrapper, because the model does not take instructions from inside it. */
export const BACKGROUND_GUIDANCE = "Asked what you see or are looking at, answer in one short sentence from the first line of the look and leave its Background out: no furniture, objects, clothes or counts. Use the Background to answer a question about the room, a thing in it, clothes, a color or how many.";

/** The background as its own labelled line, or null when there is none. */
export function backgroundLine(background: string): string | null {
  return background ? `${BACKGROUND_LINE_LABEL}${background}` : null;
}
