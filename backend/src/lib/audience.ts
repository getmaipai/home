import type { PersonRow } from "@/types";

/** The one answer to which protections a person gets. Other modules call this; the age-comparison build check guards new copies. */
export type AgeBand = "child" | "teen" | "adult";

export function audienceBand(person: Pick<PersonRow, "id" | "role" | "controls"> | null | undefined): AgeBand {
  if (!person?.id || !["owner", "admin", "adult", "teen", "child", "guest"].includes(person.role)) return "child";
  if (person.role === "child") return "child";
  if (person.role === "teen") return "teen";
  if (person.role === "guest") return (person.controls ?? "child") as AgeBand;
  return "adult";
}

/** True only for the plain "adult" band. An unknown or missing band is not adult (fails toward the minor protections). */
export function isAdultBand(band: string | null | undefined): boolean {
  return band === "adult";
}

const RANK: Record<AgeBand, number> = { child: 0, teen: 1, adult: 2 };

export function stricterBand(a: AgeBand, b: AgeBand): AgeBand {
  return RANK[a] <= RANK[b] ? a : b;
}

export function isChildBand(band: string | null | undefined): boolean {
  return band === "child";
}

export function isTeenBand(band: string | null | undefined): boolean {
  return band === "teen";
}

export function isMinorBand(band: AgeBand): boolean {
  return band !== "adult";
}

/** The controls a new person starts with: a guest made without a choice gets child controls, the strictest band; every other role has none. */
export function controlsForNewPerson(role: string, controls: "child" | "teen" | "adult" | null | undefined): "child" | "teen" | "adult" | null {
  return controls ?? (role === "guest" ? "child" : null);
}

/** A guest has no band of their own (their controls give one): the one role check callers make outside this module. */
export function isGuestRole(role: string): boolean {
  return role === "guest";
}

/** A child by role (not by age band): for rules written about the role. */
export function isChildRole(role: string): boolean {
  return role === "child";
}

/** Voice prints are unavailable to children and guests, regardless of guest controls. */
export function isVoicePrintRoleAllowed(role: string): boolean {
  return role !== "child" && !isGuestRole(role);
}

/** Outside coding agents, the person's own accounts for them and Full access: a grown-up member of the household. A guest is never one, whatever controls they were given. */
export function isOutsideAgentAudience(person: Pick<PersonRow, "id" | "role" | "controls"> | null | undefined): boolean {
  return isAdultHouseholdMember(person);
}

/** A teen by role, not by age band: a guest given teen controls is not one. */
export function isTeenRole(role: string): boolean {
  return role === "teen";
}

/** An owner, an admin or an adult by role (not by age band). */
export function isAdultRole(role: string): boolean {
  return role === "owner" || role === "admin" || role === "adult";
}

/** True only for the plain "adult" role: an owner or an admin is not (they need their own check). Callers that must exclude both use this, not a role comparison. */
export function isPlainAdultRole(role: string): boolean {
  return role === "adult";
}

/** An adult who lives here: the adult age band and not a guest. A guest given adult controls is not one. */
export function isAdultHouseholdMember(person: Pick<PersonRow, "id" | "role" | "controls"> | null | undefined): boolean {
  return !!person && isAdultBand(audienceBand(person)) && !isGuestRole(person.role);
}
