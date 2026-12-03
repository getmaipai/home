// Turns a spoken-style delivery request (any language the table knows) into the bracket tags the chosen voice
// really supports, each placed at the sentence it applies to. Words nothing matches are returned so chat can say so.

export type DeliveryPlan = { text: string; tags: string[]; unmatched: string[] };

const word = (source: string): RegExp => new RegExp(`(?<![\\p{L}\\p{N}])(?:${source})(?![\\p{L}\\p{N}])`, "giu");
const strip = (value: string): string => value.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase();

// Each concept lists the tag names it may resolve to (first one the voice supports wins) and the words that mean it.
const concepts: Array<{ names: string[]; words: RegExp }> = [
  { names: ["whispers", "whisper"], words: word("whisper\\w*|hush\\w*|susurr\\w*|en voz baja") },
  { names: ["laughs", "laugh", "chuckle"], words: word("laugh\\w*|giggl\\w*|funny|amused|risas?|reir|riendo|rie") },
  { names: ["sighs", "sigh"], words: word("sigh\\w*|sad|tired|relie\\w*|suspir\\w*|trist\\w*") },
  { names: ["gasps", "gasp"], words: word("gasp\\w*|surpris\\w*|shock\\w*|sorpres\\w*") },
  { names: ["coughs", "cough"], words: word("cough\\w*|tos") },
  { names: ["clears throat", "clear throat"], words: word("clear\\w* (?:the |your )?throat|aclara\\w*") },
  { names: ["pause"], words: word("paus\\w*|slow\\w*|dramatic\\w*|suspense\\w*") },
  { names: ["softly", "soft"], words: word("soft\\w*|gentl\\w*|calm\\w*|warm\\w*|suave\\w*") },
  { names: ["hesitates", "hesitate"], words: word("hesitat\\w*|nervous\\w*|nervios\\w*|unsure|shy|dudos\\w*") },
];

const FIRST = word("first|opening|primer\\w*");
const LAST = word("last|final|end|ultim\\w*");
const FILLER = word("first|opening|primer\\w*|last|final|end|ultim\\w*|the|a|an|and|then|on|at|in|of|to|with|line|sentence|part|la|el|lo|en|al|de|y|con|linea|frase|oracion|parte");
const CLAUSE_SPLIT = /[,;]|(?<![\p{L}\p{N}])(?:then|luego)(?![\p{L}\p{N}])/giu;

// Sentence start offsets: split on . ! ? (when followed by space or the end) and on newlines.
function sentenceStarts(script: string): number[] {
  const starts: number[] = [];
  let at = 0;
  const skipSpace = () => { while (at < script.length && /\s/.test(script[at]!)) at++; };
  skipSpace();
  while (at < script.length) {
    starts.push(at);
    let i = at;
    for (; i < script.length; i++) {
      const ch = script[i]!;
      if (ch === "\n") break;
      if (/[.!?]/.test(ch)) {
        let j = i + 1;
        while (j < script.length && /[.!?"')\]]/.test(script[j]!)) j++;
        if (j >= script.length || /\s/.test(script[j]!)) { i = j - 1; break; }
        i = j - 1;
      }
    }
    at = i + 1;
    skipSpace();
  }
  return starts;
}

const clip = (value: string): string => value.length > 40 ? `${value.slice(0, 39).trimEnd()}…` : value;

export function planDelivery(script: string, delivery: string, supported: readonly string[]): DeliveryPlan {
  const names = new Set(supported.map((tag) => tag.toLocaleLowerCase()));
  const starts = sentenceStarts(script);
  const wanted = new Map<number, string[]>();
  const unmatched: string[] = [];
  const report = (value: string) => { const item = clip(value.trim()); if (item && !unmatched.includes(item) && unmatched.length < 5) unmatched.push(item); };
  for (const raw of delivery.split(CLAUSE_SPLIT)) {
    const clause = raw.trim();
    const plain = strip(clause);
    const rest = clause.replace(FILLER, " ").replace(/\s+/g, " ").trim();
    if (!clause || !rest) continue;
    const target = FIRST.test(plain) ? 0 : LAST.test(plain) ? Math.max(0, starts.length - 1) : -1;
    FIRST.lastIndex = 0; LAST.lastIndex = 0;
    const hits: Array<{ at: number; names: string[]; said: string }> = [];
    for (const concept of concepts) {
      concept.words.lastIndex = 0;
      const found = concept.words.exec(plain);
      if (found) hits.push({ at: found.index, names: concept.names, said: found[0] });
    }
    if (hits.length === 0) { report(rest); continue; }
    for (const hit of hits.sort((a, b) => a.at - b.at)) {
      const name = hit.names.find((candidate) => names.has(candidate));
      if (!name) { report(hit.said); continue; }
      wanted.set(target, [...(wanted.get(target) ?? []).filter((tag) => tag !== name), name]);
    }
  }
  const tags: string[] = [];
  const add = (tag: string) => { if (!tags.includes(tag)) tags.push(tag); };
  // Whole-script clauses come first, then the sentence-targeted ones in script order.
  const order = [...wanted.keys()].sort((a, b) => a - b);
  const prefixAt = new Map<number, string[]>();
  for (const slot of order) {
    const index = slot < 0 ? 0 : slot;
    for (const tag of wanted.get(slot)!) { add(tag); prefixAt.set(index, [...(prefixAt.get(index) ?? []), tag]); }
  }
  if (starts.length === 0) return { text: script, tags: [], unmatched };
  let text = "";
  let cursor = 0;
  for (const [i, start] of starts.entries()) {
    text += script.slice(cursor, start);
    const here = prefixAt.get(i);
    if (here?.length) text += `${here.map((tag) => `[${tag}]`).join(" ")} `;
    cursor = start;
  }
  text += script.slice(cursor);
  return { text, tags, unmatched };
}

export function deliveryNote(unmatched: readonly string[]): string | undefined {
  if (unmatched.length === 0) return undefined;
  const quoted = unmatched.map((item) => `'${item}'`);
  const list = quoted.length === 1 ? quoted[0]! : `${quoted.slice(0, -1).join(", ")} or ${quoted.at(-1)}`;
  return `That voice cannot do ${list}, so ${quoted.length === 1 ? "it was" : "those were"} read plainly.`;
}
