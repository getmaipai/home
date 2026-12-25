// A teen's and a child's quiet-hours window is a guardian's to set; an adult sets their own. Driven through the real settings routes.
import { beforeEach, expect, test } from "bun:test";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { db } from "@/db";
import { people } from "@/db/schema";
import { eq } from "drizzle-orm";
import type { PersonRow } from "@/types";

beforeEach(() => resetDb());

async function signedIn(name: string, role: string, ownerClient?: TestClient): Promise<{ client: TestClient; row: PersonRow }> {
  if (!ownerClient) {
    const client = new TestClient();
    await client.post("/api/auth/setup", { displayName: name, secret: "correcthorse" });
    return { client, row: db.select().from(people).where(eq(people.displayName, name)).get() as PersonRow };
  }
  const created = await ownerClient.post("/api/people", { displayName: name, role, secret: "0000" });
  const { id } = (await created.json()) as { id: string };
  const client = new TestClient();
  expect((await client.post("/api/auth/verify-secret", { personId: id, secret: "0000" })).status).toBe(200);
  return { client, row: db.select().from(people).where(eq(people.id, id)).get() as PersonRow };
}
const put = (c: TestClient, scope: string, key: string, value: unknown) => c.request("/api/settings", { method: "PUT", body: { scope, key, value } });
const reset = (c: TestClient, scope: string, key: string) => c.request("/api/settings/reset", { method: "POST", body: { scope, key } });
const KEYS = ["person.quiet_hours.from", "person.quiet_hours.to"] as const;
const VALUE = { "person.quiet_hours.from": "20:00", "person.quiet_hours.to": "06:30" } as const;

test("a teen and a child cannot write or reset their own quiet window; the owner can for them", async () => {
  const boss = await signedIn("Marlow", "owner");
  const teen = await signedIn("Pippa", "teen", boss.client);
  const kid = await signedIn("Sprout", "child", boss.client);
  for (const who of [teen, kid]) {
    const own = `person:${who.row.id}`;
    for (const key of KEYS) {
      expect((await put(who.client, own, key, VALUE[key])).status).toBe(403);
      expect((await reset(who.client, own, key)).status).toBe(403);
      expect((await put(boss.client, own, key, VALUE[key])).status).toBe(200);
      expect((await reset(boss.client, own, key)).status).toBe(200);
    }
  }
});

test("an adult sets their own window and cannot set another adult's", async () => {
  const boss = await signedIn("Marlow", "owner");
  const atlas = await signedIn("Atlas", "adult", boss.client);
  const iris = await signedIn("Iris", "adult", boss.client);
  for (const key of KEYS) {
    expect((await put(atlas.client, `person:${atlas.row.id}`, key, VALUE[key])).status).toBe(200);
    expect((await reset(atlas.client, `person:${atlas.row.id}`, key)).status).toBe(200);
    expect((await put(atlas.client, `person:${iris.row.id}`, key, VALUE[key])).status).toBe(403);
  }
});

test("a guest cannot write a quiet window", async () => {
  const boss = await signedIn("Marlow", "owner");
  const guest = await signedIn("Rover", "guest", boss.client);
  for (const key of KEYS) expect((await put(guest.client, `person:${guest.row.id}`, key, VALUE[key])).status).toBe(403);
});
