// The admin "Who is connected" view's one fetch. The hub route (GET /api/code/accounts/people, owners and admins only) is not on main yet, so this
// module answers from a fixture of exactly its shape. Swapping to the route is one line in `list`. Only a yes or no per person, never usage (RULES 6a).
import type { Roster } from "@/lib/api";

export interface AdminPersonConnection { person_id: string; claude_code: boolean; codex: boolean }

const ROUTE = "/api/code/accounts/people";
void ROUTE;

/** The fixture: every adult on the household list, with a spread of yes and no, in the route's shape. */
export function fixturePeople(roster: readonly Pick<Roster, "id" | "role">[]): AdminPersonConnection[] {
  return roster
    .filter((p) => p.role === "owner" || p.role === "admin" || p.role === "adult")
    .map((p, index) => ({ person_id: p.id, claude_code: index % 2 === 0, codex: index % 3 !== 2 }));
}

export const adminConnectionsApi = {
  // Swap: `request<{ people: AdminPersonConnection[] }>(ROUTE).then((r) => r.people)`.
  list: (roster: readonly Pick<Roster, "id" | "role">[]): Promise<AdminPersonConnection[]> => Promise.resolve(fixturePeople(roster)),
};
