import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { isGuestRole } from "@/lib/audience";

/** The hub says whether this person may use the family calendar, so there is no copy of the role and age rule here.
 * `undefined` while it is being read. */
export function useFamilyCalendarAccess(person: { role: string }): boolean | undefined {
  const known = !isGuestRole(person.role);
  const capabilities = useQuery({ queryKey: ["settings-capabilities"], enabled: known, retry: false, queryFn: () => api.settingsCapabilities() });
  if (!known) return false;
  if (capabilities.isLoading) return undefined;
  return capabilities.data?.familyCalendar === true;
}
