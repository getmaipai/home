export type AgeBand = "child" | "teen" | "adult";

export function bandOf(person: { age_band?: AgeBand; role: string } | null | undefined): AgeBand {
  if (!person) return "child";
  if (person.age_band) return person.age_band;
  if (person.role === "child") return "child";
  if (person.role === "teen") return "teen";
  if (person.role === "guest") return "child";
  return "adult";
}

export const isMinor = (person: { age_band?: AgeBand; role: string } | null | undefined): boolean => bandOf(person) !== "adult";

export const isChild = (person: { age_band?: AgeBand; role: string } | null | undefined): boolean => bandOf(person) === "child";

/** A guest has no age band of their own (their controls give one): the one role check callers make outside this module. */
export const isAdultRole = (role: string): boolean => role === "adult";
export const isGuestRole = (role: string): boolean => role === "guest";
/** True for a child age band: the one place that spells the comparison for callers that only hold the band string. */
export const isAdultBand = (band: string | undefined): boolean => band === "adult";
export const isChildRole = (role: string): boolean => role === "child";
export const isChildBand = (band: string | undefined): boolean => band === "child";

/** Child and guest accounts: some personal choices are not offered to them. */
export function isChildOrGuestRole(role: string): boolean {
  return role === "child" || role === "guest";
}
