// CONTACTS-UNDO-WIRE-01: the Google People API client behind the GoogleGroupsLike seam. Plain fetch against one
// fixed host, https://people.googleapis.com/v1, 20 s timeout per request. Error messages are short fixed sentences:
// never server text, never the token.
import type { GoogleGroupsLike } from "./contactsWriteCloud";
import type { TokenSource } from "./mailSession";

export const PEOPLE_BASE = "https://people.googleapis.com/v1";

const REQUEST_TIMEOUT_MS = 20_000;

/** One People call with a bearer token; failures map to our own sentences with nothing of the response kept. */
async function callPeople(
  fetchImpl: typeof fetch,
  tokenSource: TokenSource,
  method: string,
  path: string,
  body?: unknown,
): Promise<Record<string, unknown>> {
  const headers: Record<string, string> = { Accept: "application/json" };
  try {
    headers.Authorization = `Bearer ${await tokenSource()}`;
  } catch {
    throw new Error("Sign in to the Google contacts account again.");
  }
  let res: Response;
  try {
    res = await fetchImpl(`${PEOPLE_BASE}${path}`, {
      method,
      ...(body === undefined ? { headers } : { headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new Error("Google contact groups took too long to answer.");
  }
  if (!res.ok) {
    if (res.status === 401 || res.status === 403) throw new Error("Sign in to the Google contacts account again.");
    throw new Error("Google contact groups are unavailable right now.");
  }
  return (await res.json()) as Record<string, unknown>;
}

/** A resource name always under people/, whether the caller passed "c1" or "people/c1". */
function personPath(resourceName: string): string {
  return resourceName.startsWith("people/") ? resourceName : `people/${resourceName}`;
}

/** The id out of a group resource name like "contactGroups/abc". */
function groupIdFrom(resourceName: string): string {
  return resourceName.startsWith("contactGroups/") ? resourceName.slice("contactGroups/".length) : resourceName;
}

/** The group ids out of a person payload's memberships array (contactGroupMembership.contactGroupId). */
function groupIdsFrom(json: Record<string, unknown>): string[] {
  const memberships = Array.isArray(json["memberships"]) ? (json["memberships"] as Record<string, unknown>[]) : [];
  const ids: string[] = [];
  for (const m of memberships) {
    const member = m["contactGroupMembership"] as Record<string, unknown> | undefined;
    if (typeof member?.["contactGroupId"] === "string") ids.push(member["contactGroupId"]);
  }
  return ids;
}

/** The GoogleGroupsLike seam over the People API: read memberships, create a group by name, replace memberships. */
export function googlePeopleGroups(tokenSource: TokenSource, fetchImpl: typeof fetch = globalThis.fetch): GoogleGroupsLike {
  return {
    async groupIdsFor(resourceName: string): Promise<string[]> {
      const json = await callPeople(fetchImpl, tokenSource, "GET", `/${personPath(resourceName)}?personFields=memberships`);
      return groupIdsFrom(json);
    },
    async ensureGroup(name: string): Promise<string> {
      const listed = await callPeople(fetchImpl, tokenSource, "GET", "/contactGroups");
      const groups = Array.isArray(listed["contactGroups"]) ? (listed["contactGroups"] as Record<string, unknown>[]) : [];
      const wanted = name.toLowerCase();
      for (const g of groups) {
        if (typeof g["name"] === "string" && g["name"].toLowerCase() === wanted && typeof g["resourceName"] === "string") {
          return groupIdFrom(g["resourceName"]);
        }
      }
      const created = await callPeople(fetchImpl, tokenSource, "POST", "/contactGroups", { contactGroup: { name } });
      const resourceName = created["resourceName"];
      if (typeof resourceName !== "string" || resourceName.length === 0) {
        throw new Error("Google did not return the new contact group.");
      }
      return groupIdFrom(resourceName);
    },
    async setGroupIds(resourceName: string, groupIds: string[]): Promise<void> {
      const current = await callPeople(fetchImpl, tokenSource, "GET", `/${personPath(resourceName)}?personFields=memberships`);
      const etag = typeof current["etag"] === "string" ? current["etag"] : "";
      const body = {
        etag,
        memberships: groupIds.map((g) => ({ contactGroupMembership: { contactGroupResourceName: `contactGroups/${g}` } })),
      };
      await callPeople(fetchImpl, tokenSource, "PATCH", `/${personPath(resourceName)}:updateContact?updatePersonFields=memberships`, body);
    },
  };
}
