import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";

/** The skills this person's chat may use, for the composer's two pickers. */
export function useUsableSkills(): { id: string; name: string; when_to_use: string }[] {
  const query = useQuery({ queryKey: ["usable-skills"], queryFn: () => api.usableSkills(), retry: false });
  return Array.isArray(query.data?.skills) ? query.data.skills : [];
}
