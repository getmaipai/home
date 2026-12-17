// PERCEPT-51 (rules I12, I13): name an unnamed person from speech, correct the name, forget them. Library only, no caller yet. Nothing is kept
// without a clear yes. A name never attaches to an unnamed repeat-visitor id (rule I13): the moment a yes lands, the entry becomes a real
// met-at-home record with its own id, print, consent and times, so a later recognition finds a named person rather than a bare face. Storage is
// only the injected store behind metAtHome; the mid-ask state lives in this instance's memory and dies with it. No database table, no logs, no
// network.
import { createMetAtHome, type MetAge, type MetConsenter, type MetGates, type MetReply } from "@/lib/perception/metAtHome";

/** What one heard line resolves to before any ask is opened. */
export type NamingLine =
  | { kind: "name"; name: string }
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

  // "this is Sam", "Hey Reachy, this is my friend Sam".
  const intro = line.match(/\b[Tt]his is (?:my (?:friend|mom|dad|mum|sister|brother|neighbor|aunt|uncle|cousin|grandma|grandpa) )?([A-Za-z]+)[.!]*$/);
  if (intro) return NAME_WORD.test(intro[1]!) ? { kind: "name", name: intro[1]! } : null;

  return null;
}

type Met = ReturnType<typeof createMetAtHome>;

/** Wire speech to the met-at-home store: open the ask on a name, replace it on a correction, rename or forget the person in front of the camera. */
export function createNaming(met: Met) {
  // Mid-ask state lives here and nowhere else: a restart forgets whoever was being asked.
  let pendingId: string | null = null;

  return {
    /** Hear a line with the face in front. Opens the ask for a fresh name, replaces the pending ask on a correction, renames the stored entry
     * that matches this face when no ask is open, or drops the person in front on "forget me". Null when the line reads as nothing. */
    hear(text: string, seen: NamingSeen): { kind: "ask"; name: string } | { kind: "renamed"; name: string } | { kind: "forgotten" } | null {
      const parsed = parseNaming(text);
      // A television or a call never renames or forgets anyone, and never opens an ask.
      if (!parsed || seen.source !== "room") return null;

      if (parsed.kind === "forget") {
        const matched = met.match(seen.embedding);
        const had = pendingId !== null;
        if (matched) met.drop(matched.id);
        pendingId = null;
        // Never say it forgot someone it was not holding.
        return matched || had ? { kind: "forgotten" } : null;
      }

      if (parsed.kind === "correct") {
        // A correction wins over an open ask: re-open the ask under the corrected name.
        if (pendingId !== null) {
          const next = met.introduce({ gates: seen.gates, source: seen.source, name: parsed.name, embedding: seen.embedding, age: seen.age });
          pendingId = next;
          return next === null ? null : { kind: "ask", name: parsed.name };
        }
        // Otherwise rename only the stored entry that matches the face in front; nobody known changes nothing.
        const matched = met.match(seen.embedding);
        if (!matched) return null;
        met.rename(matched.id, parsed.name);
        return { kind: "renamed", name: parsed.name };
      }

      // A fresh name opens the ask.
      const id = met.introduce({ gates: seen.gates, source: seen.source, name: parsed.name, embedding: seen.embedding, age: seen.age });
      pendingId = id;
      return id === null ? null : { kind: "ask", name: parsed.name };
    },

    /** Take the reply to the open ask. False when no ask is open or the reply is not a clear yes the consenter covers; nothing reaches the store
     * until then. */
    reply(reply: MetReply, consenter: MetConsenter): boolean {
      if (pendingId === null) return false;
      const ok = met.answer(pendingId, reply, consenter);
      pendingId = null;
      return ok;
    },

    /** The name a live vector belongs to, or null. Delegates to the met-at-home store. */
    recognize(embedding: number[]): { name: string } | null {
      return met.recognize(embedding);
    },
  };
}