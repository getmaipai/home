import { useQuery } from "@tanstack/react-query";
import { api, isOwnerOrAdminRole } from "@/lib/api";
import { isAdultRole } from "@/lib/audience";

/** The same rule the hub applies: an adult, owner or admin, and the person's own Notes access switch (access.notes) not turned off.
 * `undefined` while the switch is still being read, so the nav entry and the page wait instead of flashing. */
export function useNotesAccess(person: { id: string; role: string }): boolean | undefined {
  const adult = isOwnerOrAdminRole(person.role) || isAdultRole(person.role);
  const setting = useQuery({ queryKey: ["settings-access-notes", person.id], enabled: adult, retry: false, queryFn: () => api.settingsValues(`person:${person.id}`, "access.notes") });
  if (!adult) return false;
  if (setting.isLoading) return undefined;
  const row = setting.data?.[0];
  // A switch the person's admin set decides (an explicit off closes it); with none set the role default applies, which is open for adults.
  return row === undefined ? true : row.value !== false;
}
