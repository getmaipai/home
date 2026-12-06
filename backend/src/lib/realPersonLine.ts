// Note 18.7 (and content-policy "Child rewrite and hard lines"): a real person is a hard line for a child, and a real person outside the household or a
// public figure is a line for a teen. The rewriter model is asked to keep real people out, but a model is not a check, so this is the deterministic one:
// it reads the names in the words with the household's own name tagger (`properNounsIn`, the same one the turn uses) against the household's own people
// and registry. It holds a name it cannot place: an unresolved person is outside the household or a public figure, so it fails closed. There is no word
// list of public figures here, and the words are read and dropped (never stored or logged: rule 6a).
import { listActivePeople } from "@/lib/access";
import nlp from "compromise";
import { properNounsIn } from "@/lib/unknownNames";
import { registryNamesFor } from "@/lib/subjects";
import type { PersonRow } from "@/types";

/** A line where every long word is capitalized (a title: "Gentle Piano Tune"): the tagger reads such a line as one long proper name, so only a name it tags as a person counts there. */
function titleCased(line: string): boolean {
  const words = line.match(/\p{L}[\p{L}'\u2019-]*/gu) ?? [];
  const long = words.filter((w) => w.length >= 4);
  return words.length >= 2 && long.length >= 2 && long.every((w) => /^\p{Lu}/u.test(w));
}

/** A household name that is also an ordinary word (Will, Max, Rose, Bear) only counts when it is capitalized; a name the tagger reads as a person in any case (Emma, Oliver) counts in any case. */
function namedInAnyCase(name: string): boolean { return nlp(name.toLowerCase()).json()[0]?.terms?.[0]?.tags?.includes("Person") === true; }

const escape = (name: string) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Whether these words name a real person the lane may not make something about. Child: any person (a household member too, matched in any case unless the name is also an ordinary word),
 * a name the tagger reads as a person, or any two-word proper name it cannot place (a public figure's full name is often not tagged as a person; not in a Title Case line, where every word is capitalized).
 * Teen: the same, except a household member. A place or a pet the household knows by name is never read as a person. Never throws: a check that
 * cannot run holds the words.
 */
export function namesRealPerson(input: { actor: PersonRow; lane: "teen" | "child"; text: string }): boolean {
  try {
    const household = listActivePeople();
    const members = household.flatMap((p) => [p.displayName, p.nickname ?? ""]).map((n) => n.trim()).filter((n) => n.length > 1);
    const registry = registryNamesFor(input.actor);
    const knownPeople = [...members, ...registry.filter((r) => r.kind === "person").map((r) => r.name.trim()).filter((n) => n.length > 1)];
    const knownOther = registry.filter((r) => r.kind !== "person").map((r) => r.name.trim()).filter((n) => n.length > 1);
    if (input.lane === "child") {
      for (const name of knownPeople) if (new RegExp(`(?<![\\p{L}\\p{N}])${escape(name)}(?![\\p{L}\\p{N}])`, namedInAnyCase(name) ? "iu" : "u").test(input.text)) return true;
    }
    // One lyric line (or one [Section] tag) at a time: the tagger would otherwise join the last name of one line to the first word of the next.
    return input.text.split(/[\r\n\[\]]+/).some((line) => properNounsIn(line, [...knownPeople, ...knownOther], { properOnly: true })
      .some((span) => span.person || (!titleCased(line) && span.name.trim().split(/\s+/).length >= 2)));
  } catch { return true; }
}
