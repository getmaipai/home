// The admin "Who is connected" view's one fetch (owners and admins only, checked on the hub). Only a yes or no per person, never usage (RULES 6a).
import { isOwnerOrAdminRole, request, type Roster } from "@/lib/api";
import { isAdultRole } from "@/lib/audience";

/** null: the hub could not check that sign-in, which is not the same as "not connected". */
export interface AdminPersonConnection { person_id: string; claude_code: boolean | null; codex: boolean | null }

export const adminConnectionsApi = {
  list: (): Promise<AdminPersonConnection[]> => request<{ people: AdminPersonConnection[] }>("/api/code/accounts/people").then((r) => r.people),
};

/** The hub lists adults only; a row for anyone else is dropped here too, so a child or teen is never drawn. */
export function adultRows(rows: readonly AdminPersonConnection[], roster: readonly Pick<Roster, "id" | "role">[]): AdminPersonConnection[] {
  const adults = new Set(roster.filter((p) => isOwnerOrAdminRole(p.role) || isAdultRole(p.role)).map((p) => p.id));
  return rows.filter((r) => adults.has(r.person_id));
}
