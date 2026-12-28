// REPLY-FILLER-01 (docs/BACKLOG.md): the guard behind the prompt that keeps AI-assistant filler out of the robot's spoken replies. It cuts three
// things the robot's own model adds: a praise or validation opener ("Great question!", "Absolutely!") or a self-reference as an AI before the
// answer; an offer tacked on after a real answer ("Is there anything else", "Let me know if", "Would you like me to"); and a second reassurance
// when the reply already gave one. It never reads what the person said and never decides what anything means: it matches the robot's OWN output
// against closed, exact phrase families (RULES-AND-LEARNED-COMPONENTS: a deterministic rule on output wording, outside the safety, consent and
// privacy paths, with a counter per kind on the turn log and a corpus row, tests/replyFiller.test.ts). English and Spanish only; another
// language passes through untouched.
//
// Streaming: text comes in pieces. A sentence that cannot be one of these is released at once, with no wait. A sentence that might be one is held
// until it ends (at most one sentence), then judged. A closing offer is held until the next sentence arrives (then it was not the end and is kept)
// or the reply ends (then it is dropped). If everything would be dropped, the original reply is released whole: this module never makes an empty reply.

export type FillerKind = "opener" | "ai_self" | "closer" | "reassurance";

type Rule = { re: RegExp; why: string };
const rules = (list: [RegExp, string][]): Rule[] => list.map(([re, why]) => ({ re, why }));

// Whole sentence is only praise or agreement: dropped when the reply goes on. Each pattern is anchored on both ends.
const OPENER_ONLY: Rule[] = rules([
  [/^(that'?s|that is|what) (a |an )?(really |such |very )?(great|good|excellent|wonderful|fantastic|interesting|fascinating|thoughtful|insightful|lovely) (question|point|idea|observation)[.!]*$/i, "praises the question instead of answering it"],
  [/^(great|good|excellent|fantastic|interesting|fascinating|wonderful|lovely|nice) (question|point|one)[.!]*$/i, "praises the question instead of answering it"],
  [/^i (really )?(love|like) (that|this)( question| idea)?[.!]*$/i, "validation opener"],
  [/^(absolutely|certainly|definitely|of course|sure thing|you bet)[.!]*$/i, "assistant-style eagerness before the answer"],
  [/^¡?(buena|excelente|gran|muy buena) (pregunta|idea|punto)[.!]*$/i, "praises the question instead of answering it"],
  [/^¡?es una (muy )?(buena|excelente|gran) (pregunta|idea)[.!]*$/i, "praises the question instead of answering it"],
  [/^¡?(claro|por supuesto|desde luego|absolutamente|con mucho gusto|claro que sí)[.!]*$/i, "assistant-style eagerness before the answer"],
  [/^¡?me (encanta|gusta) (eso|esa idea|esa pregunta)[.!]*$/i, "validation opener"],
  [/^i('?m| am) just an? (ai|ai assistant|assistant|language model|virtual assistant)[.!]*$/i, "calls itself an AI or assistant"],
  [/^soy solo una? (ia|inteligencia artificial|asistente)[.!]*$/i, "calls itself an AI or assistant"],
]);

// Joined to the answer in one sentence: the opener is cut and the rest is capitalized.
const OPENER_PREFIX: Rule[] = rules([
  [/^(that'?s|that is) (a |an )?(really |such |very )?(great|good|excellent|wonderful|fantastic|interesting|fascinating) (question|point|idea)[,!.:;]\s+(?=\S)/i, "praises the question instead of answering it"],
  [/^(great|good|excellent|fantastic) (question|point)[,!.:;]\s+(?=\S)/i, "praises the question instead of answering it"],
  [/^(absolutely|certainly|definitely|of course)[,!.:;]\s+(?=\S)/i, "assistant-style eagerness before the answer"],
  [/^¡?(buena|excelente|gran) (pregunta|idea)[,!.:;]\s+(?=\S)/i, "praises the question instead of answering it"],
  [/^¡?(claro|por supuesto|desde luego|absolutamente)[,!.:;]\s+(?=\S)/i, "assistant-style eagerness before the answer"],
]);
const AI_PREFIX: Rule[] = rules([
  [/^as an? (ai|artificial intelligence|language model|ai assistant|virtual assistant)[,:]?\s+(?=\S)/i, "calls itself an AI or assistant"],
  [/^como (una? )?(ia|inteligencia artificial|asistente( virtual)?|modelo de lenguaje)[,:]?\s+(?=\S)/i, "calls itself an AI or assistant"],
]);

// An offer or check-in that is not an answer. Held until the reply ends; dropped only when real content came before it.
const CLOSER: Rule[] = rules([
  [/^(is there )?anything (else|more)\b/i, "asks whether more is wanted"],
  [/^let me know (if|whenever|when|what|how|anytime)\b/i, "invites a follow-up"],
  [/^(would|do) you (like|want) me to\b/i, "offers more work"],
  [/^how (does|do) (that|this|it) sound\b/i, "asks for approval"],
  [/^(do you )?want to (hear|know|learn) (more|another)\b/i, "offers more"],
  [/^does (that|this|it) (help|make sense)\b/i, "checks in"],
  [/^is (that|this|it) (helpful|clear|okay|ok)\b/i, "checks in"],
  [/^feel free to\b/i, "invites a follow-up"],
  [/^don'?t hesitate to\b/i, "invites a follow-up"],
  [/^(i )?hope (that|this|it) helps\b/i, "sign-off"],
  [/^(i'?m )?(always )?(happy|glad) to help\b/i, "sign-off"],
  [/^i'?m here to help\b/i, "assistant self-description"],
  [/^(please )?(just )?(ask|tell) me (if|anytime|whenever)\b/i, "invites a follow-up"],
  [/^¿?(hay )?algo más\b/i, "asks whether more is wanted"],
  [/^(av[ií]same|d[ií]me|h[aá]zmelo saber) (si|cuando|lo que)\b/i, "invites a follow-up"],
  [/^¿?(te gustar[ií]a|quieres|quisieras) que\b/i, "offers more work"],
  [/^¿?(c[oó]mo|qu[eé]) te (suena|parece)\b/i, "asks for approval"],
  [/^¿?quieres (saber|o[ií]r|escuchar) m[aá]s\b/i, "offers more"],
  [/^no dudes en\b/i, "invites a follow-up"],
  [/^espero que (te sirva|eso ayude|esto ayude|te ayude)\b/i, "sign-off"],
  [/^estoy aqu[ií] para ayudar\b/i, "assistant self-description"],
]);

// Comfort. The first one is kept; a second one in the same reply is dropped.
const REASSURANCE: Rule[] = rules([
  [/^i'?m (always |right |just )?here (for you|if you need|whenever|with you|to listen)\b/i, "reassurance"],
  [/^you('?ve| have) got this\b/i, "reassurance"],
  [/^(don'?t|do not) worry\b/i, "reassurance"],
  [/^you('?re| are) not alone\b/i, "reassurance"],
  [/^(everything|it) (will|is going to|'?s going to) be (ok|okay|fine|alright)\b/i, "reassurance"],
  [/^estoy aqu[ií] (para ti|contigo|si me necesitas)\b/i, "reassurance"],
  [/^no te preocupes\b/i, "reassurance"],
  [/^todo va a estar bien\b/i, "reassurance"],
  [/^no est[aá]s sol[oa]\b/i, "reassurance"],
]);

// What a sentence that might be filler starts with. A sentence whose start can be none of these is released at once.
const LEADS = [
  "great", "good", "excellent", "fantastic", "interesting", "fascinating", "wonderful", "lovely", "nice", "absolutely", "certainly", "definitely", "of course", "sure thing", "you bet",
  "what a", "that's", "that is", "i love", "i like", "i really", "i hope", "i'm just", "i am just", "i'm here", "i'm always", "i'm happy", "i'm glad", "i'm right", "as an", "is there", "is that", "is this", "is it", "anything", "let me", "would you", "do you want", "do you like",
  "how does", "how do", "want to", "does that", "does this", "does it", "feel free", "don't", "do not", "please", "happy to", "you've", "you have", "you're not", "you are not", "everything", "it will", "it's going", "it is going", "ask me", "tell me", "just ask", "just tell",
  "buena", "excelente", "gran", "muy buena", "es una", "claro", "por supuesto", "desde luego", "absolutamente", "con mucho", "me encanta", "me gusta", "soy solo", "como", "hay algo", "algo más", "av", "dime", "házmelo", "hazmelo", "te gustar", "quieres", "quisieras", "cómo", "como", "qué te", "que te", "no dudes", "espero", "estoy aqu", "no te", "todo va", "no estás", "no estas",
];
const HOLD_LIMIT_CHARS = 200;

const SENTENCE = /[^.!?]*[.!?]+["')\]]*(?:\s+|$)/y;
const capitalize = (s: string): string => (s === "" ? s : s[0]!.toUpperCase() + s.slice(1));
const lead = (s: string): string => s.trimStart().replace(/^[¡¿]+/u, "").toLowerCase();
const ADJECTIVE_LEADS = new Set([
  "great", "good", "excellent", "fantastic", "interesting", "fascinating", "wonderful", "lovely", "nice",
]);
const ADJECTIVE_FILLER_TAILS = ["question", "point", "one"];
const couldBeFiller = (current: string): boolean => {
  const l = lead(current);
  if (l.length === 0) return true;
  const adjective = [...ADJECTIVE_LEADS].find((x) => x.startsWith(l) || l.startsWith(x));
  if (adjective) {
    const tail = l.slice(adjective.length).trimStart();
    return tail === "" || ADJECTIVE_FILLER_TAILS.some((x) => x.startsWith(tail) || tail.startsWith(x));
  }
  return LEADS.some((x) => x.startsWith(l) || l.startsWith(x));
};
const matches = (list: Rule[], s: string): boolean => list.some((r) => r.re.test(s));
const strip = (list: Rule[], s: string): string | null => {
  for (const r of list) { const m = r.re.exec(s); if (m) return s.slice(m[0].length); }
  return null;
};

export interface FillerFilter {
  /** Text in; the text safe to speak now out ("" while a possible filler sentence is held). */
  feed(text: string): string;
  /** The end of the reply: whatever is still held, with trailing filler dropped, or the whole original if nothing else was said. */
  flush(): string;
}

export function createFillerFilter(opts: { onTrim?: (kind: FillerKind) => void }): FillerFilter {
  let original = "";
  let released = "";
  let current = ""; // the sentence being assembled
  let passing = false; // the sentence in progress cannot be filler: its text goes straight out
  let heldOpener = ""; // a dropped opener waiting for real content to confirm it
  let heldClosers: string[] = []; // possible closing offers, waiting to see if the reply goes on
  let reassured = false;
  let trims: FillerKind[] = [];

  const out = (text: string): string => { released += text; return text; };
  const release = (text: string): string => {
    // Real content: confirm a held opener's drop, and the closers it was holding before this are no longer last.
    let say = "";
    if (heldClosers.length > 0) { say += heldClosers.join(""); heldClosers = []; }
    heldOpener = "";
    return out(say + text);
  };
  function judge(sentence: string): string {
    const body = sentence.trim();
    if (body === "") return release(sentence);
    const first = released === "" && heldOpener === "" && trims.length === 0;
    if (first && matches(OPENER_ONLY, body)) { heldOpener = sentence; trims.push(/ai|assistant|ia\b|asistente/i.test(body) && /^i('?m| am)|^soy/i.test(body) ? "ai_self" : "opener"); return ""; }
    if (released === "") {
      const ai = strip(AI_PREFIX, body);
      if (ai !== null && ai.trim() !== "") { trims.push("ai_self"); return release(capitalize(ai) + sentence.slice(sentence.trimEnd().length)); }
      const pre = strip(OPENER_PREFIX, body);
      if (pre !== null && pre.trim() !== "") { trims.push("opener"); return release(capitalize(pre) + sentence.slice(sentence.trimEnd().length)); }
    }
    if (released !== "" || heldClosers.length > 0) {
      if (matches(CLOSER, body)) { heldClosers.push(sentence); trims.push("closer"); return ""; }
    } else if (matches(CLOSER, body)) { heldClosers.push(sentence); trims.push("closer"); return ""; }
    if (matches(REASSURANCE, body)) {
      if (reassured) { trims.push("reassurance"); return ""; }
      reassured = true;
    }
    return release(sentence);
  }

  return {
    feed(text) {
      original += text;
      let said = "";
      let rest = text;
      while (rest !== "") {
        if (passing) {
          SENTENCE.lastIndex = 0;
          const m = SENTENCE.exec(rest);
          if (m) { said += release(m[0]); rest = rest.slice(m[0].length); passing = false; current = ""; continue; }
          said += release(rest); rest = ""; continue;
        }
        const piece = current + rest;
        SENTENCE.lastIndex = 0;
        const m = SENTENCE.exec(piece);
        if (m) { current = ""; rest = piece.slice(m[0].length); said += judge(m[0]); continue; }
        // No sentence end yet: release it now unless it might be filler (and is still short).
        if (!couldBeFiller(piece) || piece.length > HOLD_LIMIT_CHARS) { passing = true; current = ""; said += release(piece); rest = ""; continue; }
        current = piece; rest = "";
      }
      return said;
    },
    flush() {
      let said = "";
      if (current !== "") { const last = current; current = ""; said += judge(last); }
      if (released === "") {
        // Nothing was said that is not filler: the person hears the reply as the model wrote it.
        trims = [];
        const whole = original.slice(released.length);
        released = original; heldOpener = ""; heldClosers = [];
        return whole;
      }
      heldClosers = []; heldOpener = "";
      for (const kind of trims) opts.onTrim?.(kind);
      trims = [];
      return said;
    },
  };
}

/** A whole text through the same filter (for tests and the web path); `kinds` lists what was trimmed. */
export function trimFiller(text: string): { text: string; kinds: FillerKind[] } {
  const kinds: FillerKind[] = [];
  const f = createFillerFilter({ onTrim: (k) => kinds.push(k) });
  const said = f.feed(text) + f.flush();
  return { text: said.trim() === "" ? text : said.trim(), kinds };
}

const trimCounts = new Map<FillerKind, number>();
/** The counter row for this rule family (one per kind), read by the weekly report like the other turn-path counters. */
export const replyTrimCounts = (): Record<string, number> => Object.fromEntries(trimCounts);
export const resetReplyTrimCounts = (): void => trimCounts.clear();
/** One log line per trim: the kind, never the words. */
export function noteReplyTrim(kind: FillerKind, sink: (line: string) => void = (line) => console.info(line)): void {
  trimCounts.set(kind, (trimCounts.get(kind) ?? 0) + 1);
  sink(`[reply-trim] kind=${kind}`);
}
