export type Voiceprint = number[];

export const MATCH = 0.6;
export const BACKGROUND_HITS = 2;

const STOP_PHRASES = ["hold on", "stop", "wait", "quiet", "enough", "pause"];
const MAX_PARTNERS = 4;
const MAX_BACKGROUND = 8;
const SUSTAINED_MS = 1200;

export interface Heard {
  text: string;
  sustainedMs: number;
  print: Voiceprint | null;
}

export interface PartnerState {
  partners: Voiceprint[];
  background: { print: Voiceprint; hits: number }[];
}

export function similarity(a: Voiceprint, b: Voiceprint): number {
  if (a.length === 0 || b.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    normA += a[i]! * a[i]!;
    normB += b[i]! * b[i]!;
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

export function newState(wakePrint: Voiceprint | null): PartnerState {
  return {
    partners: wakePrint ? [wakePrint] : [],
    background: [],
  };
}

function matches(print: Voiceprint | null, other: Voiceprint): boolean {
  return print !== null && similarity(print, other) >= MATCH;
}

function wholeWord(text: string, name: string): boolean {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`\\b${escaped}\\b`, "i").test(text);
}

function isStopWordsOnly(text: string): boolean {
  let rest = text.toLowerCase().replace(/[^a-z\s]/g, " ");
  for (const phrase of STOP_PHRASES) {
    rest = rest.split(phrase).join(" ");
  }
  return rest.trim().length === 0;
}

function addPartner(state: PartnerState, print: Voiceprint): PartnerState {
  if (state.partners.some((p) => similarity(p, print) >= MATCH)) return state;
  const partners = [...state.partners, print];
  while (partners.length > MAX_PARTNERS) partners.shift();
  return { ...state, partners };
}

function removeMatchingBackground(state: PartnerState, print: Voiceprint): PartnerState {
  const background = state.background.filter((entry) => similarity(entry.print, print) < MATCH);
  return { ...state, background };
}

export function decide(
  state: PartnerState,
  heard: Heard,
  name: string,
): { action: "take" | "ignore"; reason: string; state: PartnerState } {
  const { text, sustainedMs, print } = heard;

  // Rule 1: the partner's name was said out loud.
  if (wholeWord(text, name)) {
    let next = removeMatchingBackground(state, print ?? []);
    if (print) next = addPartner(next, print);
    return { action: "take", reason: "name", state: next };
  }

  // Rule 2: the voice already belongs to a known partner.
  if (print && state.partners.some((p) => matches(print, p))) {
    const next = removeMatchingBackground(state, print);
    return { action: "take", reason: "partner", state: next };
  }

  // Rule 3: this voice is a known background source with enough history.
  if (print) {
    const entry = state.background.find((e) => similarity(e.print, print) >= MATCH);
    if (entry && entry.hits >= BACKGROUND_HITS) {
      return { action: "ignore", reason: "background", state };
    }
  }

  // Rule 4: only stop words were heard.
  if (isStopWordsOnly(text)) {
    return { action: "take", reason: "stop", state };
  }

  // Rule 5: long enough speech takes the floor.
  if (sustainedMs >= SUSTAINED_MS) {
    return { action: "take", reason: "sustained", state };
  }

  // Rule 6: short utterance from an unknown voice goes to background memory.
  let background = state.background;
  if (print) {
    const index = background.findIndex((e) => similarity(e.print, print) >= MATCH);
    if (index >= 0) {
      background = background.map((e, i) => (i === index ? { ...e, hits: e.hits + 1 } : e));
    } else {
      background = [...background, { print, hits: 0 }];
      while (background.length > MAX_BACKGROUND) background.shift();
    }
  }
  return { action: "ignore", reason: "short", state: { ...state, background } };
}
