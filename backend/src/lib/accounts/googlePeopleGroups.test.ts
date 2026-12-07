// CONTACTS-UNDO-WIRE-01: the People API client behind GoogleGroupsLike, against a fake fetch. Fixed host only.
import { describe, expect, test } from "bun:test";
import { googlePeopleGroups } from "./googlePeopleGroups";
import { googleScopes } from "./oauthRoutes";

type Call = { method: string; url: string; body?: unknown; auth?: string };

function fakeFetch(handler: (c: Call) => { status?: number; json?: unknown }) {
  const calls: Call[] = [];
  const impl = (async (url: string, init?: RequestInit) => {
    const call: Call = { method: init?.method ?? "GET", url, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}), auth: (init?.headers as Record<string, string> | undefined)?.Authorization };
    calls.push(call);
    const out = handler(call);
    return new Response(JSON.stringify(out.json ?? {}), { status: out.status ?? 200 });
  }) as unknown as typeof fetch;
  return { impl, calls };
}

describe("googlePeopleGroups", () => {
  test("the contacts_write verb adds the Google contacts scope, read-only does not", () => {
    expect(googleScopes(["contacts_write"])).toContain("https://www.googleapis.com/auth/contacts");
    expect(googleScopes(["contacts_read"])).not.toContain("https://www.googleapis.com/auth/contacts");
  });

  test("groupIdsFor reads memberships from the person", async () => {
    const { impl, calls } = fakeFetch(() => ({ json: { memberships: [{ contactGroupMembership: { contactGroupId: "g1" } }, { contactGroupMembership: { contactGroupId: "g2" } }] } }));
    const client = googlePeopleGroups(async () => "tok", impl);
    expect(await client.groupIdsFor("people/c1")).toEqual(["g1", "g2"]);
    expect(calls[0]!.url).toBe("https://people.googleapis.com/v1/people/c1?personFields=memberships");
    expect(calls[0]!.auth).toBe("Bearer tok");
  });

  test("ensureGroup returns the id of an existing group by name and creates a missing one", async () => {
    const { impl, calls } = fakeFetch((c) => c.method === "GET"
      ? { json: { contactGroups: [{ resourceName: "contactGroups/abc", name: "family" }] } }
      : { json: { resourceName: "contactGroups/new1" } });
    const client = googlePeopleGroups(async () => "tok", impl);
    expect(await client.ensureGroup("family")).toBe("abc");
    expect(await client.ensureGroup("school")).toBe("new1");
    const post = calls.find((c) => c.method === "POST")!;
    expect(post.url).toBe("https://people.googleapis.com/v1/contactGroups");
    expect(post.body).toEqual({ contactGroup: { name: "school" } });
  });

  test("setGroupIds reads the etag then PATCHes updateContact with the memberships", async () => {
    const { impl, calls } = fakeFetch((c) => c.method === "GET" ? { json: { etag: "E1", memberships: [] } } : { json: {} });
    const client = googlePeopleGroups(async () => "tok", impl);
    await client.setGroupIds("people/c1", ["g1", "g2"]);
    const patch = calls.find((c) => c.method === "PATCH")!;
    expect(patch.url).toBe("https://people.googleapis.com/v1/people/c1:updateContact?updatePersonFields=memberships");
    expect(patch.body).toEqual({ etag: "E1", memberships: [{ contactGroupMembership: { contactGroupResourceName: "contactGroups/g1" } }, { contactGroupMembership: { contactGroupResourceName: "contactGroups/g2" } }] });
  });

  test("a failed call gives a fixed sentence with no server text and no token", async () => {
    const { impl } = fakeFetch(() => ({ status: 500, json: { error: "secret server text tok" } }));
    const client = googlePeopleGroups(async () => "tok", impl);
    const err = await client.groupIdsFor("people/c1").catch((e: Error) => e);
    expect((err as Error).message).toBe("Google contact groups are unavailable right now.");
    expect((err as Error).message).not.toContain("tok");
  });
});
