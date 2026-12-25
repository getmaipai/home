// HOME-02 (person-visibility gate): a household task shows in the Activity list of the adults it concerns with who started it, never in a
// child's list unless its creator marked it for children, never from a personal task; an owner or admin or the starter stops it, any other adult cannot.
import { beforeEach, describe, expect, test } from "bun:test";
import { db } from "@/db";
import { people } from "@/db/schema";
import { createErrand, listErrands } from "@/lib/errands/errand";
import type { PersonRow } from "@/types";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

beforeEach(() => resetDb());

async function setup() {
  const sage = new TestClient();
  await sage.post("/api/auth/setup", { displayName: "Sage", secret: "correct horse battery staple" });
  const make = async (displayName: string, role: string, secret?: string) => {
    const made = (await (await sage.post("/api/people", secret ? { displayName, role, secret } : { displayName, role })).json()) as { id: string };
    const client = new TestClient();
    if (secret) await client.post("/api/auth/verify-secret", { personId: made.id, secret });
    else await client.post("/api/auth/select", { personId: made.id });
    return client;
  };
  const riley = await make("Riley", "adult", "0000");
  const ember = await make("Ember", "admin", "1111");
  const nova = await make("Nova", "child");
  const teen = await make("Riff", "teen");
  const guestMade = (await (await sage.post("/api/people", { displayName: "Visitor", role: "guest", controls: "child", guestExpiresAt: new Date(Date.now() + 86_400_000).toISOString() })).json()) as { id: string };
  const guest = new TestClient();
  await guest.post("/api/auth/select", { personId: guestMade.id });
  const rows = db.select().from(people).all() as PersonRow[];
  const by = (name: string) => rows.find((row) => row.displayName === name)!;
  return { sage, riley, ember, nova, teen, guest, sageRow: by("Sage"), rileyRow: by("Riley"), emberRow: by("Ember") };
}

type Item = { id: string; family?: boolean; startedBy?: string };
const items = async (client: TestClient) => ((await (await client.get("/api/activity")).json()) as { items: Item[] }).items;
const task = async (personId: string, visibility: "private" | "adults" | "family") => {
  const row = await createErrand(personId, "Plan the weekend and ask me which day.", null, visibility);
  if (typeof row === "string") throw new Error(row);
  return row;
};

describe("HOME-02 household tasks in Activity", () => {
  test("other adults see a household task with who started it; the starter's own row carries no starter", async () => {
    const { sage, riley, ember, sageRow } = await setup();
    const row = await task(sageRow.id, "adults");
    for (const adult of [riley, ember]) {
      const seen = (await items(adult)).find((item) => item.id === `errand:${row.id}`);
      expect(seen?.family).toBe(true);
      expect(seen?.startedBy).toBe("Sage");
    }
    const mine = (await items(sage)).find((item) => item.id === `errand:${row.id}`);
    expect(mine?.family).toBe(true);
    expect(mine?.startedBy).toBeUndefined();
  });

  test("a child never sees an adults-only household task, and an adult never sees another adult's personal task", async () => {
    const { nova, riley, sageRow } = await setup();
    const shared = await task(sageRow.id, "adults");
    const personal = await task(sageRow.id, "private");
    expect((await items(nova)).some((item) => item.id.startsWith("errand:"))).toBe(false);
    expect((await items(riley)).some((item) => item.id === `errand:${personal.id}`)).toBe(false);
    expect((await nova.get(`/api/errands/${shared.id}`)).status).toBe(404);
  });

  test("the starter and an admin stop it, another adult cannot", async () => {
    const { riley, ember, rileyRow, sageRow } = await setup();
    const rileys = await task(rileyRow.id, "adults");
    const asEmber = (await (await ember.get(`/api/errands/${rileys.id}`)).json()) as { can_control: boolean };
    expect(asEmber.can_control).toBe(true);
    const sages = await task(sageRow.id, "adults");
    expect((await riley.post(`/api/errands/${sages.id}/cancel`, {})).status).toBe(404);
    expect(listErrands(sageRow.id).find((row) => row.id === sages.id)!.status).not.toBe("stopped");
    expect((await ember.post(`/api/errands/${sages.id}/cancel`, {})).status).toBe(200);
    expect((await riley.post(`/api/errands/${rileys.id}/pause`, {})).status).toBe(200);
  });

  test("an admin stops or pauses a household task started by the owner or by another adult; no one else can", async () => {
    const { riley, ember, teen, nova, guest, sageRow, rileyRow } = await setup();
    const byOwner = await task(sageRow.id, "adults");
    const byAdult = await task(rileyRow.id, "adults");
    expect((await ember.post(`/api/errands/${byOwner.id}/pause`, {})).status).toBe(200);
    expect((await ember.post(`/api/errands/${byOwner.id}/cancel`, {})).status).toBe(200);
    expect((await ember.post(`/api/errands/${byAdult.id}/cancel`, {})).status).toBe(200);
    const other = await task(sageRow.id, "family");
    for (const person of [riley, teen, nova, guest]) expect([403, 404]).toContain((await person.post(`/api/errands/${other.id}/cancel`, {})).status);
    expect(listErrands(sageRow.id).find((row) => row.id === other.id)!.status).toBe("working");
  });

  test("a personal task is never reachable by another adult or an admin", async () => {
    const { riley, ember, sageRow } = await setup();
    const personal = await task(sageRow.id, "private");
    for (const person of [riley, ember]) {
      expect((await person.get(`/api/errands/${personal.id}`)).status).toBe(404);
      expect((await person.post(`/api/errands/${personal.id}/cancel`, {})).status).toBe(404);
      expect((await person.post(`/api/errands/${personal.id}/pause`, {})).status).toBe(404);
    }
    expect(listErrands(sageRow.id).find((row) => row.id === personal.id)!.status).toBe("working");
  });

  test("a child, a teen and a guest see the starter's name on a family-marked task, and none of them sees an adults-only one", async () => {
    const { nova, teen, guest, sageRow } = await setup();
    const family = await task(sageRow.id, "family");
    const adults = await task(sageRow.id, "adults");
    for (const person of [nova, teen, guest]) {
      const list = await items(person);
      expect(list.find((item) => item.id === `errand:${family.id}`)?.startedBy).toBe("Sage");
      expect(list.some((item) => item.id === `errand:${adults.id}`)).toBe(false);
      expect((await person.get(`/api/errands/${adults.id}`)).status).toBe(404);
    }
  });
});
