import type { PersonRow } from "@/types";
import { isGuestRole } from "@/lib/audience";
import { PERSONAS, type Persona } from "@/lib/persona";
import { pickRefusal } from "@/lib/companionsApp";
import { chooseSynth } from "@/lib/synths";
import { isLinkId } from "@/lib/householdCompanions";
import { setValue } from "@/lib/settings";
import { publishSettingsChanged } from "@/lib/deviceCommands";

export type DefaultCompanionResult = { ok: true; id: string } | { ok: false; status: 403 | 404; error: string };

/** The one writer of a person's default companion ("Set as my default" and the spoken or typed "switch to X"). */
export function setPersonDefaultCompanion(person: PersonRow, persona: Persona): DefaultCompanionResult {
  const refusal = pickRefusal(person, persona);
  if (refusal) return { ok: false, status: 403, error: refusal };
  // PEOPLE-LINK-01: a person's default is always their own companion (a link), so it lists under their name. A synth becomes a link on the way.
  let chosenId = persona.id;
  if (!isLinkId(persona.id)) {
    const made = chooseSynth(person, persona.id);
    if (made.ok) chosenId = made.value.id;
    else if (made.status === 404) return { ok: false, status: 404, error: made.error };
    else console.warn(`[companions] ${person.id} could not get a link of ${persona.id} (${made.error}); kept the plain default`);
  }
  const result = setValue(person, `person:${person.id}`, "persona.active_id", chosenId);
  if (!result.ok) return { ok: false, status: 403, error: result.error };
  publishSettingsChanged(`person:${person.id}`, "persona.active_id", chosenId);
  return { ok: true, id: chosenId };
}

/** The companions this person may pick: their list for their age band and role, never the plain default. A guest has none. */
export function switchableCompanions(person: PersonRow): Persona[] {
  if (isGuestRole(person.role)) return [];
  return PERSONAS.filter((persona) => persona.id !== "default" && pickRefusal(person, persona) === null);
}

/** Exact name first (any case), else the one companion whose name starts with the words. Null when none or several match. */
export function matchCompanionName(list: readonly Persona[], name: string): Persona | null {
  const wanted = name.trim().toLowerCase();
  if (wanted === "") return null;
  const exact = list.filter((persona) => persona.display_name.toLowerCase() === wanted);
  if (exact.length === 1) return exact[0]!;
  // A companion already taken on as a link shares its name with the shipped one: that is the same companion, so the link wins.
  if (exact.length > 1) return exact.every((persona) => persona.display_name.toLowerCase() === wanted) ? (exact.find((persona) => isLinkId(persona.id)) ?? null) : null;
  const prefixed = list.filter((persona) => persona.display_name.toLowerCase().startsWith(wanted));
  return prefixed.length === 1 ? prefixed[0]! : null;
}

export type CompanionSwitchOutcome = { handled: false } | { handled: true; text: string; persona: Persona | null };

/**
 * COMP-15: answer "switch to X" for this person. Handled only when X is exactly (any case) the name of a companion this person may pick.
 * Anything else ("put music on", "talk to my wife") is an ordinary message: not handled, so the model answers it. No keyword routing.
 */
export function switchCompanionByName(person: PersonRow, name: string): CompanionSwitchOutcome {
  if (isGuestRole(person.role)) return { handled: false };
  const wanted = name.trim().toLowerCase();
  const exact = switchableCompanions(person).filter((persona) => persona.display_name.toLowerCase() === wanted);
  const target = matchCompanionName(exact, name);
  if (!target) return { handled: false };
  const done = setPersonDefaultCompanion(person, target);
  return done.ok ? { handled: true, text: `Okay, you're talking with ${target.display_name} now.`, persona: target } : { handled: false };
}
