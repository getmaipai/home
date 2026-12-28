/** Who may use the calendar: the one rule behind the chat tool and family free/busy. Pure, so settings can ask it. */
import { isChildBand, isGuestRole, isTeenBand } from "@/lib/audience";

/** Admin-overridable defaults (the wiring supplies the household setting through deps.roleAllowed). Unknown roles are false. */
export const CALENDAR_ROLE_DEFAULTS: Record<string, boolean> = { owner: true, admin: true, adult: true, teen: false, child: false, guest: false };

export type CalendarRoleDeps = { roleAllowed?: (role: string) => boolean | undefined };

/** The `tools.calendar.roles` value as a per-role override: unset or "adults" defers to the table default;
 * "adults_and_teens" adds teens; "everyone_known" adds teens and children. */
export function calendarRoleOverrideFrom(value: unknown, role: string): boolean | undefined {
  if (value === "adults_and_teens") return isTeenBand(role) ? true : undefined;
  if (value === "everyone_known") return isTeenBand(role) || isChildBand(role) ? true : undefined;
  return undefined;
}

/** True when this role may use the calendar: the household override first, else the table; a guest or unknown role never. */
export function calendarRoleAllowed(role: string, deps: CalendarRoleDeps = {}): boolean {
  if (!(role in CALENDAR_ROLE_DEFAULTS) || isGuestRole(role)) return false;
  const override = deps.roleAllowed?.(role);
  return override ?? CALENDAR_ROLE_DEFAULTS[role] === true;
}

/** The role and the age band together. A child band needs the override to name "child" explicitly. */
export function calendarEligible(role: string, band: string, deps: CalendarRoleDeps = {}): boolean {
  if (!calendarRoleAllowed(role, deps)) return false;
  return !(isChildBand(band) && deps.roleAllowed?.("child") !== true);
}
