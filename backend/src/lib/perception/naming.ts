// PERCEPT-51 (rules I12, I13): name an unnamed person from speech, correct the name, forget them. Library only. A name is kept as soon as it is
// heard (rule I12), so there is no ask to answer and no mid-ask state: a correction renames whoever matches the face in front, or learns that
// name when nobody does, and "forget me" drops the entry that matches. Storage is only the injected store behind metAtHome; no database table,
// no logs, no network.
import { createMetAtHome, type MetAge, type MetGates } from "@/lib/perception/metAtHome";

/** What one heard line resolves to before anything is stored. A name line may carry the relation word the speaker used ("my sister"),
 * lowercase, so a caller can store who the person is to the speaker and not only what to call them. */
export type NamingLine =
  | { kind: "name"; name: string; relation?: string }
  | { kind: "correct"; name: string }
  | { kind: "forget" };

/** What a face and its gates look like when a line is heard. Mirrors metAtHome's introduce input minus the name. */
export interface NamingSeen {
  gates: MetGates;
  source: string;
  embedding: number[];
  age: MetAge;
}

/** A single capitalized word, punctuation stripped: the shape of a spoken name here. Internal capitals are allowed so McDonald survives; a
 * lowercase first letter is not a name. */
const NAME_WORD = /^[A-Z][A-Za-z]*$/;

/** Past this many words a line is conversation rather than an introduction, so it reads as nothing. */
const MAX_LINE_WORDS = 12;

/** Every relation word an introduction may carry, lowercase. */
const RELATION_WORDS = "friend|mom|dad|mum|sister|brother|neighbor|aunt|uncle|cousin|grandma|grandpa";

/** "Friend" is what people say about anyone they introduce, so it says nothing about who the person is to the speaker and stays out of the
 * parsed line. A family or neighbor word does narrow it, and rides along. */
const NARROWING_RELATIONS = new Set(RELATION_WORDS.split("|").filter((word) => word !== "friend"));

/** Read a short, clear English line into a naming intent, or null when anything is doubtful. A missed name costs little; a wrong one is bad. */
export function parseNaming(text: string): NamingLine | null {
  const line = text.trim();
  if (!line) return null;
  if (line.split(/\s+/).length > MAX_LINE_WORDS) return null;

  // "forget me" and nothing else about forgetting counts.
  if (/^forget me[.!]*$/i.test(line)) return { kind: "forget" };

  // Both shapes are anchored at both ends, so the name is the last thing said: "my dog's name is Rex" or "this is Sam's dog" read as nothing.
  const correction = line.match(/^(?:(?:no|actually),?\s+)?(?:her|his|their|my) name is ([A-Za-z]+)[.!]*$/i) ?? line.match(/^(?:no|actually),?\s+that'?s ([A-Za-z]+)[.!]*$/i);
  if (correction) return NAME_WORD.test(correction[1]!) ? { kind: "correct", name: correction[1]! } : null;

  // "this is Sam", "Hey Reachy, this is my friend Sam". The relation word rides along when it was said, lowercased.
  const intro = line.match(
    /\b[Tt]his is (?:my (?<relation>friend|mom|dad|mum|sister|brother|neighbor|aunt|uncle|cousin|grandma|grandpa) )?(?<name>[A-Za-z]+)[.!]*$/,
  );
  if (intro?.groups) {
    const name = intro.groups.name!;
    if (!NAME_WORD.test(name)) return null;
    const said = intro.groups.relation?.toLowerCase();
    return said && NARROWING_RELATIONS.has(said) ? { kind: "name", name, relation: said } : { kind: "name", name };
  }

  return null;
}

type Met = ReturnType<typeof createMetAtHome>;

/** Wire speech to the met-at-home store: learn a fresh name, replace it on a correction, rename or forget the person in front of the camera. */
export function createNaming(met: Met) {
  return {
    /** Hear a line with the face in front. Learns a fresh name, renames the stored entry that matches this face (or learns the corrected name
     * when nobody matches it), or drops the person in front on "forget me". Null when the line reads as nothing. */
    hear(text: string, seen: NamingSeen): { kind: "learned"; name: string } | { kind: "renamed"; name: string } | { kind: "forgotten" } | null {
      const parsed = parseNaming(text);
      // A television or a call never renames or forgets anyone, and never learns a name.
      if (!parsed || seen.source !== "room") return null;

      if (parsed.kind === "forget") {
        const matched = met.match(seen.embedding);
        if (!matched) return null;
        met.drop(matched.id);
        return { kind: "forgotten" };
      }

      if (parsed.kind === "correct") {
        // A correction renames whoever is in front; with nobody known it teaches the new name instead.
        const matched = met.match(seen.embedding);
        if (matched) {
          met.rename(matched.id, parsed.name);
          return { kind: "renamed", name: parsed.name };
        }
        const id = met.introduce({ gates: seen.gates, source: seen.source, name: parsed.name, embedding: seen.embedding, age: seen.age });
        return id === null ? null : { kind: "learned", name: parsed.name };
      }

      // A fresh name is learned now.
      const id = met.introduce({ gates: seen.gates, source: seen.source, name: parsed.name, embedding: seen.embedding, age: seen.age });
      return id === null ? null : { kind: "learned", name: parsed.name };
    },

    /** The name a live vector belongs to, or null. Delegates to the met-at-home store. */
    recognize(embedding: number[]): { name: string } | null {
      return met.recognize(embedding);
    },
  };
}